import fs from 'node:fs';

const SETTINGS_FILE = 'group-settings.json';

export function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('[grupos] no pude guardar ajustes:', err?.message || err);
  }
}

export function groupSettings(settings, jid) {
  if (!settings[jid]) settings[jid] = { antilink: false, welcome: false };
  return settings[jid];
}

export const isGroup = (jid) => jid.endsWith('@g.us');

export async function groupInfo(sock, jid) {
  const meta = await sock.groupMetadata(jid);
  const botId = (sock.user?.id || '').split(':')[0];
  const admins = meta.participants
    .filter((p) => p.admin)
    .map((p) => p.id.split('@')[0].split(':')[0]);
  return { meta, admins, botIsAdmin: admins.includes(botId) };
}

// A quien va dirigido el comando: mencionado, citado o numero escrito
export function targetOf(msg, args) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  const mentioned = ctx?.mentionedJid?.[0];
  if (mentioned) return mentioned;
  if (ctx?.participant) return ctx.participant;
  const digits = (args.join(' ').match(/\d{10,15}/) || [])[0];
  return digits ? `${digits}@s.whatsapp.net` : null;
}

export const LINK_RE = /(https?:\/\/|www\.|chat\.whatsapp\.com|t\.me\/|discord\.gg)/i;
