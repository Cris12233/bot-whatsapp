import { Ytdl, Quality } from '@distube/ytdl-core';
import scdlModule from 'soundcloud-downloader';
import { TubePull } from 'tubepull';
const scdl = scdlModule.default || scdlModule;
import ffmpegPath from 'ffmpeg-static';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const CACHE_DIR = process.env.CACHE_DIR || 'cache';
const MAX_SECONDS = Number(process.env.MAX_SONG_SECONDS || 600);
const CACHE_MAX_MB = Number(process.env.CACHE_MAX_MB || 800);

const yt = new Ytdl();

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
// Devuelve el stream ya con su primer pedazo confirmado, para que
// un error de descarga se detecte aqui y no a mitad de ffmpeg.
async function peekStream(stream) {
  const { PassThrough } = await import('node:stream');
  const out = new PassThrough();
  const first = await new Promise((resolve, reject) => {
    stream.once('data', resolve);
    stream.once('error', reject);
    stream.once('end', () => reject(new Error('La descarga vino vacia.')));
  });
  out.write(first);
  stream.pipe(out);
  return out;
}

// Respaldo: busca la cancion en SoundCloud y devuelve su audio.
// YouTube a veces bloquea las IP de los hostings de bots.
// Elige el resultado cuyo titulo mas se parece al buscado, para no
// mandar otra cancion parecida.
async function soundcloudStream(title) {
  const query = title.replace(/\(video oficial\)|\[.*?\]/gi, '').trim();
  const results = await scdl.search({ query, limit: 10 });
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const scored = (results.collection || [])
    .filter((t) => t.permalink_url && t.duration && t.duration / 1000 <= MAX_SECONDS)
    .map((t) => {
      const name = `${t.title} ${t.user?.username || ''}`.toLowerCase();
      const hits = words.filter((w) => name.includes(w)).length;
      return { t, score: words.length ? hits / words.length : 0 };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 0.5) throw new Error('Tampoco la encontre en SoundCloud.');
  console.log('[play] SoundCloud:', best.t.title);
  return scdl.download(best.t.permalink_url);
}

// Segundo respaldo: Audius, API publica sin llave.
async function audiusStream(title) {
  const query = title.replace(/\(video oficial\)|\[.*?\]/gi, '').trim();
  const res = await fetch(
    `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=nova-bot`,
  );
  if (!res.ok) throw new Error('Audius no respondio.');
  const { data } = await res.json();
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const scored = (data || [])
    .filter((t) => t.id && t.duration && t.duration <= MAX_SECONDS && t.is_streamable !== false)
    .map((t) => {
      const name = `${t.title} ${t.user?.name || ''}`.toLowerCase();
      const hits = words.filter((w) => name.includes(w)).length;
      return { t, score: words.length ? hits / words.length : 0 };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 0.5) throw new Error('Tampoco la encontre en Audius ni en SoundCloud.');
  console.log('[play] Audius:', best.t.title);
  const audio = await fetch(
    `https://discoveryprovider.audius.co/v1/tracks/${best.t.id}/stream?app_name=nova-bot`,
  );
  if (!audio.ok || !audio.body) throw new Error('Audius no dejo descargar.');
  const { Readable } = await import('node:stream');
  return Readable.fromWeb(audio.body);
}

// Tercer respaldo: Internet Archive (archive.org), API publica.
async function archiveStream(title) {
  const query = title.replace(/\(video oficial\)|\[.*?\]/gi, '').trim();
  const q = encodeURIComponent(`title:(${query}) AND mediatype:audio`);
  const res = await fetch(
    `https://archive.org/advancedsearch.php?q=${q}&fl[]=identifier&fl[]=title&rows=10&output=json`,
  );
  if (!res.ok) throw new Error('Archive no respondio.');
  const { response } = await res.json();
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const scored = (response?.docs || [])
    .filter((d) => d.identifier && d.title)
    .map((d) => {
      const name = String(d.title).toLowerCase();
      const hits = words.filter((w) => name.includes(w)).length;
      return { d, score: words.length ? hits / words.length : 0 };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 0.5) {
    throw new Error('No la encontre en YouTube, SoundCloud, Audius ni Archive.');
  }
  const metaRes = await fetch(`https://archive.org/metadata/${best.d.identifier}`);
  if (!metaRes.ok) throw new Error('Archive no dejo leer el archivo.');
  const meta = await metaRes.json();
  const file = (meta.files || []).find(
    (f) => /\.mp3$/i.test(f.name) && (!f.length || Number(f.length) <= MAX_SECONDS),
  );
  if (!file) throw new Error('Archive no tiene MP3 de esa cancion.');
  console.log('[play] Archive:', best.d.title);
  const audio = await fetch(
    `https://archive.org/download/${best.d.identifier}/${encodeURIComponent(file.name)}`,
  );
  if (!audio.ok || !audio.body) throw new Error('Archive no dejo descargar.');
  const { Readable } = await import('node:stream');
  return Readable.fromWeb(audio.body);
}

async function soundcloudOrRest(song) {
  try {
    return await soundcloudStream(song.title);
  } catch {
    try {
      return await audiusStream(song.title);
    } catch {
      return archiveStream(song.title);
    }
  }
}

// API publica que usan bots activos (Nayra-MD) como respaldo de
// YouTube: devuelve el MP3 del video exacto.
async function faaStream(videoId) {
  const query = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
  const res = await fetch(`https://api-faa.my.id/faa/ytplay?query=${query}`);
  if (!res.ok) throw new Error(`FAA respondio ${res.status}`);
  const data = await res.json();
  const url = data?.result?.mp3 || data?.result?.download_url || data?.result?.downloadUrl;
  if (data?.status !== true || !url) throw new Error('FAA no devolvio audio.');
  const audio = await fetch(url);
  if (!audio.ok || !audio.body) throw new Error('FAA no dejo descargar.');
  const { Readable } = await import('node:stream');
  return Readable.fromWeb(audio.body);
}

export async function searchSongs(query) {
  const results = await yt.search(query, { limit: 5 });
  return results
    .filter((v) => v.id && v.lengthSeconds && !v.isLive)
    .map((video) => ({
      id: video.id,
      title: video.title || query,
      duration: video.lengthSeconds,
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

  // Primer intento: tubepull (lo usan bots activos como Nayra-MD),
  // baja el MP3 directo de YouTube.
  try {
    const tp = await TubePull.create();
    const tmpDir = path.join(CACHE_DIR, `tp-${song.id}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    await tp.download(`https://www.youtube.com/watch?v=${song.id}`, {
      type: 'audio', audioFormat: 'mp3', outputDir: tmpDir,
    });
    const got = fs.readdirSync(tmpDir).find((f) => f.endsWith('.mp3'));
    if (!got) throw new Error('tubepull no dejo archivo.');
    fs.renameSync(path.join(tmpDir, got), outFile);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    pruneCache();
    return outFile;
  } catch (err) {
    console.error('[play] tubepull fallo:', err?.message || err);
  }

  let stream;
  try {
    const info = await yt.getInfo(`https://www.youtube.com/watch?v=${song.id}`);
    stream = yt.download(info, {
      quality: Quality.HighestAudio,
      filter: { hasAudio: true, hasVideo: false },
    });
    // Espera el primer pedazo para detectar bloqueos de YouTube
    // antes de pasarlo a ffmpeg.
    stream = await peekStream(stream);
  } catch (err) {
    console.error('[play] YouTube fallo, probando API FAA:', err?.message || err);
    try {
      stream = await faaStream(song.id);
    } catch (faaErr) {
      console.error('[play] FAA fallo, probando SoundCloud:', faaErr?.message || faaErr);
      stream = await soundcloudOrRest(song);
    }
  }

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

  await pipeline(stream, ffmpeg.stdin);
  await done;
  fs.renameSync(tmpFile, outFile);
  pruneCache();
  return outFile;
}

export { cleanName };
