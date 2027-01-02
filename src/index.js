import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import readline from 'node:readline';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { commands, handleReply, handleNatural, groupSettingsStore } from './commands.js';
import { groupSettings, isGroup, LINK_RE, cachedMetadata, socketGroupCache } from './groups.js';
import { menuImageBase64 } from './menu-image.js';
import { handleExtraMessage, rememberChatText, startDailyJobs } from './extras.js';

const logger = pino({ level: 'silent' });

// Anti-eliminar: guarda los ultimos mensajes de cada chat (texto y
// media) para reenviarlos si alguien los borra. Solo en grupos donde
// un admin lo activo con .antidelete on.
const recentMessages = new Map();
function rememberMessage(msg) {
  const jid = msg.key.remoteJid;
  if (!recentMessages.has(jid)) recentMessages.set(jid, new Map());
  const store = recentMessages.get(jid);
  store.set(msg.key.id, msg);
  if (store.size > 30) store.delete(store.keys().next().value);
}

async function handleRevoke(sock, msg) {
  const jid = msg.key.remoteJid;
  if (!isGroup(jid) || !groupSettings(groupSettingsStore, jid).antidelete) return;
  const deletedId = msg.message?.protocolMessage?.key?.id;
  const original = recentMessages.get(jid)?.get(deletedId);
  if (!original) return;
  const sender = (original.key.participant || '').split('@')[0].split(':')[0];
  const text = textOf(original);
  try {
    await sock.sendMessage(jid, {
      text: `🗑️ @${sender} borro un mensaje${text ? `:\n\n${text}` : ' (media abajo)'}`,
      mentions: [original.key.participant],
    });
    const m = original.message;
    if (m?.imageMessage || m?.videoMessage || m?.audioMessage || m?.stickerMessage) {
      const buffer = await downloadMediaMessage(original, 'buffer', {});
      if (m.imageMessage) await sock.sendMessage(jid, { image: buffer, caption: m.imageMessage.caption || '' });
      else if (m.videoMessage) await sock.sendMessage(jid, { video: buffer, caption: m.videoMessage.caption || '' });
      else if (m.audioMessage) await sock.sendMessage(jid, { audio: buffer, mimetype: m.audioMessage.mimetype || 'audio/ogg; codecs=opus', ptt: !!m.audioMessage.ptt });
      else if (m.stickerMessage) await sock.sendMessage(jid, { sticker: buffer });
    }
  } catch (err) {
    console.error('[antidelete]', err?.message || err);
  }
}

// Freno anti-saturacion: cada usuario puede mandar un comando cada
// 3 segundos; el resto se ignora en silencio.
const lastCommandAt = new Map();
function tooFast(sender) {
  const now = Date.now();
  if (now - (lastCommandAt.get(sender) || 0) < 3000) return true;
  lastCommandAt.set(sender, now);
  if (lastCommandAt.size > 1000) lastCommandAt.clear();
  return false;
}

// Baileys a veces lanza errores internos (ej. 400 en reintentos de
// mensajes) que no deben tumbar el bot: se registran y se sigue.
process.on('unhandledRejection', (err) => {
  console.error('[aviso] error interno ignorado:', err?.message || err);
});
process.on('uncaughtException', (err) => {
  console.error('[aviso] excepcion ignorada:', err?.message || err);
});

// Numero del bot para la vinculacion con codigo de 8 digitos.
// Sale de BOT_NUMBER o se pide en la consola al arrancar.
let botNumber = config.botNumber;

// Pagina web de vinculacion: algunos hostings no dejan escribir en la
// consola, asi que el numero se puede meter desde el navegador y la
// misma pagina muestra el codigo de 8 digitos.
let pairingSock = null;
let pairingCode = '';
let pairingError = '';
let codeRequested = false;

async function requestCode(force = false) {
  if (!pairingSock || !botNumber) return;
  // Un codigo nuevo invalida el anterior: solo se pide uno por intento,
  // y otro solo cuando el usuario lo pide desde la pagina.
  if (codeRequested && !force) return;
  codeRequested = true;
  try {
    const code = await pairingSock.requestPairingCode(botNumber);
    pairingCode = code?.match(/.{1,4}/g)?.join('-') || code;
    pairingError = '';
    console.log(`\n  CODIGO DE VINCULACION: ${pairingCode}\n`);
  } catch (err) {
    pairingError = err?.message || String(err);
    console.error('[bot] No se pudo pedir el codigo:', pairingError);
  }
}

function startPairingPage() {
  const port = process.env.PORT || process.env.SERVER_PORT || 33033;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        const params = new URLSearchParams(body);
        botNumber = (params.get('numero') || '').replace(/\D/g, '');
        pairingCode = '';
        pairingError = '';
        if (botNumber) await requestCode(true);
        res.writeHead(302, { Location: '/' });
        res.end();
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vincular bot</title></head>
<body style="font-family:sans-serif;max-width:420px;margin:40px auto;padding:0 16px">
<h2>Vincular el bot de WhatsApp</h2>
${pairingCode ? `<p>Tu codigo de 8 digitos es:</p>
<p style="font-size:36px;font-weight:bold;letter-spacing:2px">${pairingCode}</p>
<p>En el telefono del bot: WhatsApp &gt; Dispositivos vinculados &gt;
Vincular un dispositivo &gt; Vincular con numero de telefono.</p>` : ''}
${pairingError ? `<p style="color:red">Error: ${pairingError}</p>` : ''}
<form method="POST">
<label>Numero del bot con codigo de pais (solo digitos):</label><br>
<input name="numero" inputmode="numeric" placeholder="5215512345678"
 style="width:100%;font-size:20px;padding:10px;margin:10px 0" required>
<button style="width:100%;font-size:18px;padding:12px">Pedir codigo de 8 digitos</button>
</form>
<p>Si el codigo vence, vuelve a pedirlo aqui.</p>
</body></html>`);
  });
  server.listen(port, () => {
    console.log(`[bot] Pagina de vinculacion en el puerto ${port} (abre la URL de tu servidor en Botkeep)`);
  });
}

function askInConsole(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
    rl.on('close', () => resolve(''));
  });
}

function textOf(msg) {
  const m = msg.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  );
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);

  // Antes de conectar: si la sesion no esta registrada y no hay numero
  // configurado, pedirlo en la consola para vincular con codigo de
  // 8 digitos. Si se deja vacio, se vincula con QR.
  if (!state.creds.registered && !botNumber) {
    console.log('\n========================================');
    console.log('  VINCULACION DEL BOT');
    console.log('========================================');
    const answer = await askInConsole(
      'Escribe el numero del bot con codigo de pais, solo digitos\n' +
        '(ejemplo Mexico: 5215512345678) y pulsa Enter: ',
    );
    botNumber = String(answer || '').replace(/\D/g, '');
    if (botNumber) {
      console.log(`[bot] Numero recibido: ${botNumber}. Pidiendo codigo de 8 digitos...`);
    } else {
      console.log('[bot] Sin numero en consola: metelo en la pagina de vinculacion o en BOT_NUMBER.');
    }
  }

  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({

    version,
    auth: state,
    logger,
    printQRInTerminal: false,
    // Para que WhatsApp acepte el codigo de 8 digitos, el navegador debe
    // presentarse como un sistema conocido; con nombre personalizado
    // marca "no se pudo vincular el numero de telefono".
    browser: ['Mac OS', 'Chrome', '14.4.1'],
    cachedGroupMetadata: async (jid) => socketGroupCache.get(jid),
  });

  pairingSock = sock;
  if (!state.creds.registered && !globalThis.__pairingPageStarted) {
    globalThis.__pairingPageStarted = true;
    startPairingPage();
  }

  sock.ev.on('creds.update', saveCreds);

  // Vinculacion con codigo de 8 digitos (sin QR): si BOT_NUMBER esta
  // definido y la sesion aun no esta registrada, se pide el codigo y se
  // imprime en la consola para meterlo en el telefono del bot:
  // WhatsApp > Dispositivos vinculados > Vincular un dispositivo >
  // Vincular con numero de telefono.
  if (botNumber && !state.creds.registered) {
    setTimeout(requestCode, 3000);
  }

  globalThis.__mainSock = sock;
  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    // Sin QR: la vinculacion es solo con codigo de 8 digitos.
    if (qr && !botNumber) {
      console.log('[bot] Esperando el numero en la pagina de vinculacion o en BOT_NUMBER...');
    }

    if (connection === 'open') {
      console.log(`[bot] Conectado como ${sock.user?.id || 'desconocido'}`);
      // Precargar los metadatos de todos los grupos una sola vez
      sock.groupFetchAllParticipating().then((groups) => {
        for (const [jid, meta] of Object.entries(groups)) socketGroupCache.set(jid, meta);
        console.log(`[bot] Cache de ${Object.keys(groups).length} grupos lista`);
      }).catch(() => {});
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      console.log(`[bot] Conexion cerrada (codigo ${code}).`);
      if (loggedOut) {
        console.log('[bot] Sesion cerrada. Borra la carpeta session en Archivos y vuelve a desplegar para vincular de nuevo.');
      } else {
        console.log('[bot] Reconectando en 5 segundos...');
        setTimeout(start, 5000);
      }
    }
  });

  // Bienvenidas y despedidas
  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    socketGroupCache.del(id);
    try {
      const gs = groupSettings(groupSettingsStore, id);
      if (!gs.welcome && !gs.goodbye) return;
      for (const p of participants) {
        const jidP = typeof p === 'string' ? p : p.id;
        if (!jidP) continue;
        const name = jidP.split('@')[0];
        if (action === 'add' && gs.welcome) {
          let groupName = 'el grupo';
          let desc = '';
          try {
            const meta = await cachedMetadata(sock, id);
            groupName = meta.subject || groupName;
            desc = (meta.desc || '').slice(0, 300);
          } catch {}
          const caption = [
            `🎉 *¡Bienvenido/a @${name}!*`,
            `👥 Grupo: *${groupName}*`,
            desc ? `\n📜 ${desc}` : '',
            '',
            '🎧 Soy *Nova Bot*. Escribe *.menu* para ver todo lo que puedo hacer: música, descargas, IA y más.',
            '🙏 Respeta las reglas del grupo y diviértete.',
          ].filter(Boolean).join('\n');
          let image = Buffer.from(menuImageBase64, 'base64');
          const customPath = `welcome-images/${id.replace(/[^0-9]/g, '')}.jpg`;
          if (fs.existsSync(customPath)) {
            image = fs.readFileSync(customPath);
          } else {
            try {
              const pp = await sock.profilePictureUrl(jidP, 'image');
              if (pp) image = { url: pp };
            } catch {}
          }
          await sock.sendMessage(id, { image, caption, mentions: [jidP] });
        } else if (action === 'remove' && (gs.goodbye || gs.welcome)) {
          await sock.sendMessage(id, { text: `👋 *Despedida*\n\n@${name} salió del grupo. ¡Que le vaya bien! 🍀`, mentions: [jidP] });
        }
      }
    } catch (err) {
      console.error('[grupos] bienvenida:', err?.message || err);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      await handleMessage(sock, msg);
    }
  });
}

// Contador de actividad para .top (mensajes por usuario y grupo)
let activity = {};
try { activity = JSON.parse(fs.readFileSync('activity.json', 'utf8')); } catch {}
let activityDirty = false;
setInterval(() => {
  if (!activityDirty) return;
  activityDirty = false;
  fs.writeFile('activity.json', JSON.stringify(activity), () => {});
}, 60_000);
// Recordatorios (.recordatorio): revisa cada minuto
setInterval(async () => {
  let list = [];
  try { list = JSON.parse(fs.readFileSync('reminders.json', 'utf8')); } catch { return; }
  const now = Date.now();
  const due = list.filter((r) => r.at <= now);
  if (!due.length) return;
  fs.writeFileSync('reminders.json', JSON.stringify(list.filter((r) => r.at > now)));
  for (const r of due) {
    try {
      await globalThis.__mainSock?.sendMessage(r.jid, {
        text: `⏰ *Recordatorio* @${r.sender}\n${r.text}`,
        mentions: [`${r.sender}@s.whatsapp.net`],
      });
    } catch {}
  }
}, 60_000);

export function topActivity(jid) {
  return Object.entries(activity[jid] || {}).sort((a, b) => b[1] - a[1]).slice(0, 10);
}
function countActivity(jid, sender) {
  if (!isGroup(jid)) return;
  activity[jid] = activity[jid] || {};
  const prev = activity[jid][sender];
  const count = (typeof prev === 'object' ? prev.count : prev || 0) + 1;
  activity[jid][sender] = { count, last: Date.now() };
  activityDirty = true;
}

async function handleMessage(sock, msg) {
      try {
        if (!msg.message || msg.key.fromMe) return;
        const jid = msg.key.remoteJid;
        if (msg.message.protocolMessage?.type === 0) {
          await handleRevoke(sock, msg);
          return;
        }
        rememberMessage(msg);
        if (!jid || jid === 'status@broadcast') return;

        const text = textOf(msg).trim();
        // Antilink: borra enlaces de quienes no son admins
        if (isGroup(jid) && groupSettings(groupSettingsStore, jid).antilink && LINK_RE.test(text)) {
          const senderLink = (msg.key.participant || '').split('@')[0].split(':')[0];
          const meta = await cachedMetadata(sock, jid).catch(() => null);
          const admins = (meta?.participants || []).filter((p) => p.admin).flatMap((p) => [p.id, p.lid, p.phoneNumber].filter(Boolean).map((x) => x.split('@')[0].split(':')[0]));
          if (!admins.includes(senderLink)) {
            await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
            await sock.sendMessage(jid, {
              text: `🚫 @${senderLink} los enlaces no estan permitidos en este grupo.`,
              mentions: [msg.key.participant],
            }).catch(() => {});
            return;
          }
        }
        const sender0 = (msg.key.participant || jid).split('@')[0].split(':')[0];
        countActivity(jid, sender0);
        rememberChatText(jid, sender0, text);
        // Muteo, anti-spam, afk, reaccion automatica y adivina-cancion
        const extraConsumed = await handleExtraMessage({ sock, msg, jid, sender: sender0, text });
        if (extraConsumed) return;
        if (!text.startsWith(config.prefix)) {
          // Respuesta a la eleccion audio/video del .play (1 o 2)
          const replied = await handleReply({ sock, msg, jid, sender: sender0, text });
          if (!replied) {
            const isOwner0 = config.ownerNumber !== '' && sender0 === config.ownerNumber;
            await handleNatural({ sock, msg, jid, sender: sender0, text, isOwner: isOwner0 });
          }
          return;
        }

        const [rawCmd, ...args] = text.slice(config.prefix.length).trim().split(/\s+/);
        const cmd = (rawCmd || '').toLowerCase();
        if (cmd === 'jadibot' || cmd === 'bots') {
          const senderJ = (msg.key.participant || jid).split('@')[0].split(':')[0];
          if (cmd === 'bots') {
            const list = [...subBots.keys()];
            await sock.sendMessage(jid, {
              text: list.length ? `🤖 Sub-bots activos: ${list.length}` : 'No hay sub-bots activos. Escribe .jadibot para crear el tuyo.',
            }, { quoted: msg });
          } else if (jid.endsWith('@g.us')) {
            await sock.sendMessage(jid, { text: 'El .jadibot se pide en privado, escribeme directo.' }, { quoted: msg });
          } else {
            await startSubBot(sock, jid, msg, senderJ);
          }
          return;
        }
        const handler = commands[cmd];
        if (!handler) return;

        const sender = (msg.key.participant || jid).split('@')[0].split(':')[0];
        if (tooFast(sender)) return;
        const isOwner = config.ownerNumber !== '' && sender === config.ownerNumber;

        console.log(`[cmd] ${config.prefix}${cmd} de ${sender} en ${jid}`);
        await handler({ sock, msg, jid, args, sender, isOwner });
      } catch (err) {
        console.error('[error] procesando mensaje:', err?.message || err);
      }
}

// Sub-bots: otros numeros vinculados con codigo de 8 digitos, cada uno
// con su sesion en subbots/<numero>, corriendo en el mismo servidor.
const subBots = new Map();
const MAX_SUBBOTS = 5;

async function startSubBot(mainSock, jid, msg, number) {
  if (subBots.has(number)) {
    await mainSock.sendMessage(jid, { text: 'Tu numero ya es sub-bot activo.' }, { quoted: msg });
    return;
  }
  if (subBots.size >= MAX_SUBBOTS) {
    await mainSock.sendMessage(jid, { text: 'Ya no caben mas sub-bots por ahora.' }, { quoted: msg });
    return;
  }
  const { state, saveCreds } = await useMultiFileAuthState(`subbots/${number}`);
  const { version } = await fetchLatestBaileysVersion();
  const sub = makeWASocket({
    version, auth: state, logger, printQRInTerminal: false,
    browser: ['Mac OS', 'Chrome', '14.4.1'],
    cachedGroupMetadata: async (g) => socketGroupCache.get(g),
  });
  subBots.set(number, sub);
  sub.ev.on('creds.update', saveCreds);
  sub.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) await handleMessage(sub, m);
  });
  sub.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      console.log(`[subbot] ${number} conectado`);
      await mainSock.sendMessage(jid, { text: '✅ Tu numero ya es sub-bot. Metelo a tus grupos y responde igual que yo.' }).catch(() => {});
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      subBots.delete(number);
      if (code !== DisconnectReason.loggedOut && state.creds.registered) {
        setTimeout(() => startSubBot(mainSock, jid, msg, number).catch(() => {}), 5000);
      }
    }
  });
  if (!state.creds.registered) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const code = await sub.requestPairingCode(number);
      const pretty = code?.match(/.{1,4}/g)?.join('-') || code;
      await mainSock.sendMessage(jid, {
        text: `🔑 Tu codigo de vinculacion es: *${pretty}*\n\nEn tu WhatsApp: Dispositivos vinculados > Vincular un dispositivo > Vincular con numero de telefono, y mete el codigo.`,
      }, { quoted: msg });
    } catch (err) {
      subBots.delete(number);
      await mainSock.sendMessage(jid, { text: `No pude generar tu codigo. ${err?.message || ''}`.trim() }, { quoted: msg });
    }
  }
}

// Limpieza automatica: borra cache de mas de 3 dias cada 6 horas para
// que el disco de Botkeep no se llene con descargas y sub-bots.
function autoClean() {
  try {
    const dir = 'cache';
    if (!fs.existsSync(dir)) return;
    const limit = Date.now() - 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const file of fs.readdirSync(dir)) {
      const full = path.join(dir, file);
      try {
        if (fs.statSync(full).mtimeMs < limit) { fs.unlinkSync(full); removed++; }
      } catch {}
    }
    if (removed) console.log(`[limpieza] ${removed} archivos de cache borrados`);
  } catch (err) {
    console.error('[limpieza]', err?.message || err);
  }
}
autoClean();
setInterval(autoClean, 30 * 60 * 1000);
// Saludo/cancion del dia e inactividad: diario 8 a. m. CDMX
startDailyJobs(groupSettingsStore);

start().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
