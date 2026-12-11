const crypto = require("crypto");
const { BufferJSON, initAuthCreds, proto } = require("@whiskeysockets/baileys");
const db = require("../database");
const config = require("../config");

const CREDENTIALS_TYPE = "creds";
const CREDENTIALS_ID = "primary";
const writeQueues = new Map();

function encryptionKey() {
  config.validateEncryptionKey(true);
  const value = config.sessionEncryptionKey;
  return /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
}
function serialize(value) { return JSON.stringify(value, BufferJSON.replacer); }
function deserialize(value) { return JSON.parse(value, BufferJSON.reviver); }
function aad(userId, type, id) { return Buffer.from(`MENYA|${userId}|${type}|${id}`, "utf8"); }
function encrypt(userId, type, id, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(aad(userId, type, id));
  const encrypted = Buffer.concat([cipher.update(serialize(value), "utf8"), cipher.final()]);
  return { encrypted_data: encrypted.toString("base64"), iv: iv.toString("hex"), auth_tag: cipher.getAuthTag().toString("hex") };
}
function decrypt(userId, type, id, row) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(row.iv, "hex"));
  decipher.setAAD(aad(userId, type, id));
  decipher.setAuthTag(Buffer.from(row.auth_tag, "hex"));
  return deserialize(Buffer.concat([decipher.update(Buffer.from(row.encrypted_data, "base64")), decipher.final()]).toString("utf8"));
}
function enqueue(userId, operation) {
  const previous = writeQueues.get(userId) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  writeQueues.set(userId, next);
  return next.finally(() => { if (writeQueues.get(userId) === next) writeQueues.delete(userId); });
}

async function createAuthState(userId) {
  const tenantId = Number(userId);
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw new Error("Invalid WhatsApp customer identifier.");
  const sessionId = `user-${tenantId}`;
  const credsRow = await db("whatsapp_auth").where({ user_id: tenantId, session_id: sessionId, record_type: CREDENTIALS_TYPE, record_id: CREDENTIALS_ID }).first();
  const creds = credsRow ? decrypt(tenantId, CREDENTIALS_TYPE, CREDENTIALS_ID, credsRow) : initAuthCreds();

  const keys = {
    get: async (type, ids) => {
      const result = {};
      if (!Array.isArray(ids) || !ids.length) return result;
      for (const id of ids) result[id] = null;
      const rows = await db("whatsapp_auth").where({ user_id: tenantId, session_id: sessionId, record_type: type }).whereIn("record_id", ids);
      for (const row of rows) {
        let value = decrypt(tenantId, type, row.record_id, row);
        if (type === "app-state-sync-key" && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
        result[row.record_id] = value;
      }
      return result;
    },
    set: async data => enqueue(tenantId, async () => {
      await db.transaction(async trx => {
        for (const [type, entries] of Object.entries(data || {})) {
          for (const [id, value] of Object.entries(entries || {})) {
            if (value === null || value === undefined) {
              await trx("whatsapp_auth").where({ user_id: tenantId, session_id: sessionId, record_type: type, record_id: id }).del();
            } else {
              const encrypted = encrypt(tenantId, type, id, value);
              await trx("whatsapp_auth").insert({ user_id: tenantId, session_id: sessionId, record_type: type, record_id: id, ...encrypted, updated_at: new Date() })
                .onConflict(["user_id", "session_id", "record_type", "record_id"]).merge({ ...encrypted, updated_at: new Date() });
            }
          }
        }
      });
    }),
    clear: () => enqueue(tenantId, async () => {
      await db("whatsapp_auth").where({ user_id: tenantId, session_id: sessionId }).whereNot({ record_type: CREDENTIALS_TYPE }).del();
    })
  };

  return {
    state: { creds, keys },
    saveCreds: () => enqueue(tenantId, async () => {
      const encrypted = encrypt(tenantId, CREDENTIALS_TYPE, CREDENTIALS_ID, creds);
      await db("whatsapp_auth").insert({ user_id: tenantId, session_id: sessionId, record_type: CREDENTIALS_TYPE, record_id: CREDENTIALS_ID, ...encrypted, updated_at: new Date() })
        .onConflict(["user_id", "session_id", "record_type", "record_id"]).merge({ ...encrypted, updated_at: new Date() });
    }),
    clear: () => enqueue(tenantId, async () => {
      await db("whatsapp_auth").where({ user_id: tenantId, session_id: sessionId }).del();
    })
  };
}

module.exports = { createAuthState, _crypto: { encrypt, decrypt, serialize, deserialize } };
