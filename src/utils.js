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

export async function askAI(question) {
  const key = question.trim().toLowerCase();
  if (aiCache.has(key)) return aiCache.get(key);
  const now = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' });
  const prompt =
    `Eres Nova Bot, un asistente de WhatsApp. Responde en espanol, breve y claro. Fecha y hora actual en Ciudad de Mexico: ${now}. Si preguntan la hora de otro estado o ciudad, calculala desde esa hora con su diferencia de zona horaria. Pregunta: ` +
    question.slice(0, 500);
  const res = await fetch(`https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai-fast`);
  if (!res.ok) throw new Error('La IA no respondio, intenta de nuevo.');
  const text = (await res.text()).trim();
  if (!text) throw new Error('La IA no respondio, intenta de nuevo.');
  const answer = text.slice(0, 3500);
  if (aiCache.size > 200) aiCache.clear();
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
