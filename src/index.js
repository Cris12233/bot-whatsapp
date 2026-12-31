import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import readline from 'node:readline';
import { config } from './config.js';
import { commands } from './commands.js';

const logger = pino({ level: 'silent' });

// Numero del bot para la vinculacion con codigo de 8 digitos.
// Sale de BOT_NUMBER o se pide en la consola al arrancar.
let botNumber = config.botNumber;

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
        '(ejemplo Mexico: 5215512345678) y pulsa Enter.\n' +
        'Dejalo vacio y pulsa Enter para vincular con QR: ',
    );
    botNumber = String(answer || '').replace(/\D/g, '');
    if (botNumber) {
      console.log(`[bot] Numero recibido: ${botNumber}. Pidiendo codigo de 8 digitos...`);
    } else {
      console.log('[bot] Sin numero: se vinculara con QR.');
    }
  }

  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: [config.botName, 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  // Vinculacion con codigo de 8 digitos (sin QR): si BOT_NUMBER esta
  // definido y la sesion aun no esta registrada, se pide el codigo y se
  // imprime en la consola para meterlo en el telefono del bot:
  // WhatsApp > Dispositivos vinculados > Vincular un dispositivo >
  // Vincular con numero de telefono.
  if (botNumber && !state.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(botNumber);
        const formatted = code?.match(/.{1,4}/g)?.join('-') || code;
        console.log('\n========================================');
        console.log(`  CODIGO DE VINCULACION: ${formatted}`);
        console.log('========================================');
        console.log('En el telefono del bot: WhatsApp > Dispositivos vinculados');
        console.log('> Vincular un dispositivo > Vincular con numero de telefono\n');
      } catch (err) {
        console.error('[bot] No se pudo pedir el codigo de vinculacion:', err?.message || err);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && !botNumber) {
      console.log('\nEscanea este QR con el WhatsApp del numero del bot:');
      console.log('WhatsApp > Ajustes > Dispositivos vinculados > Vincular un dispositivo\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      console.log(`[bot] Conectado como ${sock.user?.id || 'desconocido'}`);
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      console.log(`[bot] Conexion cerrada (codigo ${code}).`);
      if (loggedOut) {
        console.log('[bot] Sesion cerrada desde el telefono. Borra la carpeta de sesion y vuelve a escanear el QR.');
      } else {
        console.log('[bot] Reconectando en 5 segundos...');
        setTimeout(start, 5000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;
        const jid = msg.key.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;

        const text = textOf(msg).trim();
        if (!text.startsWith(config.prefix)) continue;

        const [rawCmd, ...args] = text.slice(config.prefix.length).trim().split(/\s+/);
        const cmd = (rawCmd || '').toLowerCase();
        const handler = commands[cmd];
        if (!handler) continue;

        const sender = (msg.key.participant || jid).split('@')[0].split(':')[0];
        const isOwner = config.ownerNumber !== '' && sender === config.ownerNumber;

        console.log(`[cmd] ${config.prefix}${cmd} de ${sender} en ${jid}`);
        await handler({ sock, msg, jid, args, sender, isOwner });
      } catch (err) {
        console.error('[error] procesando mensaje:', err?.message || err);
      }
    }
  });
}

start().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
