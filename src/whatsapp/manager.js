const pino = require("pino");
const QRCode = require("qrcode");
const baileys = require("@whiskeysockets/baileys");
const makeWASocket = baileys.default;
const { DisconnectReason, fetchLatestBaileysVersion } = baileys;
const db = require("../database");
const config = require("../config");
const { createAuthState } = require("./auth-store");
const { handleMessage, handleStatus, handleGroupUpdate } = require("./messages");

const sessions = new Map();
const starting = new Map();
const reconnectTimers = new Map();
const stopping = new Set();
const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL || "warn" });

async function setRequest(requestId, values) {
  if (!requestId) return;
  await db("connection_requests").where({ id: requestId }).update({ ...values, updated_at: new Date() });
}

async function startSession({ userId, requestId, phone }) {
  const sessionKey = `user-${Number(userId)}`;
  if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new Error("Invalid customer identifier.");
  stopping.delete(sessionKey);
  if (sessions.has(sessionKey)) return sessions.get(sessionKey).sock;
  if (starting.has(sessionKey)) return starting.get(sessionKey);

  const task = (async () => {
    const auth = await createAuthState(Number(userId));
    const { version } = await fetchLatestBaileysVersion();
    const sock = makeWASocket({
      version, auth: auth.state, printQRInTerminal: false, logger,
      browser: [config.botName, "Chrome", "1.0.0"], markOnlineOnConnect: false,
      syncFullHistory: false, generateHighQualityLinkPreview: false,
      connectTimeoutMs: 60_000, defaultQueryTimeoutMs: 60_000, keepAliveIntervalMs: 25_000
    });
    sessions.set(sessionKey, { sock, auth, userId: Number(userId) });
    let closed = false;
    sock.ev.on("creds.update", () => auth.saveCreds().catch(err => console.error("MENYA credential persistence failed:", err.message)));

    sock.ev.on("connection.update", async update => {
      try {
        if (update.qr) {
          const qr = await QRCode.toDataURL(update.qr, { errorCorrectionLevel: "M", margin: 2, scale: 6 });
          await setRequest(requestId, { qr_data: qr, pairing_code: null, status: "awaiting_scan", error: null });
        }
        if (update.connection === "open") {
          if (requestId) {
            const currentRequest = await db("connection_requests").where({ id: requestId, user_id: userId }).first();
            if (currentRequest?.status === "disconnect_requested") return;
          }
          const jid = sock.user?.id || null;
          const existing = await db("whatsapp_accounts").where({ user_id: userId }).first();
          if (existing) await db("whatsapp_accounts").where({ id: existing.id }).update({ jid, status: "connected", session_key: sessionKey, connected_at: new Date(), updated_at: new Date() });
          else await db("whatsapp_accounts").insert({ user_id: userId, jid, status: "connected", session_key: sessionKey, connected_at: new Date(), updated_at: new Date() });
          await setRequest(requestId, { status: "connected", qr_data: null, pairing_code: null, error: null });
          console.log(`MENYA connected WhatsApp for customer ${userId}`);
        }
        if (update.connection === "close" && !closed) {
          closed = true;
          const active = sessions.get(sessionKey);
          if (active?.sock === sock) sessions.delete(sessionKey);
          const code = update.lastDisconnect?.error?.output?.statusCode;
          if (stopping.has(sessionKey)) { stopping.delete(sessionKey); return; }
          if (code === DisconnectReason.loggedOut) {
            await auth.clear();
            await db("whatsapp_accounts").where({ user_id: userId }).update({ status: "disconnected", updated_at: new Date() });
            await setRequest(requestId, { status: "failed", error: "WhatsApp logged this device out. Start a new connection." });
            return;
          }
          await db("whatsapp_accounts").where({ user_id: userId }).update({ status: "reconnecting", updated_at: new Date() });
          if (!reconnectTimers.has(sessionKey)) {
            const timer = setTimeout(() => {
              reconnectTimers.delete(sessionKey);
              startSession({ userId, requestId }).catch(err => {
                console.error(`MENYA reconnect failed for customer ${userId}:`, err.message);
                setRequest(requestId, { status: "failed", error: "Reconnect failed. Please reconnect from your dashboard." }).catch(() => {});
              });
            }, 5000);
            reconnectTimers.set(sessionKey, timer);
          }
        }
      } catch (err) { console.error("MENYA connection update failed:", err.message); }
    });

    sock.ev.on("group-participants.update", update => handleGroupUpdate(sock, userId, update).catch(err => console.error("Group update failed:", err.message)));
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const message of messages || []) {
        try {
          if (message.key?.remoteJid === "status@broadcast") await handleStatus(sock, userId, message);
          else await handleMessage(sock, userId, message);
        } catch (err) { console.error("MENYA message handler error:", err.message); }
      }
    });

    if (phone && !auth.state.creds.registered) {
      const normalized = String(phone).replace(/\D/g, "");
      if (!/^254[17]\d{8}$/.test(normalized)) throw new Error("Use a Kenyan number in format 07XXXXXXXX or 2547XXXXXXXX.");
      const code = await sock.requestPairingCode(normalized);
      await setRequest(requestId, { pairing_code: code, qr_data: null, status: "awaiting_pairing", error: null });
    }
    return sock;
  })();

  starting.set(sessionKey, task);
  try { return await task; }
  catch (err) {
    const active = sessions.get(sessionKey);
    if (active) { sessions.delete(sessionKey); try { active.sock.end(err); } catch (_) {} }
    await setRequest(requestId, { status: "failed", error: "Unable to start WhatsApp connection. Please try again." }).catch(() => {});
    throw err;
  } finally { starting.delete(sessionKey); }
}

async function stopSession(sessionKey, { logout = false } = {}) {
  const timer = reconnectTimers.get(sessionKey);
  if (timer) clearTimeout(timer);
  reconnectTimers.delete(sessionKey);
  const pending = starting.get(sessionKey);
  if (pending) { try { await pending; } catch (_) {} }
  const active = sessions.get(sessionKey);
  if (!active) {
    if (logout) {
      const userId = Number(String(sessionKey).replace(/^user-/, ""));
      if (Number.isSafeInteger(userId) && userId > 0) await (await createAuthState(userId)).clear();
    }
    return;
  }
  stopping.add(sessionKey);
  sessions.delete(sessionKey);
  try {
    if (logout) {
      await active.sock.logout();
      await active.auth.clear();
    } else active.sock.end(new Error("MENYA service stopping"));
  } catch (err) { console.warn("MENYA socket shutdown warning:", err.message); }
  finally { stopping.delete(sessionKey); }
}

async function stopAllSessions() {
  for (const key of [...sessions.keys()]) await stopSession(key, { logout: false });
}

module.exports = { startSession, stopSession, stopAllSessions, sessions };
