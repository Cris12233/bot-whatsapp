import { Innertube } from 'youtubei.js';
import ffmpegPath from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const CACHE_DIR = process.env.CACHE_DIR || 'cache';
const MAX_SECONDS = Number(process.env.MAX_SONG_SECONDS || 600);
const CACHE_MAX_MB = Number(process.env.CACHE_MAX_MB || 800);

let ytWeb = null;
let ytAndroid = null;
// La busqueda va con el cliente web (el de Android da 404 al buscar)
// y la descarga con el cliente Android (el web marca los videos
// como "unplayable").
async function getSearchYT() {
  if (!ytWeb) ytWeb = await Innertube.create();
  return ytWeb;
}
async function getDownloadYT() {
  if (!ytAndroid) ytAndroid = await Innertube.create({ client_type: 'ANDROID' });
  return ytAndroid;
}

function cleanName(name) {
  return name.replace(/[\\/:*?"<>|]/g, '').slice(0, 80).trim() || 'cancion';
}

function cacheSizeMB() {
  if (!fs.existsSync(CACHE_DIR)) return 0;
  return fs.readdirSync(CACHE_DIR).reduce((sum, f) => {
    try { return sum + fs.statSync(path.join(CACHE_DIR, f)).size; } catch { return sum; }
  }, 0) / (1024 * 1024);
}

function pruneCache() {
  if (!fs.existsSync(CACHE_DIR)) return;
  const files = fs.readdirSync(CACHE_DIR)
    .map((f) => ({ f, t: fs.statSync(path.join(CACHE_DIR, f)).mtimeMs }))
    .sort((a, b) => a.t - b.t);
  while (cacheSizeMB() > CACHE_MAX_MB && files.length) {
    const { f } = files.shift();
    try { fs.unlinkSync(path.join(CACHE_DIR, f)); } catch {}
  }
}

// Busca la cancion y devuelve hasta 5 candidatos
// [{ id, title, duration, thumbnail }] para probar el siguiente si
// uno no se puede descargar.
export async function searchSongs(query) {
  const client = await getSearchYT();
  const results = await client.search(query, { type: 'video' });
  return (results.videos || [])
    .filter((v) => v.id && v.duration?.seconds)
    .slice(0, 5)
    .map((video) => ({
      id: video.id,
      title: video.title?.text || query,
      duration: video.duration.seconds,
      thumbnail: video.thumbnails?.[0]?.url || null,
    }));
}

export async function searchSong(query) {
  return (await searchSongs(query))[0] || null;
}

// Descarga el audio, lo convierte a MP3 y devuelve la ruta del archivo.
// Usa cache por id de video para no descargar dos veces lo mismo.
export async function downloadMp3(song) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const outFile = path.join(CACHE_DIR, `${song.id}.mp3`);
  if (fs.existsSync(outFile)) return outFile;

  if (song.duration > MAX_SECONDS) {
    throw new Error(`La cancion dura ${Math.round(song.duration / 60)} min y el limite es ${Math.round(MAX_SECONDS / 60)} min.`);
  }

  const client = await getDownloadYT();
  const stream = await client.download(song.id, {
    type: 'audio',
    quality: 'best',
    format: 'mp4',
  });

  const tmpFile = path.join(CACHE_DIR, `${song.id}.tmp.mp3`);
  const ffmpeg = spawn(ffmpegPath, [
    '-y', '-i', 'pipe:0',
    '-vn', '-codec:a', 'libmp3lame', '-b:a', '128k',
    '-metadata', `title=${song.title}`,
    tmpFile,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });

  let stderr = '';
  ffmpeg.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve, reject) => {
    ffmpeg.on('error', reject);
    ffmpeg.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg salio con codigo ${code}: ${stderr.slice(-300)}`))));
  });

  await pipeline(Readable.fromWeb(stream), ffmpeg.stdin);
  await done;
  fs.renameSync(tmpFile, outFile);
  pruneCache();
  return outFile;
}

export { cleanName };
