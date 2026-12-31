// Utilidades con APIs publicas sin llave.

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
  return Buffer.from(await res.arrayBuffer());
}

export async function qrImage(text) {
  const res = await fetch(
    `https://api.qrserver.com/v1/create-qr-code/?size=512x512&data=${encodeURIComponent(text)}`,
  );
  if (!res.ok) throw new Error('No pude generar el QR.');
  return Buffer.from(await res.arrayBuffer());
}
