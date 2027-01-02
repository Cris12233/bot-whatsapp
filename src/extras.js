// Funciones extra elegidas por Cristian (2027-01-01):
// .afk, .frase, .resumen, .apodo, .meme, .sorteo, reaccion automatica,
// cancion del dia, .fantasma, saludo de mananas, .adivina-cancion,
// .mapa, .subasta/.puja y moderacion avanzada (.warn/.mute/anti-spam/
// inactividad). Sin librerias nuevas y con caches chicos en RAM.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { config } from './config.js';
import { isGroup, groupSettings, saveSettings, cachedMetadata, targetOf } from './groups.js';
import { askAI, weather } from './utils.js';

const numOf = (id) => (id || '').split('@')[0].split(':')[0];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const norm = (s) => String(s || '')
  .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9ñ ]/gi, ' ').replace(/\s+/g, ' ').trim();

function agoText(t) {
  const mins = Math.floor((Date.now() - t) / 60000);
  if (mins < 1) return 'hace un momento';
  if (mins < 60) return `hace ${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24);
  return `hace ${d} día${d === 1 ? '' : 's'}`;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data)); } catch (err) {
    console.error('[extras] no pude guardar', file, err?.message || err);
  }
}
const readActivity = () => readJson('activity.json', {});
function activityOf(activity, jid, num) {
  const v = activity[jid]?.[num];
  if (!v) return { count: 0, last: 0 };
  return typeof v === 'object' ? { count: v.count || 0, last: v.last || 0 } : { count: v, last: 0 };
}

// ---------- Exclusivas (catalogo en exclusivas.json, archivos en Drive) ----------
function loadCatalog() {
  const c = readJson('exclusivas.json', []);
  return Array.isArray(c) ? c.filter((s) => s && s.title && s.url) : [];
}
async function fetchExclusiva(song) {
  const id = song.url.match(/\/d\/([\w-]+)/)?.[1] || song.url.match(/[?&]id=([\w-]+)/)?.[1];
  const link = id
    ? `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`
    : song.url;
  const res = await fetch(link, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error('No pude traerla de Drive.');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error('El archivo vino vacío.');
  if (buffer.length > 60 * 1024 * 1024) throw new Error('La canción pesa más de 60 MB.');
  return buffer;
}
async function sendExclusiva(sock, jid, song, caption) {
  const buffer = await fetchExclusiva(song);
  await sock.sendMessage(jid, {
    document: buffer,
    mimetype: 'audio/mpeg',
    fileName: `${song.title}.mp3`,
    caption: caption || `🎧 ${song.title} (exclusiva)`,
  });
}

// ---------- Identidades de grupo (id / lid / phoneNumber) ----------
async function resolveParticipant(sock, jid, anyId) {
  const num = numOf(anyId);
  let participant = null;
  if (isGroup(jid)) {
    const meta = await cachedMetadata(sock, jid).catch(() => null);
    participant = (meta?.participants || []).find((p) =>
      [p.id, p.lid, p.phoneNumber].filter(Boolean).map(numOf).includes(num)) || null;
  }
  const aliases = participant
    ? [participant.id, participant.lid, participant.phoneNumber].filter(Boolean).map(numOf)
    : [num];
  let phone = participant?.phoneNumber ? numOf(participant.phoneNumber)
    : (String(participant?.id || '').endsWith('@s.whatsapp.net') ? numOf(participant.id) : null);
  if (!phone) {
    try {
      const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(participant?.lid || participant?.id || anyId);
      if (pn) phone = numOf(pn);
    } catch {}
  }
  if (phone && !aliases.includes(phone)) aliases.push(phone);
  const key = phone || (participant ? numOf(participant.id) : num);
  return {
    key,
    aliases,
    participant,
    phone,
    mentionJid: phone ? `${phone}@s.whatsapp.net` : (participant?.id || `${num}@s.whatsapp.net`),
    display: key,
  };
}
function isAdminNum(meta, num) {
  return (meta?.participants || [])
    .filter((p) => p.admin)
    .flatMap((p) => [p.id, p.lid, p.phoneNumber].filter(Boolean).map(numOf))
    .includes(num);
}
function botNums(sock) {
  return [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
}

const whoOf = (info, fallback) => info?.phone ? `@${info.phone}` : (fallback || 'esa persona');
// Nombre/numero real del remitente: participantAlt trae el telefono cuando participant es LID
function senderWho(msg, sender) {
  const alt = msg?.key?.participantAlt || '';
  if (String(alt).endsWith('@s.whatsapp.net')) return { text: `@${numOf(alt)}`, mention: alt };
  const part = msg?.key?.participant || '';
  if (String(part).endsWith('@s.whatsapp.net')) return { text: `@${sender}`, mention: part };
  return { text: msg?.pushName || 'esa persona', mention: part || null };
}

// ---------- Moderacion: advertencias, muteos, inactividad ----------
const MOD_FILE = 'moderacion.json';
let mod = readJson(MOD_FILE, {});
function modOf(jid) {
  if (!mod[jid]) mod[jid] = { warns: {}, mutes: {}, inactividadDias: null, inactividadWarned: {} };
  const m = mod[jid];
  m.warns = m.warns || {};
  m.mutes = m.mutes || {};
  m.inactividadWarned = m.inactividadWarned || {};
  return m;
}
const saveMod = () => writeJson(MOD_FILE, mod);

// Suma una advertencia; a la 3a expulsa y limpia. Devuelve {count, kicked}.
async function addWarn(sock, jid, info, motivo) {
  const m = modOf(jid);
  const entry = m.warns[info.key] || { count: 0, reasons: [] };
  entry.count += 1;
  entry.reasons = [...(entry.reasons || []), { motivo, at: Date.now() }].slice(-5);
  m.warns[info.key] = entry;
  saveMod();
  if (entry.count >= 3) {
    let kicked = false;
    try {
      await sock.groupParticipantsUpdate(jid, [info.mentionJid], 'remove');
      kicked = true;
    } catch (err) {
      console.error('[moderacion] no pude expulsar:', err?.message || err);
    }
    if (kicked) {
      delete m.warns[info.key];
      delete m.mutes[info.key];
      saveMod();
    }
    return { count: entry.count, kicked };
  }
  return { count: entry.count, kicked: false };
}

async function warnAnnounce(sock, jid, info, motivo, result) {
  const text = result.kicked
    ? `🚪 ${whoOf(info)} llegó a *3 advertencias* y fue expulsado del grupo.\nMotivo: ${motivo}`
    : `⚠️ *Advertencia ${result.count}/3* para ${whoOf(info)}\nMotivo: ${motivo}\n_A la 3ª, fuera del grupo._`;
  await sock.sendMessage(jid, { text, mentions: [info.mentionJid] }).catch(() => {});
}

// ---------- .afk ----------
const afkMap = new Map(); // senderNum -> { reason, since, lastNotice }

// ---------- Reaccion automatica ----------
const REACTIONS = [
  [/\b(jaja+|jeje+|haha+)\b|😂|🤣/, '😂', 0.5],
  [/\bgracias\b/, '❤️', 0.8],
  [/feliz cumple/, '🎂', 1],
  [/\b(felicidades|enhorabuena)\b/, '🎉', 0.9],
  [/\bte amo\b|\bte quiero\b/, '❤️', 0.8],
  [/buenos dias/, '☀️', 0.4],
  [/buenas noches/, '🌙', 0.4],
  [/\bwow\b|\bno manches\b/, '😮', 0.5],
  [/\bfeliz\b|\bgenial\b/, '😊', 0.3],
];
const lastReactionAt = new Map(); // jid -> ts (no saturar el grupo)

// ---------- .resumen: ultimos mensajes de texto por grupo (RAM) ----------
const recentTexts = new Map(); // jid -> [{sender, text}]
export function rememberChatText(jid, sender, text) {
  if (!isGroup(jid) || !text || text.startsWith(config.prefix)) return;
  const list = recentTexts.get(jid) || [];
  list.push({ sender, text: text.slice(0, 200) });
  while (list.length > 60) list.shift();
  recentTexts.set(jid, list);
  if (recentTexts.size > 50) recentTexts.delete(recentTexts.keys().next().value);
}

// ---------- .adivina-cancion ----------
const guessGames = new Map(); // jid -> {title, tokenSets, timer}
function titleTokenSets(title) {
  const stop = new Set(['feat', 'ft', 'official', 'video', 'audio', 'letra', 'lyric', 'lyrics', 'remix', 'version', 'en', 'vivo', 'live']);
  const tokens = (s) => norm(s).split(' ').filter((w) => w.length > 2 && !stop.has(w));
  const parts = String(title).split(/\s+-\s+/);
  const sets = [tokens(title)];
  if (parts.length > 1) sets.push(tokens(parts.slice(1).join(' ')), tokens(parts[0]));
  return sets.filter((s) => s.length);
}
function isCorrectGuess(game, text) {
  const guess = norm(text);
  if (guess.length < 3) return false;
  const guessTokens = new Set(guess.split(' '));
  return game.tokenSets.some((set) => {
    const hits = set.filter((w) => guessTokens.has(w)).length;
    return hits >= Math.max(1, Math.ceil(set.length * 0.6));
  });
}
function clipOpus(buffer, jid) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync('cache', { recursive: true });
    const tmp = `cache/adivina-${jid.replace(/[^0-9]/g, '')}.audio`;
    fs.writeFileSync(tmp, buffer);
    const attempt = (start) => {
      const ff = spawn(ffmpegPath, [
        '-y', '-ss', String(start), '-t', '12', '-i', tmp,
        '-vn', '-c:a', 'libopus', '-b:a', '48k', '-f', 'ogg', 'pipe:1',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks = [];
      ff.stdout.on('data', (d) => chunks.push(d));
      ff.on('error', (err) => { try { fs.unlinkSync(tmp); } catch {} reject(err); });
      ff.on('close', () => {
        const out = Buffer.concat(chunks);
        if (out.length > 2000) {
          try { fs.unlinkSync(tmp); } catch {}
          resolve(out);
        } else if (start > 0) {
          attempt(0); // cancion corta: clip desde el inicio
        } else {
          try { fs.unlinkSync(tmp); } catch {}
          reject(new Error('No pude recortar la canción.'));
        }
      });
    };
    attempt(25);
  });
}

// ---------- .subasta ----------
const auctions = new Map(); // jid -> {best, timer, song}
const SPENT_FILE = 'subasta-gastos.json';
function spentOf(jid, sender) {
  return readJson(SPENT_FILE, {})[jid]?.[sender] || 0;
}
function addSpent(jid, sender, amount) {
  const data = readJson(SPENT_FILE, {});
  data[jid] = data[jid] || {};
  data[jid][sender] = (data[jid][sender] || 0) + amount;
  writeJson(SPENT_FILE, data);
}
function balanceOf(jid, sender) {
  return activityOf(readActivity(), jid, sender).count - spentOf(jid, sender);
}

// ---------- Anti-spam ----------
const spamWindows = new Map(); // jid|sender -> [timestamps]
const spamWarnedAt = new Map(); // jid|sender -> ts de ultima advertencia auto

// ---------- Frases ----------
const FRASES = [
  'El éxito es la suma de pequeños esfuerzos repetidos cada día. 💪',
  'No cuentes los días, haz que los días cuenten. 🌅',
  'La disciplina vence al talento cuando el talento no se disciplina. 🔥',
  'Si puedes soñarlo, puedes lograrlo. ✨',
  'Cada día es una nueva oportunidad de empezar de cero. 🌱',
  'No te rindas: las grandes cosas toman tiempo. ⏳',
  'La actitud es una pequeña cosa que hace una gran diferencia. 😊',
  'Cree en ti y todo será posible. 🌟',
  'El único límite es el que tú te pones. 🚀',
  'Haz hoy lo que otros no quieren, y mañana vivirás como otros no pueden. 🏆',
  'La suerte favorece a los valientes. 🍀',
  'Un paso a la vez también es avanzar. 👣',
  'Tu único rival eres tú de ayer. 🥊',
  'Donde hay voluntad, hay camino. 🛣️',
  'La paciencia es amarga, pero su fruto es dulce. 🍎',
  'No esperes el momento perfecto, haz perfecto el momento. ⏰',
  'Los sueños no funcionan a menos que tú trabajes. 🛠️',
  'Sé la energía que quieres atraer. ⚡',
  'Caer está permitido, levantarse es obligatorio. 🧗',
  'La constancia es la clave de todo logro. 🔑',
  'Hoy es un buen día para tener un gran día. ☀️',
  'Lo que no te mata, te hace más fuerte. 🦁',
  'Piensa en grande y atrévete a fallar. 🎯',
  'La mejor venganza es un éxito rotundo. 👑',
  'Nadie es como tú, y ese es tu poder. 💎',
  'El trabajo duro supera al talento natural. 🏋️',
  'Menos quejas, más acción. 🎬',
  'Tu futuro se crea con lo que haces hoy. 🔮',
  'La felicidad no es algo hecho, viene de tus acciones. 😄',
  'Si el plan no funciona, cambia el plan, no la meta. 🗺️',
  'Eres más fuerte de lo que crees. 💥',
  'La vida es corta: sonríe mientras tengas dientes. 😁',
  'Hazlo con pasión o no lo hagas. ❤️‍🔥',
  'El miedo es solo una ilusión. 🌫️',
  'Aprende de ayer, vive hoy, espera mañana. 📅',
  'La excelencia no es un acto, es un hábito. 🏅',
  'Rodéate de gente que te haga crecer. 🌳',
  'Tu actitud determina tu dirección. 🧭',
  'No hay atajos para los lugares que valen la pena. 🏔️',
  'Empieza donde estás, usa lo que tienes, haz lo que puedas. 🎒',
];
export const randomFrase = () => pick(FRASES);

// ---------- .mapa: ladas de Mexico y codigos de pais ----------
const LADAS = {
  55: 'CDMX / Edomex', 56: 'CDMX / Edomex', 33: 'Guadalajara, Jalisco', 81: 'Monterrey, NL',
  222: 'Puebla', 442: 'Querétaro', 664: 'Tijuana, BC', 656: 'Cd. Juárez, Chihuahua',
  614: 'Chihuahua', 999: 'Mérida, Yucatán', 998: 'Cancún, Q. Roo', 744: 'Acapulco, Guerrero',
  229: 'Veracruz', 477: 'León, Guanajuato', 449: 'Aguascalientes', 618: 'Durango',
  844: 'Saltillo, Coahuila', 871: 'Torreón, Coahuila', 833: 'Tampico, Tamaulipas',
  951: 'Oaxaca', 961: 'Tuxtla Gutiérrez, Chiapas', 443: 'Morelia, Michoacán',
  662: 'Hermosillo, Sonora', 667: 'Culiacán, Sinaloa', 644: 'Cd. Obregón, Sonora',
  686: 'Mexicali, BC', 612: 'La Paz, BCS', 981: 'Campeche', 993: 'Villahermosa, Tabasco',
  228: 'Xalapa, Veracruz', 312: 'Colima', 311: 'Tepic, Nayarit', 492: 'Zacatecas',
  444: 'San Luis Potosí', 753: 'Lázaro Cárdenas, Michoacán', 722: 'Toluca, Edomex',
  771: 'Pachuca, Hidalgo', 777: 'Cuernavaca, Morelos', 246: 'Tlaxcala',
  868: 'Matamoros, Tamaulipas', 899: 'Reynosa, Tamaulipas', 867: 'Nuevo Laredo, Tamaulipas',
  834: 'Cd. Victoria, Tamaulipas', 921: 'Coatzacoalcos, Veracruz', 938: 'Cd. del Carmen, Campeche',
  669: 'Mazatlán, Sinaloa', 668: 'Los Mochis, Sinaloa', 653: 'San Luis Río Colorado, Sonora',
  631: 'Nogales, Sonora', 622: 'Guaymas, Sonora', 624: 'Los Cabos, BCS',
  322: 'Puerto Vallarta, Jalisco', 351: 'Zamora, Michoacán', 461: 'Celaya, Guanajuato',
  462: 'Irapuato, Guanajuato', 415: 'San Miguel de Allende, Guanajuato',
  427: 'San Juan del Río, Querétaro', 452: 'Uruapan, Michoacán', 481: 'Cd. Valles, SLP',
  493: 'Fresnillo, Zacatecas', 646: 'Ensenada, BC', 639: 'Delicias, Chihuahua',
  629: 'Parral, Chihuahua', 866: 'Monclova, Coahuila', 877: 'Acuña, Coahuila',
  878: 'Piedras Negras, Coahuila', 983: 'Chetumal, Q. Roo', 984: 'Playa del Carmen, Q. Roo',
  987: 'Cozumel, Q. Roo', 238: 'Tehuacán, Puebla', 782: 'Poza Rica, Veracruz',
  783: 'Tuxpan, Veracruz', 922: 'Minatitlán, Veracruz', 967: 'San Cristóbal, Chiapas',
  963: 'Comitán, Chiapas', 937: 'Cárdenas, Tabasco', 832: 'Mante, Tamaulipas',
  488: 'Matehuala, SLP', 487: 'Rioverde, SLP', 494: 'Jerez, Zacatecas',
  395: 'San Juan de los Lagos, Jalisco', 348: 'Arandas, Jalisco', 378: 'Tepatitlán, Jalisco',
  341: 'Cd. Guzmán, Jalisco', 473: 'Guanajuato capital', 474: 'Lagos de Moreno, Jalisco',
  453: 'Apatzingán, Michoacán', 459: 'Tacámbaro, Michoacán', 715: 'Zitácuaro, Michoacán',
  733: 'Iguala, Guerrero', 747: 'Chilpancingo, Guerrero', 954: 'Puerto Escondido, Oaxaca',
  971: 'Juchitán, Oaxaca', 287: 'Tuxtepec, Oaxaca', 294: 'San Andrés Tuxtla, Veracruz',
  687: 'Guasave, Sinaloa', 673: 'Guamúchil, Sinaloa', 638: 'Puerto Peñasco, Sonora',
  637: 'Caborca, Sonora', 642: 'Navojoa, Sonora', 613: 'Cd. Constitución, BCS',
  616: 'San Quintín, BC', 241: 'Apizaco, Tlaxcala', 244: 'Atlixco, Puebla',
  231: 'Teziutlán, Puebla', 776: 'Huauchinango, Puebla', 797: 'Chignahuapan, Puebla',
};
const COUNTRIES = [
  ['593', 'Ecuador'], ['591', 'Bolivia'], ['595', 'Paraguay'], ['598', 'Uruguay'],
  ['502', 'Guatemala'], ['503', 'El Salvador'], ['504', 'Honduras'], ['505', 'Nicaragua'],
  ['506', 'Costa Rica'], ['507', 'Panamá'], ['351', 'Portugal'], ['353', 'Irlanda'],
  ['358', 'Finlandia'], ['420', 'Chequia'], ['421', 'Eslovaquia'], ['380', 'Ucrania'],
  ['852', 'Hong Kong'], ['886', 'Taiwán'], ['971', 'Emiratos Árabes'], ['972', 'Israel'],
  ['52', 'México'], ['34', 'España'], ['54', 'Argentina'], ['55', 'Brasil'], ['56', 'Chile'],
  ['57', 'Colombia'], ['51', 'Perú'], ['58', 'Venezuela'], ['53', 'Cuba'], ['44', 'Reino Unido'],
  ['49', 'Alemania'], ['33', 'Francia'], ['39', 'Italia'], ['31', 'Países Bajos'],
  ['32', 'Bélgica'], ['41', 'Suiza'], ['43', 'Austria'], ['46', 'Suecia'], ['47', 'Noruega'],
  ['48', 'Polonia'], ['81', 'Japón'], ['82', 'Corea del Sur'], ['86', 'China'], ['91', 'India'],
  ['61', 'Australia'], ['64', 'Nueva Zelanda'], ['27', 'Sudáfrica'], ['20', 'Egipto'],
  ['90', 'Turquía'], ['98', 'Irán'], ['92', 'Pakistán'], ['62', 'Indonesia'], ['63', 'Filipinas'],
  ['65', 'Singapur'], ['66', 'Tailandia'], ['84', 'Vietnam'], ['7', 'Rusia/Kazajistán'],
  ['1', 'EE. UU./Canadá'],
];
function placeOfPhone(phone) {
  if (!phone) return null;
  for (const [code, name] of COUNTRIES) {
    if (!phone.startsWith(code)) continue;
    if (code !== '52') return name;
    let local = phone.slice(2);
    if (local.length === 11 && local.startsWith('1')) local = local.slice(1);
    const lada3 = local.slice(0, 3);
    const lada2 = local.slice(0, 2);
    if (LADAS[lada3]) return `${LADAS[lada3]} (México)`;
    if (LADAS[lada2]) return `${LADAS[lada2]} (México)`;
    return 'México (lada no identificada)';
  }
  return 'Otro país';
}

// ---------- Comandos ----------
export function createExtraCommands({ settings, requireAdmin, toggleSetting, enqueue }) {
  globalThis.__groupSettingsStore = settings;
  const groupOnly = async (sock, msg, jid) => {
    if (isGroup(jid)) return true;
    await sock.sendMessage(jid, { text: 'Ese comando solo funciona en grupos.' }, { quoted: msg });
    return false;
  };
  const targetInfo = async (ctx) => {
    const target = targetOf(ctx.msg, ctx.args);
    if (!target) {
      await ctx.sock.sendMessage(ctx.jid, {
        text: 'Menciona a la persona o cita su mensaje.',
      }, { quoted: ctx.msg });
      return null;
    }
    return resolveParticipant(ctx.sock, ctx.jid, target);
  };

  return {
    afk: async ({ sock, msg, jid, args, sender }) => {
      const reason = args.join(' ').trim() || 'sin motivo';
      const info = await resolveParticipant(sock, jid, msg.key.participant || sender).catch(() => null);
      const who = info?.phone ? `@${info.phone}` : (msg.pushName || 'Alguien');
      afkMap.set(sender, { reason: reason.slice(0, 120), since: Date.now(), lastNotice: 0, who, mentionJid: info?.mentionJid });
      for (const a of info?.aliases || []) {
        if (!afkMap.has(a)) afkMap.set(a, afkMap.get(sender));
      }
      await sock.sendMessage(jid, {
        text: `💤 ${who} está AFK: *${reason.slice(0, 120)}*\n_Si lo mencionan, aviso. Cuando escriba, se quita solo._`,
        mentions: info?.mentionJid ? [info.mentionJid] : [],
      }, { quoted: msg });
    },

    frase: async ({ sock, msg, jid }) => {
      await sock.sendMessage(jid, { text: `💪 *Frase del momento*\n\n${randomFrase()}` }, { quoted: msg });
    },

    resumen: async ({ sock, msg, jid }) => {
      if (!(await groupOnly(sock, msg, jid))) return;
      const list = recentTexts.get(jid) || [];
      if (list.length < 5) {
        await sock.sendMessage(jid, {
          text: '📝 Todavía no hay suficientes mensajes recientes en este grupo para resumir. Platiquen un rato y vuelve a intentarlo.',
        }, { quoted: msg });
        return;
      }
      try {
        await sock.sendMessage(jid, { text: '📝 Resumiendo la plática...' }, { quoted: msg });
        const transcript = list.map((m) => `${m.sender}: ${m.text}`).join('\n').slice(0, 3500);
        const answer = await askAI(
          `Resume en español, en pocas líneas y con viñetas, de qué se habló en este grupo de WhatsApp. No inventes nada que no esté en los mensajes:\n${transcript}`,
          '', 4000,
        );
        await sock.sendMessage(jid, { text: `📝 *Resumen del grupo*\n\n${answer}` }, { quoted: msg });
      } catch (err) {
        await sock.sendMessage(jid, { text: err?.message || 'No pude resumir ahorita.' }, { quoted: msg });
      }
    },

    apodo: async (ctx) => {
      const { sock, msg, jid, sender } = ctx;
      if (!(await groupOnly(sock, msg, jid))) return;
      const target = targetOf(msg, ctx.args);
      const info = await resolveParticipant(sock, jid, target || msg.key.participant || sender);
      const activity = readActivity();
      // La actividad se guarda por numero del remitente (puede ser LID):
      // se busca por cualquiera de las identidades conocidas.
      const nums = info ? info.aliases : [sender];
      const count = Math.max(0, ...nums.map((n) => activityOf(activity, jid, n).count));
      const levels = [
        [0, 'El Nuevo 🌱'], [10, 'El Observador 👀'], [30, 'El Platicador 💬'],
        [75, 'El Animador 🎉'], [150, 'El Veterano 🎖️'], [300, 'El Alma del Grupo 🔥'],
        [600, 'La Leyenda 👑'], [1000, 'El Inmortal 🏆'],
      ];
      let level = levels[0];
      let next = null;
      for (let i = 0; i < levels.length; i++) {
        if (count >= levels[i][0]) { level = levels[i]; next = levels[i + 1] || null; }
      }
      const who = whoOf(info, target ? null : msg.pushName);
      const mention = info.mentionJid;
      await sock.sendMessage(jid, {
        text: `🏷️ ${who} es *${level[1]}*\n💬 Mensajes en el grupo: *${count}*` +
          (next ? `\n⬆️ Siguiente apodo: *${next[1]}* a los ${next[0]} mensajes` : '\n🏆 ¡Ya está en el nivel máximo!'),
        mentions: [mention],
      }, { quoted: msg });
    },

    meme: async ({ sock, msg, jid }) => {
      try {
        let data = null;
        for (let i = 0; i < 3 && !data; i++) {
          const subs = ['MemesEnEspanol', 'MemesESP', 'memeslatinos'];
          const res = await fetch(`https://meme-api.com/gimme/${subs[Math.floor(Math.random() * subs.length)]}`, {
            headers: { 'user-agent': 'Mozilla/5.0' },
          });
          if (!res.ok) throw new Error('La página de memes no respondió.');
          const d = await res.json();
          if (d && d.url && !d.nsfw && !d.spoiler) data = d;
        }
        if (!data) throw new Error('No salió un meme bueno, intenta de nuevo.');
        const caption = `😂 *${String(data.title || 'Meme').slice(0, 120)}*`;
        if (/\.gif(\?|$)/i.test(data.url)) {
          await sock.sendMessage(jid, { video: { url: data.url }, caption, gifPlayback: true }, { quoted: msg });
        } else {
          await sock.sendMessage(jid, { image: { url: data.url }, caption }, { quoted: msg });
        }
      } catch (err) {
        await sock.sendMessage(jid, { text: `No pude traer un meme ahorita. ${err?.message || ''}`.trim() }, { quoted: msg });
      }
    },

    sorteo: async ({ sock, msg, jid, args }) => {
      if (!(await groupOnly(sock, msg, jid))) return;
      const meta = await cachedMetadata(sock, jid).catch(() => null);
      const bots = botNums(sock);
      const pool = (meta?.participants || []).filter((p) =>
        ![p.id, p.lid, p.phoneNumber].filter(Boolean).map(numOf).some((n) => bots.includes(n)));
      if (!pool.length) {
        await sock.sendMessage(jid, { text: '🎁 No pude ver a los participantes del grupo.' }, { quoted: msg });
        return;
      }
      const winner = pick(pool);
      const winfo = await resolveParticipant(sock, jid, winner.id);
      const display = whoOf(winfo);
      const prize = args.join(' ').trim();
      await sock.sendMessage(jid, {
        text: `🎁 *¡SORTEO!* 🎁\n\n🥁 Y el ganador es...\n\n👑 ${display} 👑` +
          (prize ? `\n\n🏆 Premio: *${prize.slice(0, 100)}*` : '\n\n🎉 ¡Felicidades!'),
        mentions: [winfo.mentionJid],
      }, { quoted: msg });
    },

    reaccion: async (ctx) => toggleSetting(ctx, 'reaccion', 'Reacción automática'),
    canciondia: async (ctx) => toggleSetting(ctx, 'canciondia', 'Canción del día (8 a. m.)'),
    saludo: async (ctx) => toggleSetting(ctx, 'saludo', 'Saludo de mañanas (8 a. m.)'),

    fantasma: async ({ sock, msg, jid }) => {
      if (!(await groupOnly(sock, msg, jid))) return;
      const rows = Object.entries(readActivity()[jid] || {})
        .map(([num, v]) => [num, typeof v === 'object' ? v.last || 0 : 0])
        .filter(([, last]) => last)
        .sort((a, b) => a[1] - b[1])
        .slice(0, 5);
      if (!rows.length) {
        await sock.sendMessage(jid, { text: '👻 Todavía no tengo registro de actividad en este grupo.' }, { quoted: msg });
        return;
      }
      const infos = [];
      for (const [num] of rows) infos.push(await resolveParticipant(sock, jid, num));
      const lines = [
        '╭━━━〔 👻 *FANTASMAS DEL GRUPO* 〕━━━╮',
        '┃  Los que llevan más sin hablar',
        '╰━━━━━━━━━━━━━━━━━━━━╯',
        '',
        ...rows.map(([, last], i) => `${i + 1}. 👻 ${whoOf(infos[i])} — último mensaje ${agoText(last)}`),
        '',
        '¿Siguen vivos? 👀',
      ];
      await sock.sendMessage(jid, {
        text: lines.join('\n'),
        mentions: infos.map((i) => i.mentionJid),
      }, { quoted: msg });
    },

    'adivina-cancion': async ({ sock, msg, jid }) => {
      if (!(await groupOnly(sock, msg, jid))) return;
      if (guessGames.has(jid)) {
        await sock.sendMessage(jid, {
          text: '🎧 Ya hay una canción en juego. Adivina escribiendo el título o usa *.rendirse*.',
        }, { quoted: msg });
        return;
      }
      const catalog = loadCatalog();
      if (!catalog.length) {
        await sock.sendMessage(jid, { text: '🎧 Todavía no hay canciones cargadas para jugar.' }, { quoted: msg });
        return;
      }
      const { run } = enqueue(async () => {
        try {
          await sock.sendMessage(jid, { text: '🎧 Preparando el clip...' }, { quoted: msg });
          let song = null;
          let clip = null;
          let lastErr = null;
          for (let i = 0; i < 3 && !clip; i++) {
            song = pick(catalog);
            try {
              clip = await clipOpus(await fetchExclusiva(song), jid);
            } catch (err) { lastErr = err; }
          }
          if (!clip) throw lastErr || new Error('No pude preparar el clip.');
          const game = { title: song.title, tokenSets: titleTokenSets(song.title), timer: null };
          game.timer = setTimeout(async () => {
            if (guessGames.get(jid) !== game) return;
            guessGames.delete(jid);
            await sock.sendMessage(jid, {
              text: `⏰ ¡Se acabó el tiempo! La canción era:\n🎧 *${game.title}*`,
            }).catch(() => {});
          }, 2 * 60_000);
          guessGames.set(jid, game);
          await sock.sendMessage(jid, {
            audio: clip, mimetype: 'audio/ogg; codecs=opus', ptt: true,
          }, { quoted: msg });
          await sock.sendMessage(jid, {
            text: '🎧 *¿Qué canción es?*\nEscribe el título en el grupo. Tienes *2 minutos*.\n_*.rendirse* para revelar._',
          });
        } catch (err) {
          await sock.sendMessage(jid, { text: `No pude empezar el juego. ${err?.message || ''}`.trim() }, { quoted: msg });
        }
      });
      await run;
    },

    rendirse: async ({ sock, msg, jid }) => {
      const game = guessGames.get(jid);
      if (!game) {
        await sock.sendMessage(jid, { text: '🎧 No hay ninguna canción en juego ahorita.' }, { quoted: msg });
        return;
      }
      clearTimeout(game.timer);
      guessGames.delete(jid);
      await sock.sendMessage(jid, { text: `🏳️ La canción era:\n🎧 *${game.title}*` }, { quoted: msg });
    },

    mapa: async ({ sock, msg, jid }) => {
      if (!(await groupOnly(sock, msg, jid))) return;
      const meta = await cachedMetadata(sock, jid).catch(() => null);
      if (!meta?.participants?.length) {
        await sock.sendMessage(jid, { text: '🗺️ No pude ver a los participantes del grupo.' }, { quoted: msg });
        return;
      }
      const counts = new Map();
      let unknown = 0;
      for (const p of meta.participants) {
        let phone = p.phoneNumber
          ? numOf(p.phoneNumber)
          : (String(p.id || '').endsWith('@s.whatsapp.net') ? numOf(p.id) : null);
        if (!phone) {
          // Resolver LID -> numero con el mapa interno de Baileys
          const lid = String(p.lid || p.id || '');
          try {
            const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(lid);
            if (pn) phone = numOf(pn);
          } catch {}
        }
        if (!phone && numOf(sock.user?.lid) && numOf(p.lid || p.id) === numOf(sock.user.lid)) {
          phone = numOf(sock.user.id); // el propio bot
        }
        const place = placeOfPhone(phone);
        if (!place) { unknown += 1; continue; }
        counts.set(place, (counts.get(place) || 0) + 1);
      }
      const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const lines = [
        '╭━━━〔 🗺️ *MAPA DEL GRUPO* 〕━━━╮',
        `┃  ${meta.participants.length} miembros según su lada`,
        '╰━━━━━━━━━━━━━━━━━━━━╯',
        '',
        ...rows.map(([place, n]) => `📍 *${place}* — ${n}`),
      ];
      if (unknown) lines.push('', `❓ ${unknown} con número oculto (LID), no se pudo saber.`);
      await sock.sendMessage(jid, { text: lines.join('\n') }, { quoted: msg });
    },

    subasta: async ({ sock, msg, jid, sender }) => {
      if (!(await groupOnly(sock, msg, jid))) return;
      if (auctions.has(jid)) {
        await sock.sendMessage(jid, { text: '🔨 Ya hay una subasta en curso. Puja con *.puja <puntos>*' }, { quoted: msg });
        return;
      }
      const catalog = loadCatalog();
      if (!catalog.length) {
        await sock.sendMessage(jid, { text: '🔨 Todavía no hay canciones cargadas para subastar.' }, { quoted: msg });
        return;
      }
      const auction = { best: null, song: pick(catalog), timer: null };
      auction.timer = setTimeout(async () => {
        if (auctions.get(jid) !== auction) return;
        auctions.delete(jid);
        if (!auction.best) {
          await sock.sendMessage(jid, { text: '🔨 La subasta cerró sin pujas. ¡Nadie se llevó la exclusiva sorpresa! 😅' }).catch(() => {});
          return;
        }
        const { sender: winner, amount, privateJid, who: winnerWho } = auction.best;
        addSpent(jid, winner, amount);
        await sock.sendMessage(jid, {
          text: `🔨 *¡Vendida!* 👑 ${winnerWho?.text || 'El ganador'} ganó la exclusiva sorpresa por *${amount} puntos*.\n📩 Se la mando en privado...`,
          mentions: [winnerWho?.mention].filter(Boolean),
        }).catch(() => {});
        const { run } = enqueue(async () => {
          try {
            await sendExclusiva(sock, privateJid, auction.song,
              `🎧 ${auction.song.title} (exclusiva ganada en subasta 🔨)`);
          } catch (err) {
            await sock.sendMessage(jid, {
              text: `No pude mandarle la exclusiva al ganador. ${err?.message || ''}`.trim(),
            }).catch(() => {});
          }
        });
        await run;
      }, 60_000);
      auctions.set(jid, auction);
      await sock.sendMessage(jid, {
        text: [
          '🔨 *¡SUBASTA DE EXCLUSIVA SORPRESA!* 🔨',
          '',
          '🎧 Una canción que no ha salido, para el mejor postor.',
          '🪙 Tus puntos = tus mensajes en este grupo.',
          `💰 Tu saldo, ${senderWho(msg, sender).text}: *${balanceOf(jid, sender)} puntos*`,
          '',
          'Puja con *.puja <puntos>* — cierra en *60 segundos*.',
        ].join('\n'),
        mentions: [senderWho(msg, sender).mention].filter(Boolean),
      }, { quoted: msg });
    },

    puja: async ({ sock, msg, jid, args, sender }) => {
      const auction = auctions.get(jid);
      if (!auction) {
        await sock.sendMessage(jid, { text: '🔨 No hay subasta en curso. Empieza una con *.subasta*' }, { quoted: msg });
        return;
      }
      const amount = parseInt(args[0], 10);
      if (!Number.isInteger(amount) || amount <= 0) {
        await sock.sendMessage(jid, { text: 'Uso: *.puja <puntos>*  Ejemplo: .puja 50' }, { quoted: msg });
        return;
      }
      if (auction.best && amount <= auction.best.amount) {
        await sock.sendMessage(jid, {
          text: `🔨 La puja va en *${auction.best.amount}*. Tienes que ofrecer más.`,
        }, { quoted: msg });
        return;
      }
      const balance = balanceOf(jid, sender);
      if (amount > balance) {
        await sock.sendMessage(jid, {
          text: `🪙 No te alcanza: tu saldo es *${balance} puntos* (tus mensajes en el grupo menos lo ya gastado).`,
        }, { quoted: msg });
        return;
      }
      auction.best = {
        sender,
        who: senderWho(msg, sender),
        amount,
        privateJid: msg.key.participantAlt || msg.key.participant || `${sender}@s.whatsapp.net`,
      };
      await sock.sendMessage(jid, {
        text: `🔨 ${senderWho(msg, sender).text} puja *${amount} puntos*. ¿Alguien da más?`,
        mentions: [senderWho(msg, sender).mention].filter(Boolean),
      }, { quoted: msg });
    },

    // ----- Moderacion avanzada -----
    warn: async (ctx) => {
      const { sock, msg, jid, args, sender, isOwner } = ctx;
      if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
      const info = await targetInfo(ctx);
      if (!info) return;
      const motivo = args.join(' ').replace(/@\d+/g, '').trim() || 'sin motivo';
      const result = await addWarn(sock, jid, info, motivo.slice(0, 120));
      await warnAnnounce(sock, jid, info, motivo.slice(0, 120), result);
    },

    unwarn: async (ctx) => {
      const { sock, msg, jid, sender, isOwner } = ctx;
      if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
      const info = await targetInfo(ctx);
      if (!info) return;
      const m = modOf(jid);
      const entry = m.warns[info.key];
      if (!entry || entry.count <= 0) {
        await sock.sendMessage(jid, { text: `✅ ${whoOf(info)} no tiene advertencias.`, mentions: [info.mentionJid] }, { quoted: msg });
        return;
      }
      entry.count -= 1;
      if (entry.count <= 0) delete m.warns[info.key];
      saveMod();
      await sock.sendMessage(jid, {
        text: `✅ Se le quitó una advertencia a ${whoOf(info)}. Ahora lleva *${Math.max(0, entry.count)}/3*.`,
        mentions: [info.mentionJid],
      }, { quoted: msg });
    },

    warns: async (ctx) => {
      const { sock, msg, jid, sender } = ctx;
      if (!(await groupOnly(sock, msg, jid))) return;
      const target = targetOf(msg, ctx.args);
      const info = target ? await resolveParticipant(sock, jid, target) : null;
      const key = info ? info.key : sender;
      const display = whoOf(info, target ? null : msg.pushName);
      const mention = info ? info.mentionJid : `${sender}@s.whatsapp.net`;
      const entry = modOf(jid).warns[key];
      const reasons = (entry?.reasons || []).map((r) => `• ${r.motivo}`).join('\n');
      await sock.sendMessage(jid, {
        text: `⚠️ ${display} lleva *${entry?.count || 0}/3* advertencias.${reasons ? `\n${reasons}` : ''}`,
        mentions: [mention],
      }, { quoted: msg });
    },

    mute: async (ctx) => {
      const { sock, msg, jid, args, sender, isOwner } = ctx;
      if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
      const info = await targetInfo(ctx);
      if (!info) return;
      const m = args.join(' ').match(/(\d+)\s*(min|minutos?|h|horas?|d|dias?)/i);
      if (!m) {
        await sock.sendMessage(jid, { text: 'Uso: *.mute @usuario 10 min*  (también 2 h, 1 d)' }, { quoted: msg });
        return;
      }
      const n = parseInt(m[1], 10);
      const unit = m[2].toLowerCase();
      const ms = unit.startsWith('d') ? n * 86400000 : unit.startsWith('h') ? n * 3600000 : n * 60000;
      if (ms > 7 * 86400000) {
        await sock.sendMessage(jid, { text: '🔇 El muteo máximo es de 7 días.' }, { quoted: msg });
        return;
      }
      modOf(jid).mutes[info.key] = { until: Date.now() + ms, aliases: info.aliases };
      saveMod();
      await sock.sendMessage(jid, {
        text: `🔇 ${whoOf(info)} quedó muteado por *${n} ${unit.startsWith('d') ? 'día(s)' : unit.startsWith('h') ? 'hora(s)' : 'minuto(s)'}*. Si habla, borro su mensaje.`,
        mentions: [info.mentionJid],
      }, { quoted: msg });
    },

    unmute: async (ctx) => {
      const { sock, msg, jid, sender, isOwner } = ctx;
      if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
      const info = await targetInfo(ctx);
      if (!info) return;
      const m = modOf(jid);
      if (!m.mutes[info.key]) {
        await sock.sendMessage(jid, { text: `🔊 ${whoOf(info)} no está muteado.`, mentions: [info.mentionJid] }, { quoted: msg });
        return;
      }
      delete m.mutes[info.key];
      saveMod();
      await sock.sendMessage(jid, { text: `🔊 ${whoOf(info)} ya puede hablar de nuevo.`, mentions: [info.mentionJid] }, { quoted: msg });
    },

    inactividad: async (ctx) => {
      const { sock, msg, jid, args, sender, isOwner } = ctx;
      if (!(await requireAdmin(sock, msg, jid, sender, isOwner))) return;
      const m = modOf(jid);
      const arg = (args[0] || '').toLowerCase();
      if (!arg) {
        await sock.sendMessage(jid, {
          text: m.inactividadDias
            ? `😴 Advertencia por inactividad: *cada ${m.inactividadDias} días* sin hablar.\nCambiar: *.inactividad <días>* · Apagar: *.inactividad off*`
            : '😴 La advertencia por inactividad está apagada.\nActivar: *.inactividad 7* (días sin hablar)',
        }, { quoted: msg });
        return;
      }
      if (arg === 'off') {
        m.inactividadDias = null;
        saveMod();
        await sock.sendMessage(jid, { text: '😴 Advertencia por inactividad: desactivada ❌' }, { quoted: msg });
        return;
      }
      const dias = parseInt(arg, 10);
      if (!Number.isInteger(dias) || dias < 1 || dias > 90) {
        await sock.sendMessage(jid, { text: 'Uso: *.inactividad 7* (días, de 1 a 90) o *.inactividad off*' }, { quoted: msg });
        return;
      }
      m.inactividadDias = dias;
      saveMod();
      await sock.sendMessage(jid, {
        text: `😴 Listo: quien pase *${dias} días* sin hablar recibirá advertencia automática (una por periodo). Los admins no cuentan.`,
      }, { quoted: msg });
    },
  };
}

// ---------- Gancho por mensaje: muteo, anti-spam, afk, reaccion, adivina ----------
// Devuelve true si el mensaje ya quedó atendido (muteado o acierto del juego).
export async function handleExtraMessage({ sock, msg, jid, sender, text }) {
  const group = isGroup(jid);
  const isCommand = text.startsWith(config.prefix);
  const cmdName = isCommand ? (text.slice(config.prefix.length).trim().split(/\s+/)[0] || '').toLowerCase() : '';

  if (group) {
    // Muteo: borrar lo que hable el muteado
    const m = modOf(jid);
    const muteKeys = Object.keys(m.mutes);
    if (muteKeys.length) {
      let hitKey = muteKeys.find((k) => k === sender || (m.mutes[k].aliases || []).includes(sender));
      if (!hitKey) {
        const info = await resolveParticipant(sock, jid, sender).catch(() => null);
        if (info && m.mutes[info.key]) hitKey = info.key;
      }
      if (hitKey) {
        const until = m.mutes[hitKey].until || 0;
        if (Date.now() < until) {
          await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
          const noticeKey = `${jid}|${hitKey}`;
          if (Date.now() - (spamWarnedAt.get(`mute|${noticeKey}`) || 0) > 60_000) {
            spamWarnedAt.set(`mute|${noticeKey}`, Date.now());
            await sock.sendMessage(jid, {
              text: `🔇 ${senderWho(msg, sender).text} estás muteado, te quedan *${Math.max(1, Math.ceil((until - Date.now()) / 60000))} min*.`,
              mentions: [msg.key.participant || `${sender}@s.whatsapp.net`],
            }).catch(() => {});
          }
          return true;
        }
        delete m.mutes[hitKey];
        saveMod();
      }
    }

    // Anti-spam: 5 mensajes en 10 segundos = advertencia (no admins)
    const spamKey = `${jid}|${sender}`;
    const now = Date.now();
    const window = (spamWindows.get(spamKey) || []).filter((t) => now - t < 10_000);
    window.push(now);
    spamWindows.set(spamKey, window);
    if (spamWindows.size > 1000) spamWindows.clear();
    if (window.length >= 5 && now - (spamWarnedAt.get(spamKey) || 0) > 5 * 60_000) {
      spamWindows.set(spamKey, []);
      const meta = await cachedMetadata(sock, jid).catch(() => null);
      if (meta && !isAdminNum(meta, sender) && !botNums(sock).includes(sender)) {
        spamWarnedAt.set(spamKey, now);
        const info = await resolveParticipant(sock, jid, sender);
        const result = await addWarn(sock, jid, info, 'spam (muchos mensajes seguidos)');
        await warnAnnounce(sock, jid, info, 'spam: muchos mensajes seguidos 🚫', result);
      }
    }
  }

  // AFK: si el que escribe estaba ausente, se quita solo (menos el .afk mismo)
  if (cmdName !== 'afk' && afkMap.has(sender)) {
    const entry = afkMap.get(sender);
    afkMap.delete(sender);
    for (const [k, v] of afkMap) if (v === entry) afkMap.delete(k);
    await sock.sendMessage(jid, {
      text: `👋 ${entry.who || msg.pushName || 'Alguien'} volvió. Estuvo AFK ${agoText(entry.since).replace('hace ', '')}: *${entry.reason}*`,
      mentions: entry.mentionJid ? [entry.mentionJid] : [],
    }, { quoted: msg }).catch(() => {});
  }

  // AFK: avisar si mencionan a alguien ausente
  if (group && afkMap.size) {
    const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    for (const mj of mentioned) {
      const mNum = numOf(mj);
      if (mNum === sender) continue;
      let entry = afkMap.get(mNum);
      let afkNum = mNum;
      if (!entry) {
        const info = await resolveParticipant(sock, jid, mj).catch(() => null);
        const found = info?.aliases.find((a) => afkMap.has(a));
        if (found) { entry = afkMap.get(found); afkNum = found; }
      }
      if (entry && Date.now() - entry.lastNotice > 60_000) {
        entry.lastNotice = Date.now();
        await sock.sendMessage(jid, {
          text: `💤 ${entry.who || 'Esa persona'} está AFK desde ${agoText(entry.since)}: *${entry.reason}*`,
          mentions: [mj],
        }, { quoted: msg }).catch(() => {});
      }
    }
  }

  if (!text || isCommand) return false;

  // Adivina la cancion: revisar el intento
  const game = guessGames.get(jid);
  if (game && isCorrectGuess(game, text)) {
    clearTimeout(game.timer);
    guessGames.delete(jid);
    await sock.sendMessage(jid, {
      text: `🎉 ¡Correcto, ${senderWho(msg, sender).text}! La canción era:\n🎧 *${game.title}*`,
      mentions: [msg.key.participant || `${sender}@s.whatsapp.net`],
    }, { quoted: msg }).catch(() => {});
    return true;
  }

  // Reaccion automatica (grupos, con freno para no saturar)
  if (group && text) {
    // El ajuste vive en group-settings.json; se lee del store compartido
    const store = globalThis.__groupSettingsStore;
    const enabled = !store || groupSettings(store, jid).reaccion !== false;
    if (enabled && Date.now() - (lastReactionAt.get(jid) || 0) > 20_000) {
      const lower = norm(text);
      for (const [re, emoji, prob] of REACTIONS) {
        if (re.test(lower) || re.test(text)) {
          if (Math.random() < prob) {
            lastReactionAt.set(jid, Date.now());
            await sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }).catch(() => {});
          }
          break;
        }
      }
    }
  }
  return false;
}

// ---------- Tareas diarias 8 a. m. CDMX: saludo, cancion del dia, inactividad ----------
let dailyStarted = false;
export function startDailyJobs(settings) {
  if (dailyStarted) return;
  dailyStarted = true;
  globalThis.__groupSettingsStore = settings;
  const check = async () => {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date());
      const get = (t) => parts.find((p) => p.type === t)?.value;
      if (get('hour') !== '08') return;
      const today = `${get('year')}-${get('month')}-${get('day')}`;
      const state = readJson('daily-state.json', {});
      if (state.lastRun === today) return;
      const sock = globalThis.__mainSock;
      if (!sock?.user) return; // aun no conecta: se reintenta al minuto
      state.lastRun = today;
      writeJson('daily-state.json', state);
      await runDaily(sock, settings, today);
    } catch (err) {
      console.error('[diario]', err?.message || err);
    }
  };
  setInterval(check, 60_000);
  setTimeout(check, 15_000);
}

async function runDaily(sock, settings, today) {
  const catalog = loadCatalog();
  // Cancion del dia: la misma para todos los grupos, segun la fecha
  let song = null;
  if (catalog.length) {
    let hash = 0;
    for (const ch of today) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    song = catalog[hash % catalog.length];
  }
  let clima = '';
  const groupJids = new Set([
    ...Object.keys(settings || {}),
    ...Object.keys(mod || {}),
  ]);
  for (const jid of groupJids) {
    if (!isGroup(jid)) continue;
    const gs = groupSettings(settings, jid);
    try {
      if (gs.saludo) {
        if (!clima) clima = await weather('Ciudad de Mexico').catch(() => '');
        await sock.sendMessage(jid, {
          text: `🌅 *¡Buenos días, grupo!* ☀️\n\n${randomFrase()}${clima ? `\n\n${clima}` : ''}`,
        });
      }
      if (gs.canciondia && song) {
        await sock.sendMessage(jid, { text: '🎧 *Canción del día* 🌅\nAhí les va una exclusiva...' });
        await sendExclusiva(sock, jid, song, `🎧 ${song.title} (canción del día 🌅)`);
      }
    } catch (err) {
      console.error('[diario] saludo/cancion en', jid, err?.message || err);
    }
    await checkInactividad(sock, jid).catch((err) =>
      console.error('[diario] inactividad en', jid, err?.message || err));
  }
}

async function checkInactividad(sock, jid) {
  const m = modOf(jid);
  const dias = m.inactividadDias;
  if (!dias) return;
  const meta = await cachedMetadata(sock, jid).catch(() => null);
  if (!meta?.participants?.length) return;
  const activity = readActivity();
  const bots = botNums(sock);
  const limit = Date.now() - dias * 86400000;
  for (const p of meta.participants) {
    if (p.admin) continue;
    const aliases = [p.id, p.lid, p.phoneNumber].filter(Boolean).map(numOf);
    if (aliases.some((a) => bots.includes(a))) continue;
    const last = Math.max(0, ...aliases.map((a) => activityOf(activity, jid, a).last));
    if (!last || last > limit) continue; // sin registro no se advierte
    const key = numOf(p.phoneNumber || p.id);
    if (m.inactividadWarned[key] === last) continue; // ya advertido en este periodo
    m.inactividadWarned[key] = last;
    saveMod();
    const info = { key, aliases, mentionJid: p.id, display: key };
    const motivo = `inactividad (${dias} días sin hablar)`;
    const result = await addWarn(sock, jid, info, motivo);
    await warnAnnounce(sock, jid, info, `😴 ${motivo}. ¡Manifiéstate!`, result);
  }
}
