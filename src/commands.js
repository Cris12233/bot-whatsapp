import { config } from './config.js';

const startedAt = Date.now();

function uptimeText() {
  const s = Math.floor((Date.now() - startedAt) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function menuText() {
  const p = config.prefix;
  return [
    `*${config.botName}*`,
    '',
    '*Comandos disponibles*',
    `${p}ping - Estado del bot`,
    `${p}menu - Este menu`,
    '',
    '*Muy pronto*',
    `${p}play <cancion> - Musica en MP3`,
    `${p}letra <cancion> - Letra de la cancion`,
  ].join('\n');
}

// Cada comando recibe { sock, msg, jid, args, sender, isOwner }
// y responde con sock.sendMessage(jid, { text }, { quoted: msg })
export const commands = {
  ping: async ({ sock, msg, jid }) => {
    const t0 = Date.now();
    await sock.sendMessage(jid, { text: 'Pong' }, { quoted: msg });
    const ms = Date.now() - t0;
    await sock.sendMessage(
      jid,
      { text: `Velocidad: ${ms} ms\nActivo desde hace: ${uptimeText()}` },
      { quoted: msg },
    );
  },
  menu: async ({ sock, msg, jid }) => {
    await sock.sendMessage(jid, { text: menuText() }, { quoted: msg });
  },
  ayuda: async (ctx) => commands.menu(ctx),
  help: async (ctx) => commands.menu(ctx),
};
