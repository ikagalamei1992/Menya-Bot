const config = require("../config");
const db = require("../database");
const crypto = require("crypto");
const spamWindow = new Map();
const warningCooldown = new Map();
const groupEventSeen = new Map();
const TRACKING_TTL = 60_000;
function pruneTracking(now = Date.now()) {
  for (const [key, records] of spamWindow) {
    const recent = records.filter(record => now - record.time < 10_000);
    if (recent.length) spamWindow.set(key, recent); else spamWindow.delete(key);
  }
  for (const [key, time] of warningCooldown) if (now - time > TRACKING_TTL) warningCooldown.delete(key);
  for (const [key, time] of groupEventSeen) if (now - time > TRACKING_TTL) groupEventSeen.delete(key);
}
const LINK_PATTERN = /(?:https?:\/\/|www\.)[^\s]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?|chat\.whatsapp\.com\/[a-z0-9]+/i;

function getText(message) {
  const m = message.message || {};
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption ||
    m.videoMessage?.caption || m.documentMessage?.caption || m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId || "";
}
function mentioned(message) {
  const context = message.message?.extendedTextMessage?.contextInfo || {};
  return context.mentionedJid || [];
}
function targets(message) {
  const context = message.message?.extendedTextMessage?.contextInfo || {};
  const list = [...mentioned(message)];
  if (context.participant) list.push(context.participant);
  return [...new Set(list.filter(jid => jid && jid.endsWith("@s.whatsapp.net")))];
}
async function groupContext(sock, message) {
  const jid = message.key.remoteJid;
  if (!jid?.endsWith("@g.us")) throw new Error("This command works only in groups.");
  const metadata = await sock.groupMetadata(jid);
  const sender = message.key.participant || message.key.remoteJid;
  const norm = value => String(value || "").split(":")[0];
  const senderInfo = metadata.participants.find(p => norm(p.id) === norm(sender));
  const botInfo = metadata.participants.find(p => norm(p.id) === norm(sock.user?.id));
  return { jid, metadata, senderAdmin: Boolean(senderInfo?.admin), botAdmin: Boolean(botInfo?.admin) };
}
async function getSettings(userId, groupJid) {
  return await db("group_settings").where({ user_id: userId, group_jid: groupJid }).first() || {};
}
async function updateSetting(userId, groupJid, field, value) {
  const existing = await db("group_settings").where({ user_id: userId, group_jid: groupJid }).first();
  if (existing) await db("group_settings").where({ id: existing.id }).update({ [field]: value, updated_at: new Date() });
  else await db("group_settings").insert({ user_id: userId, group_jid: groupJid, [field]: value, updated_at: new Date() });
}

async function handleMessage(sock, userId, message) {
  if (!message.message || message.key.fromMe || message.key.remoteJid === "status@broadcast") return;
  const jid = message.key.remoteJid;
  const text = getText(message).trim();
  const isGroup = jid?.endsWith("@g.us");

  if (isGroup) {
    try {
      const settings = await getSettings(userId, jid);
      const protectionEnabled = settings.antilink_enabled || settings.antispam_enabled;
      if (protectionEnabled) {
        pruneTracking();
        const ctx = await groupContext(sock, message);
        if (!ctx.senderAdmin && settings.antilink_enabled && LINK_PATTERN.test(text)) {
          if (ctx.botAdmin) {
            await sock.sendMessage(jid, { delete: message.key });
            const warningKey = `${userId}:${jid}:link-warning`;
            const now = Date.now();
            if (!warningCooldown.has(warningKey)) {
              warningCooldown.set(warningKey, now);
              await sock.sendMessage(jid, { text: "A link was removed because group link protection is enabled." });
            }
          }
          return;
        }
        if (!ctx.senderAdmin && settings.antispam_enabled && text.length >= 2) {
          const now = Date.now();
          pruneTracking(now);
          const sender = message.key.participant || "unknown";
          const key = `${userId}:${jid}:${sender}`;
          const records = (spamWindow.get(key) || []).filter(record => now - record.time < 10_000);
          const signature = crypto.createHash("sha256").update(text.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex");
          records.push({ time: now, signature });
          spamWindow.set(key, records);
          const repeated = records.filter(record => record.signature === signature).length;
          if ((repeated >= 4 || records.length >= 12) && ctx.botAdmin) {
            await sock.sendMessage(jid, { delete: message.key });
            spamWindow.set(key, []);
            const warningKey = `${userId}:${jid}:spam:${sender}`;
            if (!warningCooldown.has(warningKey)) {
              warningCooldown.set(warningKey, now);
              await sock.sendMessage(jid, { text: "Please slow down. Anti-spam protection removed a repeated message." });
            }
            return;
          }
        }
      }
    } catch (err) {
      console.error("Group protection error:", err.message);
    }
  }

  if (!text.startsWith(config.prefix)) return;
  const [rawCommand, ...args] = text.slice(config.prefix.length).trim().split(/\s+/);
  const cmd = (rawCommand || "").toLowerCase();
  const reply = value => sock.sendMessage(jid, { text: value }, { quoted: message });

  const basic = {
    ping: "Pong! MENYA is online.",
    alive: `MENYA is running. Customer account: ${userId}`,
    menu: `*MENYA COMMAND MENU*\n\n*General*\n${config.prefix}menu\n${config.prefix}ping\n${config.prefix}alive\n${config.prefix}help\n${config.prefix}owner\n\n*Group admin (admins only)*\n${config.prefix}groupinfo\n${config.prefix}admins\n${config.prefix}tagall [message]\n${config.prefix}hidetag [message]\n${config.prefix}kick @member (or reply)\n${config.prefix}promote @member (or reply)\n${config.prefix}demote @member (or reply)\n${config.prefix}welcome on/off\n${config.prefix}goodbye on/off\n${config.prefix}antilink on/off\n${config.prefix}antispam on/off`,
    help: `Use ${config.prefix}menu to see available commands. Group-management commands require group-admin permission and the bot must be a group admin.`,
    owner: process.env.OWNER_NUMBER ? `MENYA owner: ${process.env.OWNER_NUMBER}` : "Owner contact has not been configured."
  };
  if (basic[cmd]) return reply(basic[cmd]);

  const settingFields = { welcome: "welcome_enabled", goodbye: "goodbye_enabled", antilink: "antilink_enabled", antispam: "antispam_enabled" };
  if ([...Object.keys(settingFields), "groupinfo", "admins", "tagall", "hidetag", "kick", "promote", "demote"].includes(cmd)) {
    let ctx;
    try { ctx = await groupContext(sock, message); }
    catch (err) { return reply(err.message); }
    if (!ctx.senderAdmin && !message.key.fromMe) return reply("Only group admins can use this command.");

    if (settingFields[cmd]) {
      const value = String(args[0] || "").toLowerCase();
      if (!["on", "off"].includes(value)) return reply(`Use ${config.prefix}${cmd} on or ${config.prefix}${cmd} off.`);
      await updateSetting(userId, jid, settingFields[cmd], value === "on");
      return reply(`${cmd} is now ${value}.`);
    }
    if (["kick", "promote", "demote"].includes(cmd)) {
      if (!ctx.botAdmin) return reply("Please make MENYA a group admin first.");
      const users = targets(message);
      if (!users.length) return reply(`Mention a member or reply to their message. Example: ${config.prefix}${cmd} @member`);
      if (users.length > 10) return reply("For safety, manage no more than 10 members at a time.");
      const action = cmd === "kick" ? "remove" : cmd;
      await sock.groupParticipantsUpdate(ctx.jid, users, action);
      return reply(`Done. ${users.length} participant(s) ${cmd === "kick" ? "removed" : `${cmd}d`}.`);
    }
    if (cmd === "groupinfo") {
      const admins = ctx.metadata.participants.filter(p => p.admin).length;
      const settings = await getSettings(userId, jid);
      return reply(`*${ctx.metadata.subject || "Group"}*\nMembers: ${ctx.metadata.participants.length}\nAdmins: ${admins}\nAnti-link: ${settings.antilink_enabled ? "ON" : "OFF"}\nAnti-spam: ${settings.antispam_enabled ? "ON" : "OFF"}\nWelcome: ${settings.welcome_enabled ? "ON" : "OFF"}\nGoodbye: ${settings.goodbye_enabled ? "ON" : "OFF"}`);
    }
    if (cmd === "admins") {
      const admins = ctx.metadata.participants.filter(p => p.admin).map(p => `@${p.id.split("@")[0].split(":")[0]}`);
      return sock.sendMessage(jid, { text: `*Group admins*\n${admins.join("\n") || "No admins found."}`, mentions: ctx.metadata.participants.filter(p => p.admin).map(p => p.id) }, { quoted: message });
    }
    if (!ctx.botAdmin) return reply("Please make MENYA a group admin first.");
    const members = ctx.metadata.participants.map(p => p.id);
    if (members.length > 150) return reply("This group is too large for a mass mention command.");
    const textBody = args.join(" ").trim();
    if (cmd === "hidetag") {
      return sock.sendMessage(jid, {
        text: textBody || "Attention everyone.",
        mentions: members
      }, { quoted: message });
    }
    const heading = `*${textBody || "Attention everyone"}*\n\n`;
    return sock.sendMessage(jid, { text: `${heading}${members.map(id => `@${id.split("@")[0].split(":")[0]}`).join(" ")}`, mentions: members }, { quoted: message });
  }
}

async function handleGroupUpdate(sock, userId, update) {
  try {
    pruneTracking();
    const settings = await getSettings(userId, update.id);
    const added = update.action === "add" || update.action === "invite";
    const removed = update.action === "remove" || update.action === "leave";
    if (added && settings.welcome_enabled) {
      for (const participant of update.participants || []) {
        const eventKey = `${userId}:${update.id}:add:${participant}`;
        if (groupEventSeen.has(eventKey)) continue;
        groupEventSeen.set(eventKey, Date.now());
        await sock.sendMessage(update.id, { text: `Welcome @${participant.split("@")[0]}`, mentions: [participant] });
      }
    }
    if (removed && settings.goodbye_enabled) {
      for (const participant of update.participants || []) {
        const eventKey = `${userId}:${update.id}:remove:${participant}`;
        if (groupEventSeen.has(eventKey)) continue;
        groupEventSeen.set(eventKey, Date.now());
        await sock.sendMessage(update.id, { text: `Goodbye @${participant.split("@")[0]}.`, mentions: [participant] });
      }
    }
  } catch (err) {
    console.error("Group update handler error:", err.message);
  }
}

async function handleStatus(sock, userId, message) {
  const statusId = message.key?.id;
  if (!statusId) return;
  const type = Object.keys(message.message || {})[0] || "status";
  const seconds = Number(message.messageTimestamp || 0);
  await db("status_events").insert({
    user_id: userId, status_id: statusId, participant_jid: message.key.participant || null,
    message_type: type, status_timestamp: seconds ? new Date(seconds * 1000) : new Date(),
    viewed_at: config.autoViewStatus ? new Date() : null
  }).onConflict(["user_id", "status_id"]).ignore();
  if (config.autoViewStatus) await sock.readMessages([message.key]);
}

module.exports = { handleMessage, handleStatus, handleGroupUpdate };
