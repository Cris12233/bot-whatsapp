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

const numOf = (id) => (id || '').split('@')[0].split(':')[0];

// Cache de metadatos: pedirlos a WhatsApp en cada mensaje satura el bot
// cuando hay muchos grupos activos. Se refresca cada 5 minutos.
const metaCache = new Map();
// La misma cache se le pasa a Baileys como cachedGroupMetadata: sin eso,
// Baileys pide los participantes a WhatsApp en CADA mensaje que manda a
// un grupo, y eso es lo que satura (rate-overlimit) con muchos grupos.
export const socketGroupCache = {
  get: (jid) => {
    const hit = metaCache.get(jid);
    return hit && Date.now() - hit.at < 5 * 60 * 1000 ? hit.meta : undefined;
  },
  set: (jid, meta) => metaCache.set(jid, { meta, at: Date.now() }),
  del: (jid) => metaCache.delete(jid),
};
export async function cachedMetadata(sock, jid) {
  const hit = metaCache.get(jid);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.meta;
  const meta = await sock.groupMetadata(jid);
  metaCache.set(jid, { meta, at: Date.now() });
  return meta;
}

export async function groupInfo(sock, jid) {
  const meta = await cachedMetadata(sock, jid);
  // WhatsApp ahora identifica a muchos con LID en vez del numero:
  // hay que comparar contra id y lid de cada participante.
  const admins = meta.participants
    .filter((p) => p.admin)
    .flatMap((p) => [numOf(p.id), numOf(p.lid), numOf(p.phoneNumber)].filter(Boolean));
  const botIds = [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
  return { meta, admins, botIsAdmin: botIds.some((id) => admins.includes(id)) };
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
