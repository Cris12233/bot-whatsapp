// Utilidades con APIs publicas sin llave.
import ffmpegPath from 'ffmpeg-static';
import { spawn } from 'node:child_process';

const WEATHER_CODES = {
  0: 'Despejado ☀️', 1: 'Mayormente despejado 🌤️', 2: 'Parcialmente nublado ⛅',
  3: 'Nublado ☁️', 45: 'Niebla 🌫️', 48: 'Niebla 🌫️',
  51: 'Llovizna ligera 🌦️', 53: 'Llovizna 🌦️', 55: 'Llovizna fuerte 🌧️',
  61: 'Lluvia ligera 🌧️', 63: 'Lluvia 🌧️', 65: 'Lluvia fuerte 🌧️',
  71: 'Nieve ligera ❄️', 73: 'Nieve ❄️', 75: 'Nieve fuerte ❄️',
  80: 'Chubascos 🌦️', 81: 'Chubascos 🌧️', 82: 'Chubascos fuertes ⛈️',
  95: 'Tormenta ⛈️', 96: 'Tormenta con granizo ⛈️', 99: 'Tormenta con granizo ⛈️',
};

export async function weather(city) {
  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=es`,
  );
  const geo = await geoRes.json();
  const place = geo?.results?.[0];
  if (!place) throw new Error(`No encontre la ciudad "${city}".`);
  const res = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
      '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1',
  );
  const data = await res.json();
  const c = data.current;
  const d = data.daily;
  return [
    `🌤️ *Clima en ${place.name}${place.admin1 ? `, ${place.admin1}` : ''}*`,
    WEATHER_CODES[c.weather_code] || '',
    `🌡️ ${Math.round(c.temperature_2m)}°C (sensacion ${Math.round(c.apparent_temperature)}°C)`,
    `🔺 Max ${Math.round(d.temperature_2m_max[0])}°C · 🔻 Min ${Math.round(d.temperature_2m_min[0])}°C`,
    `💧 Humedad ${c.relative_humidity_2m}% · 🌧️ Prob. lluvia ${d.precipitation_probability_max?.[0] ?? 0}%`,
    `💨 Viento ${Math.round(c.wind_speed_10m)} km/h`,
  ].join('\n');
}

// Texto a voz en español (endpoint publico de Google Translate)
export async function tts(text) {
  const clean = text.slice(0, 200);
  const url =
    'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=es&q=' +
    encodeURIComponent(clean);
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  if (!res.ok) throw new Error('No pude generar la voz.');
  const mp3 = Buffer.from(await res.arrayBuffer());
  // Las notas de voz de WhatsApp van en OGG/Opus; el MP3 crudo marca
  // "audio no disponible".
  return mp3ToOpus(mp3);
}

function mp3ToOpus(mp3) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpegPath, [
      '-y', '-i', 'pipe:0', '-vn', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    ff.stdout.on('data', (d) => chunks.push(d));
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('No pude convertir la voz.'))));
    ff.stdin.end(mp3);
  });
}

export async function qrImage(text) {
  const res = await fetch(
    `https://api.qrserver.com/v1/create-qr-code/?size=512x512&data=${encodeURIComponent(text)}`,
  );
  if (!res.ok) throw new Error('No pude generar el QR.');
  return Buffer.from(await res.arrayBuffer());
}

// IA gratis sin llave (Pollinations)
// Cache de respuestas de IA en memoria (como el texto.json de LunaBot):
// pregunta repetida = respuesta al instante sin llamar la API.
const aiCache = new Map();

// Memoria de conversacion por usuario+chat (ultimos 20 mensajes, en RAM)
const chatMemory = new Map();
export function rememberChat(key, role, text) {
  if (!key) return;
  const list = chatMemory.get(key) || [];
  list.push(`${role}: ${String(text).slice(0, 300)}`);
  while (list.length > 20) list.shift();
  chatMemory.set(key, list);
  if (chatMemory.size > 500) chatMemory.delete(chatMemory.keys().next().value);
}

export async function askAI(question, memoryKey = '', maxLen = 500) {
  const key = question.trim().toLowerCase();
  if (!memoryKey && aiCache.has(key)) return aiCache.get(key);
  // Respuestas locales para lo basico (no dependen de APIs)
  if (/eres el bot|quien eres|como te llamas/.test(key)) {
    return 'Soy Nova Bot 🤖, el bot de WhatsApp de Cristian. Puedo poner música con .play, descargar videos, decir el clima y platicar. Escribe .menu para ver todo.';
  }
  const math = key.match(/(?:cuanto es|cuánto es)?\s*([\d\s+\-*/x×().,%]+)\??$/);
  if (math && /[+\-*/x×]/.test(math[1])) {
    try {
      const expr = math[1].replace(/[x×]/g, '*').replace(/,/g, '.');
      if (/^[\d\s+\-*/().%]+$/.test(expr)) {
        const val = Function(`"use strict"; return (${expr})`)();
        if (Number.isFinite(val)) return `🧮 ${math[1].trim()} = *${val.toLocaleString('es-MX')}*`;
      }
    } catch {}
  }
  const now = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' });
  const history = memoryKey ? (chatMemory.get(memoryKey) || []).join('\n') : '';
  const prompt =
    `Eres Nova Bot, un asistente de WhatsApp. Responde en espanol, breve y claro. Fecha y hora actual en Ciudad de Mexico: ${now}. Si preguntan la hora de otro estado o ciudad, calculala desde esa hora con su diferencia de zona horaria.` +
    (history ? ` Conversacion anterior con esta persona:\n${history}\n` : ' ') +
    `Pregunta: ` +
    question.slice(0, maxLen);
  let answer = '';
  // Fuente 1: Pollinations, con un reintento
  for (let i = 0; i < 2 && !answer; i++) {
    try {
      const res = await fetch(`https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai-fast`);
      if (res.ok) answer = (await res.text()).trim();
    } catch {}
    if (!answer) await new Promise((r) => setTimeout(r, 1500));
  }
  // Fuente 2: LLM7 (gratis sin llave)
  if (!answer) {
    try {
      const res = await fetch('https://api.llm7.io/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'default', messages: [{ role: 'user', content: prompt }] }),
      });
      const data = await res.json().catch(() => null);
      answer = data?.choices?.[0]?.message?.content?.trim() || '';
    } catch {}
  }
  if (!answer) throw new Error('La IA no respondio, intenta de nuevo en un momento.');
  answer = answer.slice(0, 3500);
  rememberChat(memoryKey, 'Usuario', question);
  rememberChat(memoryKey, 'Nova Bot', answer);
  if (aiCache.size > 50) aiCache.clear();
  aiCache.set(key, answer);
  return answer;
}

// Hora actual de una ciudad (zona horaria de Open-Meteo)
export async function cityTime(city) {
  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=es`,
  );
  const geo = await geoRes.json();
  const place = geo?.results?.[0];
  if (!place) throw new Error(`No encontre la ciudad "${city}".`);
  const now = new Date().toLocaleString('es-MX', {
    timeZone: place.timezone, weekday: 'long', day: 'numeric', month: 'long',
    hour: 'numeric', minute: '2-digit',
  });
  return `🕐 En ${place.name}${place.admin1 ? `, ${place.admin1}` : ''} es ${now}.`;
}

// .traducir: Google Translate publico sin llave
export async function translate(text, to = 'en') {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${to}&dt=t&q=${encodeURIComponent(text.slice(0, 500))}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });

  const data = await res.json().catch(() => null);
  const out = (data?.[0] || []).map((s) => s?.[0] || '').join('');
  if (out) return out;
  // Respaldo: MyMemory (gratis sin llave)
  const from = to === 'es' ? 'en' : 'es';
  const r2 = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 500))}&langpair=${from}|${to}`);
  const d2 = await r2.json().catch(() => null);
  const out2 = d2?.responseData?.translatedText;
  if (!out2) throw new Error('No pude traducir eso.');
  return out2;
}

// .noticias: titulares de Mexico (Google News RSS, sin llave)
export async function news() {
  const res = await fetch('https://news.google.com/rss?hl=es-419&gl=MX&ceid=MX:es-419', {
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error('No pude traer las noticias ahorita.');
  const xml = await res.text();
  const items = [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>/g)]
    .slice(0, 5)
    .map((m) => ({
      title: m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim(),
      link: m[2].replace(/<!\[CDATA\[|\]\]>/g, '').trim(),
    }));
  if (!items.length) throw new Error('No hay noticias ahorita.');
  return items;
}

// .sticker: foto -> webp 512x512 con ffmpeg
export function toSticker(buffer) {
  return new Promise((resolve, reject) => {
    const ff = spawn(ffmpegPath, [
      '-i', 'pipe:0',
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-c:v', 'libwebp', '-lossless', '0', '-q:v', '80',
      '-f', 'webp', 'pipe:1',
    ]);
    const chunks = [];
    ff.stdout.on('data', (d) => chunks.push(d));
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('No pude hacer el sticker.'))));
    ff.stdin.end(buffer);
  });
}

// .precio: dolar y bitcoin (APIs gratis sin llave)
export async function prices() {
  const [fx, btc] = await Promise.all([
    fetch('https://open.er-api.com/v6/latest/USD').then((r) => r.json()).catch(() => null),
    fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=mxn,usd').then((r) => r.json()).catch(() => null),
  ]);
  const mxn = fx?.rates?.MXN;
  const lines = ['╭━━━〔 💵 *PRECIOS* 〕━━━╮', ''];
  if (mxn) lines.push(`💵 *Dólar:* $${mxn.toFixed(2)} MXN`);
  if (btc?.bitcoin) {
    lines.push(`₿ *Bitcoin:* $${Number(btc.bitcoin.mxn).toLocaleString('es-MX')} MXN`);
    lines.push(`   ($${Number(btc.bitcoin.usd).toLocaleString('en-US')} USD)`);
  }
  if (lines.length === 2) throw new Error('No pude traer los precios ahorita.');
  return lines.join('\n');
}



// Foto JPEG -> PDF de una pagina (sin librerias)
export function jpegToPdf(jpeg) {
  let w = 800, h = 1000, i = 2;
  while (i < jpeg.length - 9) {
    if (jpeg[i] !== 0xff) break;
    const marker = jpeg[i + 1];
    const len = jpeg.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      h = jpeg.readUInt16BE(i + 5);
      w = jpeg.readUInt16BE(i + 7);
      break;
    }
    i += 2 + len;
  }
  const scale = Math.min(595 / w, 842 / h);
  const pw = Math.round(w * scale), ph = Math.round(h * scale);
  const objects = [];
  const add = (s) => objects.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'));
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  add(Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, 'latin1'),
    jpeg,
    Buffer.from('\nendstream', 'latin1'),
  ]));
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  let pdf = Buffer.from('%PDF-1.4\n', 'latin1');
  const offsets = [];
  objects.forEach((obj, idx) => {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${idx + 1} 0 obj\n`, 'latin1'), obj, Buffer.from('\nendobj\n', 'latin1')]);
  });
  const xref = pdf.length;
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) tail += `${String(off).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.concat([pdf, Buffer.from(tail, 'latin1')]);
}
