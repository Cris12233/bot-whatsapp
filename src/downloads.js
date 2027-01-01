import { TubePull } from 'tubepull';
import fs from 'node:fs';
import path from 'node:path';

const CACHE_DIR = process.env.CACHE_DIR || 'cache';
const MAX_MB = 60;

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  if (!res.ok) throw new Error(`La descarga respondio ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_MB * 1024 * 1024) throw new Error('El archivo pesa mas de 60 MB.');
  return buf;
}

// .video: baja el video de YouTube en MP4 (360p/480p para que pese poco)
export async function downloadVideo(song) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const outFile = path.join(CACHE_DIR, `${song.id}.mp4`);
  if (fs.existsSync(outFile)) return outFile;
  const tp = await TubePull.create();
  const tmpDir = path.join(CACHE_DIR, `tpv-${song.id}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    await tp.download(`https://www.youtube.com/watch?v=${song.id}`, {
      quality: '480p',
      outputDir: tmpDir,
    });
    const got = fs.readdirSync(tmpDir).find((f) => f.endsWith('.mp4') || f.endsWith('.mkv'));
    if (!got) throw new Error('No se pudo bajar el video.');
    fs.renameSync(path.join(tmpDir, got), outFile);
    return outFile;
  } catch (err) {
    console.error('[video] tubepull fallo, probando API FAA:', err?.message || err);
    const query = encodeURIComponent(`https://www.youtube.com/watch?v=${song.id}`);
    const res = await fetch(`https://api-faa.my.id/faa/ytmp4?url=${query}`);
    if (!res.ok) throw new Error('La API de video no respondio.');
    const data = await res.json();
    const link = data?.result?.download_url;
    if (data?.status !== true || typeof link !== 'string') {
      throw new Error('No pude descargar el video.');
    }
    fs.writeFileSync(outFile, await fetchBuffer(link));
    return outFile;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// .tiktok: video sin marca de agua via la API publica de tikwm
export async function downloadTikTok(url) {
  const res = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error('TikTok no respondio.');
  const data = await res.json();
  const video = data?.data?.play || data?.data?.wmplay;
  if (!video) throw new Error('No encontre el video de TikTok.');
  return {
    buffer: await fetchBuffer(video.startsWith('http') ? video : `https://www.tikwm.com${video}`),
    title: data.data.title || 'TikTok',
    type: 'video',
  };
}

// .twitter / .x: video o foto via fxtwitter
export async function downloadTwitter(url) {
  const id = url.match(/status\/(\d+)/)?.[1];
  if (!id) throw new Error('Ese enlace no parece de Twitter/X.');
  const res = await fetch(`https://api.fxtwitter.com/status/${id}`);
  if (!res.ok) throw new Error('Twitter no respondio.');
  const data = await res.json();
  const media = data?.tweet?.media;
  const video = media?.videos?.[0]?.url;
  const photo = media?.photos?.[0]?.url;
  if (video) return { buffer: await fetchBuffer(video), title: data.tweet.text || 'Twitter', type: 'video' };
  if (photo) return { buffer: await fetchBuffer(photo), title: data.tweet.text || 'Twitter', type: 'image' };
  throw new Error('Ese tuit no tiene video ni foto.');
}

// .ig: via instapdown (sin llave), respaldo FAA
async function downloadInstagram(url) {
  const clean = url.split('?')[0];
  const variant = /\/reel\//.test(clean) ? 'reels' : 'video';
  const res = await fetch('https://instapdown.com/api/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: clean, variant }),
  });
  if (!res.ok) throw new Error('Instagram no respondio.');
  const data = await res.json();
  const item = data?.items?.[0];
  const link = item?.url;
  if (!data?.ok || typeof link !== 'string') throw new Error('No pude descargar ese enlace de Instagram.');
  const isVideo = /\.mp4/i.test(link);
  return { buffer: await fetchBuffer(link), title: 'Instagram', type: isVideo ? 'video' : 'image' };
}

// .ig / .fb
export async function downloadSocial(url, kind) {
  if (kind === 'ig') {
    try { return await downloadInstagram(url); }
    catch (err) { console.error('[ig] instapdown fallo, probando FAA:', err?.message || err); }
  }
  const endpoint = kind === 'ig' ? 'igdl' : 'fbdl';
  const res = await fetch(`https://api-faa.my.id/faa/${endpoint}?url=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error('La API no respondio.');
  const data = await res.json();
  const result = data?.result;
  const link =
    (Array.isArray(result) ? result[0]?.url || result[0] : null) ||
    result?.url || result?.download_url || result?.video || result?.media;
  if (data?.status !== true || typeof link !== 'string') {
    throw new Error('No pude descargar ese enlace.');
  }
  const isVideo = /\.mp4(\?|$)/i.test(link) || kind === 'fb';
  return {
    buffer: await fetchBuffer(link),
    title: result?.title || (kind === 'ig' ? 'Instagram' : 'Facebook'),
    type: isVideo ? 'video' : 'image',
  };
}
