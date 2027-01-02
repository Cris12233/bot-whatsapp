import fs from 'node:fs';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { menuImageBase64 } from './menu-image.js';
import { downloadVideo, downloadTikTok, downloadTwitter, downloadSocial } from './downloads.js';
import {
  loadSettings, saveSettings, groupSettings, isGroup, groupInfo, targetOf,
} from './groups.js';
import { weather, tts, qrImage, askAI, cityTime, translate, news, toSticker, prices, jpegToPdf } from './utils.js';
import { createExtraCommands } from './extras.js';

const settings = loadSettings();
let aiBusy = 0;
export { settings as groupSettingsStore };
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

// Elecciones pendientes del .play: clave jid+sender -> { song, expires }
const pendingChoices = new Map();

export async function handleReply({ sock, msg, jid, sender, text }) {
  const key = `${jid}|${sender}`;
  const pending = pendingChoices.get(key);
  if (!pending) return false;
  if (Date.now() > pending.expires) {
    pendingChoices.delete(key);
    return false;
  }
  const choice = text.trim().toLowerCase();
  const wantsAudio = ['1', 'audio', 'mp3'].includes(choice);
  const wantsVideo = ['2', 'video', 'mp4'].includes(choice);
  if (!wantsAudio && !wantsVideo) return false;
  pendingChoices.delete(key);
  const { song } = pending;
  const { run, position } = enqueue(async () => {
    try {
      await sock.sendMessage(jid, {
        text: position > 1
          ? `⏳ Hay ${position - 1} descarga(s) antes que la tuya. En cuanto acabe, descargo *${song.title}*...`
          : wantsAudio
            ? `⬇️ Descargando audio MP3: *${song.title}*...`
            : `⬇️ Descargando video MP4: *${song.title}*...`,
      }, { quoted: msg });
      if (wantsAudio) {
        const file = await downloadMp3(song);
        await sock.sendMessage(jid, { text: '📤 ¡Listo! Enviando tu audio...' }, { quoted: msg });
        await sock.sendMessage(jid, {
          document: fs.readFileSync(file),
          mimetype: 'audio/mpeg',
          fileName: `${cleanName(song.title)}.mp3`,
          caption: song.title,
        }, { quoted: msg });
      } else {
        const file = await downloadVideo(song);
        await sock.sendMessage(jid, { text: '📤 ¡Listo! Enviando tu video...' }, { quoted: msg });
        await sock.sendMessage(jid, { video: fs.readFileSync(file), caption: song.title, seconds: song.duration || undefined }, { quoted: msg });
      }
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude descargarlo. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  });
  await run;
  return true;
}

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
    `│ 🎧 ${p}play <cancion>`,
    '│   Elige audio MP3 o video MP4',
    '╰────────────────',
    '',
    '╭─「 📥 *DESCARGAS* 」',
    `│ 🎵 ${p}tiktok <link>`,
    `│ 📸 ${p}ig <link> - Instagram`,
    `│ 📘 ${p}fb <link> - Facebook`,
    `│ 🐦 ${p}twitter <link> - X/Twitter`,
    '╰────────────────',
    '',
    '╭─「 👥 *GRUPOS* (admins) 」',
    `│ 🚫 ${p}kick @usuario - Expulsar`,
    `│ ➕ ${p}add <numero> - Agregar`,
    `│ 👑 ${p}promote / ${p}demote @usuario`,
    `│ 📢 ${p}tagall <mensaje> - Mencionar a todos`,
    `│ 🔓 ${p}abrir / ${p}cerrar - Grupo`,
    `│ 🔗 ${p}antilink on/off`,
    `│ 👋 ${p}welcome on/off - Bienvenidas`,
    `│ 🖼️ ${p}setwelcome - Foto de bienvenida`,
    `│ 🗑️ ${p}antidelete on/off`,
    `│ 👋 ${p}despedida on/off`,
    `│ 📜 ${p}reglas / ${p}setreglas`,
    `│ 😴 ${p}inactivo - Los que menos hablan`,
    `│ ⚠️ ${p}warn @usuario <motivo> - Advertir (3 = fuera)`,
    `│ ✅ ${p}unwarn @usuario / ${p}warns @usuario`,
    `│ 🔇 ${p}mute @usuario 10 min / ${p}unmute @usuario`,
    `│ 😴 ${p}inactividad <días> - Advertir inactivos`,
    `│ 🎁 ${p}sorteo - Ganador al azar`,
    `│ 👻 ${p}fantasma - Los que no hablan`,
    `│ 🗺️ ${p}mapa - De dónde son los miembros`,
    `│ 🏷️ ${p}apodo - Tu apodo según actividad`,
    `│ 💤 ${p}afk <motivo> - Marcarte ausente`,
    `│ ❤️ ${p}reaccion on/off - Reacciones automáticas`,
    `│ 🎧 ${p}canciondia on/off - Canción 8 a. m.`,
    `│ 🌅 ${p}saludo on/off - Saludo 8 a. m.`,
    '╰────────────────',
    '',
    '╭─「 🛠️ *UTILIDADES* 」',
    `│ 🌤️ ${p}clima <ciudad>`,
    `│ 🧮 ${p}calc <operacion> - Calculadora`,
    `│ ⚽ ${p}futbol - Liga MX`,
    `│ 🎙️ ${p}tts <texto> - Nota de voz`,
    `│ 🔳 ${p}qr <texto o link>`,
    `│ 🤖 ${p}ia <pregunta> - Chat con IA`,
    `│ 🕐 ${p}hora <ciudad>`,
    `│ 🌐 ${p}traducir <texto>`,
    `│ 🖼️ ${p}sticker - Foto a sticker`,
    `│ 📰 ${p}noticias - México`,
    `│ 💵 ${p}precio - Dólar y bitcoin`,
    `│ 📊 ${p}encuesta - Votaciones`,
    `│ 📄 ${p}pdf - Foto a PDF`,
    `│ 🎨 ${p}imagen <texto> - Imagen con IA`,
    `│ ⏰ ${p}recordatorio <tiempo> <texto>`,
    `│ 📧 ${p}correo - Correo temporal`,
    `│ 💪 ${p}frase - Frase motivadora`,
    `│ 📝 ${p}resumen - Resumen del grupo con IA`,
    `│ 😂 ${p}meme - Meme al azar`,
    '╰────────────────',
    '',
    '╭─「 🎮 *JUEGOS* 」',
    `│ 🎲 ${p}dado / ${p}moneda`,
    `│ ✂️ ${p}ppt piedra|papel|tijera`,
    `│ 🔢 ${p}adivina - Número del 1 al 100`,
    `│ 💘 ${p}ship @usuario @usuario`,
    `│ 🤫 ${p}verdad / ${p}reto`,
    `│ 🎧 ${p}adivina-cancion - Adivina el clip`,
    `│ 🔨 ${p}subasta - Subasta de exclusiva`,
    '╰────────────────',
    '',
    '╭─「 ⚙️ *GENERAL* 」',
    `│ 🏓 ${p}ping - Estado del bot`,
    `│ 🤝 ${p}jadibot - Ser sub-bot (en privado)`,
    `│ 📋 ${p}menu - Este menú`,
    `│ 🏆 ${p}top - Los más activos del grupo`,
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

  play: async ({ sock, msg, jid, args, sender }) => {
    const query = args.join(' ').trim();
    if (!query) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}play nombre de la cancion` }, { quoted: msg });
      return;
    }
    try {
      await sock.sendMessage(jid, { text: `Buscando: ${query}` }, { quoted: msg });
      const song = (await searchSongs(query))[0];
      if (!song) {
        await sock.sendMessage(jid, { text: 'No encontre esa cancion.' }, { quoted: msg });
        return;
      }
      pendingChoices.set(`${jid}|${sender}`, { song, expires: Date.now() + 2 * 60_000 });
      const mins = Math.floor(song.duration / 60);
      const secs = String(song.duration % 60).padStart(2, '0');
      const caption = [
        `🎯 *${song.title}* (${mins}:${secs})`,
        '',
        '¿Como lo quieres?',
        '*1* - 🎵 Audio MP3',
        '*2* - 🎬 Video MP4',
        '',
        '_Responde con el numero_',
      ].join('\n');
      if (song.thumbnail) {
        await sock.sendMessage(jid, { image: { url: song.thumbnail }, caption }, { quoted: msg });
      } else {
        await sock.sendMessage(jid, { text: caption }, { quoted: msg });
      }
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude buscar eso. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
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
        await sock.sendMessage(jid, { text: `⬇️ Descargando video: *${song.title}*...` }, { quoted: msg });
        const file = await downloadVideo(song);
        await sock.sendMessage(jid, { text: '📤 ¡Listo! Enviando tu video...' }, { quoted: msg });
        await sock.sendMessage(
          jid,
          { video: fs.readFileSync(file), caption: song.title, seconds: song.duration || undefined },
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
  kick: async (ctx) => groupAction(ctx, 'remove'),
  add: async (ctx) => groupAction(ctx, 'add'),
  promote: async (ctx) => groupAction(ctx, 'promote'),
  demote: async (ctx) => groupAction(ctx, 'demote'),

  tagall: async ({ sock, msg, jid, args, sender, isOwner }) => {
    if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
    const { meta } = await groupInfo(sock, jid);
    const mentions = meta.participants.map((p) => p.id);
    const text = args.join(' ').trim() || 'Atencion a todos';
    await sock.sendMessage(jid, { text: `📢 ${text}`, mentions }, { quoted: msg });
  },

  abrir: async (ctx) => groupOpenClose(ctx, 'not_announcement'),
  cerrar: async (ctx) => groupOpenClose(ctx, 'announcement'),

  antilink: async (ctx) => toggleSetting(ctx, 'antilink', 'Antilink'),
  welcome: async (ctx) => toggleSetting(ctx, 'welcome', 'Bienvenidas'),
  antidelete: async (ctx) => toggleSetting(ctx, 'antidelete', 'Anti-eliminar'),
  despedida: async (ctx) => toggleSetting(ctx, 'goodbye', 'Despedida'),

  top: async ({ sock, msg, jid }) => {
    let activity = {};
    try { activity = JSON.parse(fs.readFileSync('activity.json', 'utf8')); } catch {}
    const rows = Object.entries(activity[jid] || {}).map(([n,v])=>[n, typeof v==='object'?v.count:v]).sort((a,b)=>b[1]-a[1]).slice(0,10);
    if (!rows.length) {
      await sock.sendMessage(jid, { text: '🏆 *TOP DEL GRUPO*\n\nTodavía no hay actividad registrada. ¡A platicar! 💬' }, { quoted: msg });
      return;
    }
    const medals = ['🥇', '🥈', '🥉'];
    const lines = [
      '╭━━━〔 🏆 *TOP DEL GRUPO* 〕━━━╮',
      '┃  Los más activos 💬',
      '╰━━━━━━━━━━━━━━━━━━━━╯',
      '',
      ...rows.map(([num, count], idx) => `${medals[idx] || '⭐'} *${idx + 1}.* @${num} — *${count}* mensajes`),
      '',
      '🔥 ¡Sigan así!',
    ];
    await sock.sendMessage(jid, { text: lines.join('\n'), mentions: rows.map(([num]) => `${num}@s.whatsapp.net`) }, { quoted: msg });
  },

  futbol: async ({ sock, msg, jid }) => {
    try {
      const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', Accept: 'application/json' };
      let events = [];
      // FotMob, Liga MX id 230
      try {
        const r = await fetch('https://www.fotmob.com/api/leagues?id=230', { headers });
        const d = await r.json();
        const all = d?.fixtures?.allMatches || d?.allMatches || [];
        events = all.map((m) => ({
          home: m.home?.name || m.home?.longName,
          away: m.away?.name || m.away?.longName,
          hs: m.home?.score, as: m.away?.score,
          date: m.status?.utcTime,
          done: !!m.status?.finished,
        })).filter((e) => e.home && e.away);
      } catch {}
      const lines = ['⚽ *Liga MX*', ''];
      const done = events.filter((e) => e.done);
      const upcoming = events.filter((e) => !e.done);
      if (done.length) {
        lines.push('🏁 *Últimos resultados*');
        for (const e of done.slice(-8)) lines.push(`• ${e.home} ${e.hs ?? '-'} - ${e.as ?? '-'} ${e.away}`);
        lines.push('');
      }
      if (upcoming.length) {
        lines.push('📅 *Próximos partidos*');
        for (const e of upcoming.slice(0, 9)) {
          const when = e.date ? new Date(e.date).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
          lines.push(`• ${e.home} vs ${e.away}${when ? ` — ${when}` : ''}`);
        }
      }
      if (!done.length && !upcoming.length) lines.push('No hay partidos ahorita. El Clausura arranca el 8 de enero.');
      await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: 'No pude traer el fútbol ahorita, intenta más tarde.' }, { quoted: msg });
    }
  },

  calc: async ({ sock, msg, jid, args }) => {
    const expr = args.join(' ').replace(/,/g, '.').replace(/[x×]/gi, '*').replace(/÷/g, '/').trim();
    if (!expr) {
      await sock.sendMessage(jid, { text: 'Uso: .calc 15% de 200  |  .calc 45*3+10  |  .calc raiz 144' }, { quoted: msg });
      return;
    }
    try {
      let result;
      const pct = expr.match(/^([\d.]+)\s*%\s*(?:de)?\s*([\d.]+)$/i);
      const sqrt = expr.match(/^(?:raiz|sqrt)\s*([\d.]+)$/i);
      if (pct) result = (parseFloat(pct[1]) / 100) * parseFloat(pct[2]);
      else if (sqrt) result = Math.sqrt(parseFloat(sqrt[1]));
      else {
        if (!/^[\d\s.+\-*/()%^]+$/.test(expr)) throw new Error('Solo numeros y + - * / % ( ) ^');
        result = Function(`"use strict"; return (${expr.replace(/\^/g, '**')})`)();
      }
      if (typeof result !== 'number' || !Number.isFinite(result)) throw new Error('No se pudo calcular.');
      const pretty = Number.isInteger(result) ? result.toLocaleString('es-MX') : result.toLocaleString('es-MX', { maximumFractionDigits: 6 });
      await sock.sendMessage(jid, { text: `🧮 ${expr} = *${pretty}*` }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude calcular eso. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },

  setwelcome: async ({ sock, msg, jid, sender, isOwner }) => {
    if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imageMsg = msg.message?.imageMessage || quoted?.imageMessage;
    if (!imageMsg) {
      await sock.sendMessage(jid, { text: 'Responde a una foto con .setwelcome o manda la foto con el texto .setwelcome' }, { quoted: msg });
      return;
    }
    try {
      const target = quoted ? { key: msg.key, message: quoted } : msg;
      const buffer = await downloadMediaMessage(target, 'buffer', {});
      fs.mkdirSync('welcome-images', { recursive: true });
      fs.writeFileSync(`welcome-images/${jid.replace(/[^0-9]/g, '')}.jpg`, buffer);
      const s = groupSettings(settings, jid);
      s.welcome = true;
      saveSettings(settings);
      await sock.sendMessage(jid, { text: '✅ Foto de bienvenida guardada para este grupo. La bienvenida quedó activada.' }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude guardar la foto. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },

  delwelcome: async ({ sock, msg, jid, sender, isOwner }) => {
    if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
    try { fs.unlinkSync(`welcome-images/${jid.replace(/[^0-9]/g, '')}.jpg`); } catch {}
    await sock.sendMessage(jid, { text: 'Foto de bienvenida borrada. Se usara la foto de perfil de quien entre.' }, { quoted: msg });
  },


  inactivo: async ({ sock, msg, jid }) => {
    let activity = {};
    try { activity = JSON.parse(fs.readFileSync('activity.json', 'utf8')); } catch {}
    const rows = Object.entries(activity[jid] || {})
      .map(([num, v]) => [num, typeof v === 'object' ? v.last : 0])
      .filter(([, last]) => last)
      .sort((a, b) => a[1] - b[1])
      .slice(0, 10);
    if (!rows.length) {
      await sock.sendMessage(jid, { text: '😴 *INACTIVOS*\n\nTodavía no tengo registro de actividad en este grupo.' }, { quoted: msg });
      return;
    }
    const ago = (t) => {
      const mins = Math.floor((Date.now() - t) / 60000);
      if (mins < 60) return `hace ${mins} min`;
      const h = Math.floor(mins / 60);
      if (h < 24) return `hace ${h} h`;
      return `hace ${Math.floor(h / 24)} días`;
    };
    const lines = [
      '╭━━━〔 😴 *INACTIVOS* 〕━━━╮',
      '┃  Los que menos hablan',
      '╰━━━━━━━━━━━━━━━━━━━━╯',
      '',
      ...rows.map(([num, last], i) => `${i + 1}. @${num} — último mensaje ${ago(last)}`),
    ];
    await sock.sendMessage(jid, { text: lines.join('\n'), mentions: rows.map(([n]) => `${n}@s.whatsapp.net`) }, { quoted: msg });
  },

  traducir: async ({ sock, msg, jid, args }) => {
    const langs = { ingles: 'en', espanol: 'es', portugues: 'pt', frances: 'fr', aleman: 'de', italiano: 'it', japones: 'ja', coreano: 'ko', chino: 'zh-CN' };
    let to = 'en';
    let words = [...args];
    const first = (words[0] || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (langs[first]) { to = langs[first]; words = words.slice(1); }
    const text = words.join(' ').trim();
    if (!text) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}traducir <texto> (a inglés)\nO: ${config.prefix}traducir frances <texto>` }, { quoted: msg });
      return;
    }
    try {
      const out = await translate(text, to);
      await sock.sendMessage(jid, { text: `🌐 *Traducción:*\n${out}` }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude traducir.' }, { quoted: msg });
    }
  },

  reglas: async ({ sock, msg, jid }) => {
    const rules = groupSettings(settings, jid).rules;
    await sock.sendMessage(jid, {
      text: rules ? `📜 *REGLAS DEL GRUPO*\n\n${rules}` : '📜 Este grupo todavía no tiene reglas guardadas.\nUn admin puede ponerlas con *.setreglas <texto>*',
    }, { quoted: msg });
  },

  setreglas: async ({ sock, msg, jid, args, sender, isOwner }) => {
    if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
    const text = args.join(' ').trim();
    if (!text) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}setreglas <texto de las reglas>` }, { quoted: msg });
      return;
    }
    groupSettings(settings, jid).rules = text.slice(0, 1500);
    saveSettings(settings);
    await sock.sendMessage(jid, { text: '✅ Reglas guardadas. Se ven con *.reglas*' }, { quoted: msg });
  },

  sticker: async ({ sock, msg, jid }) => {
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imageMsg = msg.message?.imageMessage || quoted?.imageMessage;
    if (!imageMsg) {
      await sock.sendMessage(jid, { text: '🖼️ Responde a una foto con *.sticker* o manda la foto con el texto *.sticker*' }, { quoted: msg });
      return;
    }
    try {
      const target = quoted ? { key: msg.key, message: quoted } : msg;
      const buffer = await downloadMediaMessage(target, 'buffer', {});
      const webp = await toSticker(buffer);
      await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude hacer el sticker. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },

  noticias: async ({ sock, msg, jid }) => {
    try {
      const items = await news();
      const lines = [
        '╭━━━〔 📰 *NOTICIAS DE MÉXICO* 〕━━━╮',
        '',
        ...items.map((it, i) => `${i + 1}. *${it.title}*\n${it.link}`),
      ];
      await sock.sendMessage(jid, { text: lines.join('\n\n') }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude traer las noticias.' }, { quoted: msg });
    }
  },


  precio: async ({ sock, msg, jid }) => {
    try {
      await sock.sendMessage(jid, { text: await prices() }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude traer los precios.' }, { quoted: msg });
    }
  },

  encuesta: async ({ sock, msg, jid, args }) => {
    const raw = args.join(' ').trim();
    const parts = raw.split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) {
      await sock.sendMessage(jid, {
        text: `Uso: ${config.prefix}encuesta <pregunta> | <opcion 1> | <opcion 2>\nEjemplo: ${config.prefix}encuesta ¿Pizza o tacos? | Pizza | Tacos`,
      }, { quoted: msg });
      return;
    }
    const [name, ...values] = parts;
    try {
      await sock.sendMessage(jid, {
        poll: { name: name.slice(0, 100), values: values.slice(0, 12).map((v) => v.slice(0, 100)), selectableCount: 1 },
      }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude crear la encuesta. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },


  dado: async ({ sock, msg, jid }) => {
    const n = 1 + Math.floor(Math.random() * 6);
    const faces = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
    await sock.sendMessage(jid, { text: `🎲 Salió *${n}* ${faces[n - 1]}` }, { quoted: msg });
  },

  moneda: async ({ sock, msg, jid }) => {
    await sock.sendMessage(jid, { text: Math.random() < 0.5 ? '🪙 *Cara*' : '🪙 *Cruz*' }, { quoted: msg });
  },

  ppt: async ({ sock, msg, jid, args }) => {
    const opts = ['piedra', 'papel', 'tijera'];
    const icons = { piedra: '🪨', papel: '📄', tijera: '✂️' };
    const mine = (args[0] || '').toLowerCase();
    if (!opts.includes(mine)) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}ppt piedra | papel | tijera` }, { quoted: msg });
      return;
    }
    const bot = opts[Math.floor(Math.random() * 3)];
    const win = (mine === 'piedra' && bot === 'tijera') || (mine === 'papel' && bot === 'piedra') || (mine === 'tijera' && bot === 'papel');
    const result = mine === bot ? '🤝 ¡Empate!' : win ? '🎉 ¡Ganaste!' : '😎 Gané yo';
    await sock.sendMessage(jid, {
      text: `${icons[mine]} Tú: *${mine}*\n${icons[bot]} Nova Bot: *${bot}*\n\n${result}`,
    }, { quoted: msg });
  },

  adivina: async ({ sock, msg, jid, args, sender }) => {
    const key = `${jid}|${sender}`;
    globalThis.__guess = globalThis.__guess || new Map();
    const games = globalThis.__guess;
    const guess = parseInt(args[0], 10);
    if (!games.has(key)) {
      games.set(key, { n: 1 + Math.floor(Math.random() * 100), tries: 0 });
      await sock.sendMessage(jid, { text: '🔢 Pensé un número del *1 al 100*. Adivina con *.adivina <número>*' }, { quoted: msg });
      return;
    }
    if (!Number.isInteger(guess)) {
      await sock.sendMessage(jid, { text: 'Dime un número: *.adivina 50*' }, { quoted: msg });
      return;
    }
    const g = games.get(key);
    g.tries += 1;
    if (guess === g.n) {
      games.delete(key);
      await sock.sendMessage(jid, { text: `🎉 ¡Correcto! Era el *${g.n}*. Lo lograste en ${g.tries} intento(s).` }, { quoted: msg });
    } else {
      await sock.sendMessage(jid, { text: guess < g.n ? '⬆️ Más alto...' : '⬇️ Más bajo...' }, { quoted: msg });
    }
  },

  ship: async ({ sock, msg, jid, args }) => {
    const text = args.join(' ').trim();
    if (!text) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}ship @usuario @usuario` }, { quoted: msg });
      return;
    }
    const pct = Math.floor(Math.random() * 101);
    const bar = '❤️'.repeat(Math.round(pct / 10)) + '🖤'.repeat(10 - Math.round(pct / 10));
    await sock.sendMessage(jid, { text: `💘 *Compatibilidad*\n${text}\n\n${bar} *${pct}%*` }, { quoted: msg });
  },

  verdad: async ({ sock, msg, jid }) => {
    const qs = [
      '¿Cuál es tu mayor vergüenza?',
      '¿A quién stalkeas en redes?',
      '¿Cuál fue tu peor cita?',
      '¿Qué es lo más raro que has comido?',
      '¿Cuál es tu crush secreto del grupo?',
      '¿Qué mentira dices seguido?',
      '¿Cuál es tu talento oculto?',
      '¿Qué harías con un millón de pesos?',
    ];
    await sock.sendMessage(jid, { text: `🤫 *Verdad:* ${qs[Math.floor(Math.random() * qs.length)]}` }, { quoted: msg });
  },

  reto: async ({ sock, msg, jid }) => {
    const qs = [
      'Manda una nota de voz cantando tu canción favorita 🎤',
      'Cambia tu foto de perfil por una graciosa por 1 hora 😂',
      'Escribe tu último mensaje al revés 🔄',
      'Manda un sticker que te represente hoy 🖼️',
      'Di un trabalenguas en nota de voz 👅',
      'Cuenta un chiste malo en el grupo 🤡',
    ];
    await sock.sendMessage(jid, { text: `🔥 *Reto:* ${qs[Math.floor(Math.random() * qs.length)]}` }, { quoted: msg });
  },


  exclusivas: async ({ sock, msg, jid, args }) => {
    let catalog = [];
    try { catalog = JSON.parse(fs.readFileSync('exclusivas.json', 'utf8')); } catch {}
    if (!catalog.length) {
      await sock.sendMessage(jid, { text: '🎧 Todavía no hay canciones exclusivas cargadas. ¡Pronto!' }, { quoted: msg });
      return;
    }
    const pick = parseInt(args[0], 10);
    if (!Number.isInteger(pick) || pick < 1 || pick > catalog.length) {
      const query = args.join(' ').trim().toLowerCase();
      const found = query
        ? catalog.map((s, i) => ({ s, i })).filter(({ s }) => s.title.toLowerCase().includes(query)).slice(0, 30)
        : catalog.map((s, i) => ({ s, i })).slice(0, 30);
      const lines = [
        '╭━━━〔 🎧 *EXCLUSIVAS* 〕━━━╮',
        `┃ ${catalog.length} canciones que no han salido 🔥`,
        '╰━━━━━━━━━━━━━━━━━━━━╯',
        '',
        ...(found.length ? found.map(({ s, i }) => `${i + 1}. *${s.title}*`) : ['No encontré ninguna con ese nombre.']),
        '',
        `Escuchar: *${config.prefix}exclusivas <número>*`,
        `Buscar: *${config.prefix}exclusivas <nombre o cantante>*`,
      ];
      await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
      return;
    }
    const song = catalog[pick - 1];
    const { run } = enqueue(async () => {
      try {
        await sock.sendMessage(jid, { text: `⬇️ Trayendo exclusiva: *${song.title}*...` }, { quoted: msg });
        // Enlace directo de Google Drive
        const id = song.url.match(/\/d\/([\w-]+)/)?.[1] || song.url.match(/[?&]id=([\w-]+)/)?.[1];
        const link = id ? `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t` : song.url;
        const res = await fetch(link, { headers: { 'user-agent': 'Mozilla/5.0' } });
        if (!res.ok) throw new Error('No pude traerla de Drive.');
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length > 60 * 1024 * 1024) throw new Error('La canción pesa más de 60 MB.');
        await sock.sendMessage(jid, { text: '📤 ¡Listo! Enviando tu exclusiva...' }, { quoted: msg });
        await sock.sendMessage(jid, {
          document: buffer,
          mimetype: 'audio/mpeg',
          fileName: `${song.title}.mp3`,
          caption: `🎧 ${song.title} (exclusiva)`,
        }, { quoted: msg });
      } catch (err) {
        await sock.sendMessage(jid, { text: `No pude traer esa exclusiva. ${err?.message || ''}`.trim() }, { quoted: msg });
      }
    });
    await run;
  },




  pdf: async ({ sock, msg, jid }) => {
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const imageMsg = msg.message?.imageMessage || quoted?.imageMessage;
    if (!imageMsg) {
      await sock.sendMessage(jid, { text: '📄 Responde a una foto con .pdf o manda la foto con el texto .pdf' }, { quoted: msg });
      return;
    }
    try {
      const target = quoted ? { key: msg.key, message: quoted } : msg;
      const buffer = await downloadMediaMessage(target, 'buffer', {});
      const pdf = jpegToPdf(buffer);
      await sock.sendMessage(jid, {
        document: pdf,
        mimetype: 'application/pdf',
        fileName: 'foto-nova-bot.pdf',
        caption: '📄 Tu foto en PDF',
      }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude hacer el PDF. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },


  imagen: async ({ sock, msg, jid, args }) => {
    const prompt = args.join(' ').trim();
    if (!prompt) {
      await sock.sendMessage(jid, { text: '🎨 Uso: .imagen un gato con lentes de sol' }, { quoted: msg });
      return;
    }
    try {
      await sock.sendMessage(jid, { text: '🎨 Generando tu imagen, dame unos segundos...' }, { quoted: msg });
      const seed = Math.floor(Math.random() * 1000000);
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&seed=${seed}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('El generador no respondió.');
      const buffer = Buffer.from(await res.arrayBuffer());
      await sock.sendMessage(jid, { image: buffer, caption: `🎨 ${prompt}` }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude generar la imagen. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },



  correo: async ({ sock, msg, jid, args, sender }) => {
    const key = sender;
    globalThis.__tempMail = globalThis.__tempMail || new Map();
    const store = globalThis.__tempMail;
    const action = (args[0] || '').toLowerCase();
    const headers = { 'user-agent': 'Mozilla/5.0' };
    try {
      if (action === 'revisar' || action === 'inbox' || action === 'ver') {
        const sess = store.get(key);
        if (!sess) {
          await sock.sendMessage(jid, { text: '📧 Primero crea tu correo con *.correo*' }, { quoted: msg });
          return;
        }
        const res = await fetch(`https://www.guerrillamail.com/ajax.php?f=check_email&seq=0&sid_token=${sess.sid}`, { headers });
        const data = await res.json();
        const list = (data.list || []).filter((m) => !String(m.mail_from).includes('guerrillamail'));
        if (!list.length) {
          await sock.sendMessage(jid, { text: `📭 Sin mensajes todavía en *${sess.email}*\nEspera unos segundos y vuelve a *.correo revisar*` }, { quoted: msg });
          return;
        }
        const lines = [`📬 *Correos en ${sess.email}*`, ''];
        for (const m of list.slice(0, 5)) {
          lines.push(`✉️ *${m.mail_subject || '(sin asunto)'}*`);
          lines.push(`De: ${m.mail_from}`);
          const body = String(m.mail_excerpt || '').replace(/<[^>]+>/g, '').slice(0, 300);
          if (body) lines.push(body);
          lines.push('');
        }
        await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
        return;
      }
      const res = await fetch('https://www.guerrillamail.com/ajax.php?f=get_email_address', { headers });
      const data = await res.json();
      if (!data.email_addr || !data.sid_token) throw new Error('No se pudo crear el correo.');
      store.set(key, { email: data.email_addr, sid: data.sid_token, at: Date.now() });
      if (store.size > 500) store.delete(store.keys().next().value);
      await sock.sendMessage(jid, {
        text: `📧 *Tu correo temporal*\n\n${data.email_addr}\n\nÚsalo para registrarte y luego escribe *.correo revisar* para ver los mensajes y códigos que lleguen.\n_Dura como 1 hora. No lo uses para cosas importantes._`,
      }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: `No pude con el correo temporal. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  },

  recordatorio: async ({ sock, msg, jid, args, sender }) => {
    const text = args.join(' ').trim();
    const m = text.match(/^(\d+)\s*(min|minutos?|h|horas?|d|dias?)\s+(.+)/i);
    if (!m) {
      await sock.sendMessage(jid, { text: '⏰ Uso: .recordatorio 30 min comprar tortillas\nTambién: 2 h, 1 d' }, { quoted: msg });
      return;
    }
    const n = parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    const ms = unit.startsWith('d') ? n * 86400000 : unit.startsWith('h') ? n * 3600000 : n * 60000;
    if (ms > 30 * 86400000) {
      await sock.sendMessage(jid, { text: '⏰ Máximo 30 días.' }, { quoted: msg });
      return;
    }
    let list = [];
    try { list = JSON.parse(fs.readFileSync('reminders.json', 'utf8')); } catch {}
    list.push({ jid, sender, text: m[3], at: Date.now() + ms });
    fs.writeFileSync('reminders.json', JSON.stringify(list));
    const when = new Date(Date.now() + ms).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' });
    await sock.sendMessage(jid, { text: `⏰ Listo, te recuerdo el ${when}:\n*${m[3]}*` }, { quoted: msg });
  },

  clima: async ({ sock, msg, jid, args }) => {
    const city = args.join(' ').trim() || 'Ciudad de Mexico';
    try {
      await sock.sendMessage(jid, { text: await weather(city) }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude ver el clima.' }, { quoted: msg });
    }
  },

  tts: async ({ sock, msg, jid, args }) => {
    const text = args.join(' ').trim();
    if (!text) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}tts texto a decir` }, { quoted: msg });
      return;
    }
    try {
      const audio = await tts(text);
      await sock.sendMessage(jid, { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude generar la voz.' }, { quoted: msg });
    }
  },

  qr: async ({ sock, msg, jid, args }) => {
    const text = args.join(' ').trim();
    if (!text) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}qr texto o enlace` }, { quoted: msg });
      return;
    }
    try {
      const image = await qrImage(text);
      await sock.sendMessage(jid, { image, caption: text }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude generar el QR.' }, { quoted: msg });
    }
  },

  ia: async ({ sock, msg, jid, args, sender }) => {
    const question = args.join(' ').trim();
    if (!question) {
      await sock.sendMessage(jid, { text: `Uso: ${config.prefix}ia tu pregunta` }, { quoted: msg });
      return;
    }
    if (aiBusy >= 3) {
      await sock.sendMessage(jid, { text: '🤖 Estoy atendiendo otras preguntas, dame unos segundos.' }, { quoted: msg });
      return;
    }
    aiBusy++;
    try {
      const answer = await askAI(question, `${jid}|${sender || ''}`);
      await sock.sendMessage(jid, { text: answer }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'La IA no respondio.' }, { quoted: msg });
    } finally {
      aiBusy--;
    }
  },

  // Funciones extra + moderacion avanzada (src/extras.js)
  ...createExtraCommands({ settings, requireAdmin, toggleSetting, enqueue }),

  hora: async ({ sock, msg, jid, args }) => {
    const city = args.join(' ').trim() || 'Ciudad de Mexico';
    try {
      await sock.sendMessage(jid, { text: await cityTime(city) }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(jid, { text: err?.message || 'No pude ver la hora.' }, { quoted: msg });
    }
  },

};

async function socialCommand({ sock, msg, jid, args }, kind) {
  const url = args.find((a) => a.startsWith('http'));
  if (!url) {
    await sock.sendMessage(jid, { text: `Uso: ${config.prefix}${kind} <enlace>` }, { quoted: msg });
    return;
  }
  const { run } = enqueue(async () => {
    try {
      await sock.sendMessage(jid, { text: '⬇️ Descargando, espera un momento...' }, { quoted: msg });
      const { buffer, title, type } =
        kind === 'tiktok' ? await downloadTikTok(url)
        : kind === 'twitter' ? await downloadTwitter(url)
        : await downloadSocial(url, kind);
      await sock.sendMessage(jid, { text: '📤 ¡Listo! Enviando...' }, { quoted: msg });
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
async function requireAdmin(sock, msg, jid, sender, isOwner) {
  if (!isGroup(jid)) {
    await sock.sendMessage(jid, { text: 'Ese comando solo funciona en grupos.' }, { quoted: msg });
    return false;
  }
  const { admins, botIsAdmin } = await groupInfo(sock, jid);
  if (!botIsAdmin) {
    await sock.sendMessage(jid, { text: 'Necesito ser administrador del grupo para eso.' }, { quoted: msg });
    return false;
  }
  if (!isOwner && !admins.includes(sender)) {
    await sock.sendMessage(jid, { text: 'Solo los administradores pueden usar ese comando.' }, { quoted: msg });
    return false;
  }
  return true;
}

async function groupAction({ sock, msg, jid, args, sender, isOwner }, action) {
  if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
  const target = targetOf(msg, args);
  if (!target) {
    await sock.sendMessage(jid, { text: 'Menciona a la persona, cita su mensaje o escribe su numero.' }, { quoted: msg });
    return;
  }
  try {
    await sock.groupParticipantsUpdate(jid, [target], action);
    const done = { remove: 'Expulsado', add: 'Agregado', promote: 'Ahora es admin', demote: 'Ya no es admin' }[action];
    await sock.sendMessage(jid, { text: `✅ ${done}: @${target.split('@')[0]}`, mentions: [target] }, { quoted: msg });
  } catch (err) {
    await sock.sendMessage(jid, { text: `No pude hacerlo. ${err?.message || ''}`.trim() }, { quoted: msg });
  }
}

async function groupOpenClose({ sock, msg, jid, sender, isOwner }, mode) {
  if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
  try {
    await sock.groupSettingUpdate(jid, mode);
    await sock.sendMessage(jid, {
      text: mode === 'announcement' ? '🔒 Grupo cerrado: solo admins escriben.' : '🔓 Grupo abierto: todos pueden escribir.',
    }, { quoted: msg });
  } catch (err) {
    await sock.sendMessage(jid, { text: `No pude hacerlo. ${err?.message || ''}`.trim() }, { quoted: msg });
  }
}

async function toggleSetting({ sock, msg, jid, args, sender, isOwner }, key, label) {
  if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
  const value = (args[0] || '').toLowerCase();
  if (!['on', 'off'].includes(value)) {
    await sock.sendMessage(jid, { text: `Uso: ${config.prefix}${key} on/off` }, { quoted: msg });
    return;
  }
  groupSettings(settings, jid)[key] = value === 'on';
  saveSettings(settings);
  await sock.sendMessage(jid, { text: `${label}: ${value === 'on' ? 'activado ✅' : 'desactivado ❌'}` }, { quoted: msg });
}

// Lenguaje natural: "nova ponme X", "que clima hace en Y", "que hora es en Z"...
// En privado responde a todo; en grupos solo si le hablan por su nombre,
// para no meterse en la conversacion.
export async function handleNatural(ctx) {
  const { sock, msg, jid, sender, text } = ctx;
  const group = jid.endsWith('@g.us');
  // En grupos responde si le hablan por su nombre, si responden a un
  // mensaje suyo, si lo mencionan o si saludan.
  const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
  const botIds = [sock.user?.id, sock.user?.lid].filter(Boolean).map((x) => x.split('@')[0].split(':')[0]);
  const quotedBot = ctxInfo?.participant
    ? botIds.includes(ctxInfo.participant.split('@')[0].split(':')[0])
    : false;
  const mentioned = (ctxInfo?.mentionedJid || []).some((j) => botIds.includes(j.split('@')[0].split(':')[0]));
  const greeting = /^\s*(hola|buenas|buenos dias|buenas tardes|buenas noches|hey|que onda|saludos)\b/i.test(text);
  const addressed = /\b(nova|bot)\b/i.test(text) || quotedBot || mentioned || greeting;
  if (group && !addressed) return false;
  const clean = text.replace(/^\s*(nova|bot)[,:\s]*/i, '').trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  const run = (cmd, args) => commands[cmd]({ ...ctx, args });

  let m;
  if ((m = lower.match(/(?:ponme|pon|reproduce|descarga(?:me)?|quiero escuchar|busca(?:me)? la cancion)\s+(.+)/))) {
    await run('play', m[1].split(/\s+/));
  } else if ((m = lower.match(/clima.*?(?:en|de)\s+(.+)/)) || /que clima|como esta el clima/.test(lower)) {
    await run('clima', m ? m[1].split(/\s+/) : []);
  } else if ((m = lower.match(/hora.*?(?:en|de)\s+(.+)/)) || /que hora es/.test(lower)) {
    await run('hora', m ? m[1].replace(/\?/g, '').split(/\s+/) : []);
  } else if (/^(menu|que puedes hacer|ayuda)\b/.test(lower)) {
    await run('menu', []);
  } else if ((m = clean.match(/^(?:di|dime en voz|nota de voz)\s+(.+)/i))) {
    await run('tts', m[1].split(/\s+/));
  } else {
    await run('ia', clean.split(/\s+/));
  }
  return true;
}
