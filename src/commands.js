import fs from 'node:fs';
import { menuImageBase64 } from './menu-image.js';
import { downloadVideo, downloadTikTok, downloadTwitter, downloadSocial } from './downloads.js';
import { config } from './config.js';
import { searchSongs, downloadMp3, cleanName } from './music.js';

// Cola simple: una descarga a la vez para no saturar el servidor.
let queue = Promise.resolve();
let queueCount = 0;
function enqueue(task) {
  queueCount += 1;
  const position = queueCount;
  const run = queue.then(task, task).finally(() => { queueCount -= 1; });
  queue = run.catch(() => {});
  return { run, position };
}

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
    '╭━━━〔 🎧 *' + config.botName + '* 〕━━━╮',
    '┃  Tu bot de musica en WhatsApp',
    '╰━━━━━━━━━━━━━━━━━━━━╯',
    '',
    '╭─「 🎵 *MUSICA* 」',
    `│ ${p}play <cancion>`,
    '│   Descarga la cancion en MP3',
    `│ ${p}video <cancion>`,
    '│   Descarga el video en MP4',
    '╰────────────────',
    '',
    '╭─「 📥 *DESCARGAS* 」',
    `│ ${p}tiktok <link>`,
    `│ ${p}ig <link> - Instagram`,
    `│ ${p}fb <link> - Facebook`,
    `│ ${p}twitter <link> - X/Twitter`,
    '╰────────────────',
    '',
    '╭─「 ⚙️ *GENERAL* 」',
    `│ ${p}ping - Estado del bot`,
    `│ ${p}menu - Este menu`,
    '╰────────────────',
    '',
    '_Ejemplo: ' + p + 'play tu me celas eme malafe_',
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
    try {
      const image = Buffer.from(menuImageBase64, 'base64');
      await sock.sendMessage(jid, { image, caption: menuText() }, { quoted: msg });
    } catch {
      await sock.sendMessage(jid, { text: menuText() }, { quoted: msg });
    }
  },
  ayuda: async (ctx) => commands.menu(ctx),
  help: async (ctx) => commands.menu(ctx),

  play: async ({ sock, msg, jid, args }) => {
    const query = args.join(' ').trim();
    if (!query) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}play nombre de la cancion` }, { quoted: msg });
      return;
    }
    const { run, position } = enqueue(async () => {
      try {
        await sock.sendMessage(jid, { text: `Buscando: ${query}` }, { quoted: msg });
        const candidates = await searchSongs(query);
        if (!candidates.length) {
          await sock.sendMessage(jid, { text: 'No encontre esa cancion.' }, { quoted: msg });
          return;
        }
        let song = null;
        let file = null;
        let lastError = null;
        for (const candidate of candidates.slice(0, 1)) {
          try {
            file = await downloadMp3(candidate);
            song = candidate;
            break;
          } catch (err) {
            lastError = err;
            console.error(`[play] fallo ${candidate.id}:`, err?.message || err);
          }
        }
        if (!song) throw lastError || new Error('Ningun resultado se pudo descargar.');
        const mins = Math.floor(song.duration / 60);
        const secs = String(song.duration % 60).padStart(2, '0');
        await sock.sendMessage(
          jid,
          { text: `Enviando: *${song.title}* (${mins}:${secs})` },
          { quoted: msg },
        );
        await sock.sendMessage(
          jid,
          {
            document: fs.readFileSync(file),
            mimetype: 'audio/mpeg',
            fileName: `${cleanName(song.title)}.mp3`,
            caption: song.title,
          },
          { quoted: msg },
        );
      } catch (err) {
        console.error('[play] error:', err?.message || err);
        await sock.sendMessage(
          jid,
          { text: `No pude descargar esa cancion. ${err?.message || ''}`.trim() },
          { quoted: msg },
        );
      }
    });
    if (position > 1) {
      await sock.sendMessage(jid, { text: `En cola, posicion ${position}.` }, { quoted: msg });
    }
    await run;
  },

  video: async ({ sock, msg, jid, args }) => {
    const query = args.join(' ').trim();
    if (!query) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}video nombre o enlace` }, { quoted: msg });
      return;
    }
    const { run } = enqueue(async () => {
      try {
        await sock.sendMessage(jid, { text: `Buscando video: ${query}` }, { quoted: msg });
        const id = query.match(/(?:v=|youtu\.be\/)([\w-]{11})/)?.[1];
        const song = id
          ? { id, title: 'Video', duration: 0 }
          : (await searchSongs(query))[0];
        if (!song) throw new Error('No encontre ese video.');
        const file = await downloadVideo(song);
        await sock.sendMessage(
          jid,
          { video: fs.readFileSync(file), caption: song.title },
          { quoted: msg },
        );
      } catch (err) {
        await sock.sendMessage(jid, { text: `No pude descargar el video. ${err?.message || ''}`.trim() }, { quoted: msg });
      }
    });
    await run;
  },

  tiktok: async (ctx) => socialCommand(ctx, 'tiktok'),
  ig: async (ctx) => socialCommand(ctx, 'ig'),
  instagram: async (ctx) => socialCommand(ctx, 'ig'),
  fb: async (ctx) => socialCommand(ctx, 'fb'),
  facebook: async (ctx) => socialCommand(ctx, 'fb'),
  twitter: async (ctx) => socialCommand(ctx, 'twitter'),
  x: async (ctx) => socialCommand(ctx, 'twitter'),
};

async function socialCommand({ sock, msg, jid, args }, kind) {
  const url = args.find((a) => a.startsWith('http'));
  if (!url) {
    await sock.sendMessage(jid, { text: `Uso: ${config.prefix}${kind} <enlace>` }, { quoted: msg });
    return;
  }
  const { run } = enqueue(async () => {
    try {
      await sock.sendMessage(jid, { text: 'Descargando...' }, { quoted: msg });
      const { buffer, title, type } =
        kind === 'tiktok' ? await downloadTikTok(url)
        : kind === 'twitter' ? await downloadTwitter(url)
        : await downloadSocial(url, kind);
      await sock.sendMessage(
        jid,
        type === 'video' ? { video: buffer, caption: title } : { image: buffer, caption: title },
        { quoted: msg },
      );
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude descargar eso. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  });
  await run;
}
