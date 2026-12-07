import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseFile } from 'music-metadata';

const run = promisify(execFile);
const fingerprint = track => String(track.size) + ':' + String(track.mtimeMs);
const tokenOk = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
export function trimBounds(duration, start, end) {
  if (![duration, start, end].every(Number.isFinite) || duration < 1 || duration > 7200 ||
      start < 0 || end > duration || end - start < 1) throw new Error('Selecciona al menos un segundo dentro de la pista.');
  return { start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100 };
}
export function trimArgs(track, bounds, output) {
  const { start, end } = bounds;
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1',
    '-ss', String(start), '-i', track.filePath];
  if (end < track.duration) args.push('-t', String(end - start));
  return [...args, '-map', '0:a:0', '-map_metadata', '0', '-vn', '-c:a', 'libmp3lame',
    '-q:a', '2', '-threads', '1', '-f', 'mp3', '-y', output];
}
export function edgeSilence(log, duration) {
  const events = [...String(log).matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g)]
    .map(m => ({ type: m[1], time: Number(m[2]) }));
  let start = 0, end = duration, open = null;
  for (const e of events) {
    if (e.type === 'start') open = e.time;
    else if (open !== null) {
      if (open <= 0.1 && e.time >= 0.5) start = Math.max(0, e.time - 0.12);
      if (e.time >= duration - 0.75 && duration - open >= 0.5) end = Math.min(duration, open + 0.12);
      open = null;
    }
  }
  if (open !== null && duration - open >= 0.5) end = Math.min(duration, open + 0.12);
  return end - start >= 1 ? { start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10 } : { start: 0, end: duration };
}
export class AudioTrimStore {
  constructor(directory, { encoder = 'ffmpeg', execute = run } = {}) {
    this.dir = path.join(directory, 'audio-trims');
    this.file = path.join(this.dir, 'index.json');
    this.encoder = encoder; this.execute = execute;
    this.entries = Object.create(null); this.revision = 'none'; this.busy = false;
  }
  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
      for (const [id, entry] of Object.entries(data.entries || {})) {
        if (!tokenOk(entry?.token) || !Number.isFinite(entry.start) || !Number.isFinite(entry.end) ||
            !Number.isFinite(entry.duration) || !Number.isFinite(entry.size)) continue;
        const stat = await fs.stat(this.mediaPath(entry.token)).catch(() => null);
        if (stat?.isFile() && stat.size === entry.size) this.entries[id] = entry;
      }
      this.revision = typeof data.revision === 'string' ? data.revision : 'none';
    } catch (error) { if (error.code !== 'ENOENT') console.warn('Audio trim index unavailable:', error.message); }
  }
  mediaPath(token) { return path.join(this.dir, token + '.mp3'); }
  get(track) {
    const entry = this.entries[track?.id];
    return entry && entry.fingerprint === fingerprint(track) ? entry : null;
  }
  info(track) {
    const e = this.get(track);
    return { originalDuration: track.duration, start: e?.start ?? 0, end: e?.end ?? track.duration,
      duration: e?.duration ?? track.duration, edited: Boolean(e), token: e?.token ?? null };
  }
  project(visible, original) {
    const entry = this.get(original);
    if (!entry) return visible;
    return { ...visible, originalDuration: original.duration, duration: entry.duration,
      trimStart: entry.start, trimEnd: entry.end, trimToken: entry.token,
      streamUrl: visible.streamUrl + '?trim=' + entry.token, downloadUrl: visible.downloadUrl + '?trim=' + entry.token };
  }
  media(track, token) {
    if (token === undefined) return track;
    const e = this.get(track);
    if (!e || e.token !== token) return null;
    return { ...track, filePath: this.mediaPath(e.token), size: e.size, duration: e.duration, extension: '.mp3' };
  }
  async write(entries) {
    await fs.mkdir(this.dir, { recursive: true });
    const revision = crypto.randomUUID();
    const temp = this.file + '.tmp';
    await fs.writeFile(temp, JSON.stringify({ revision, entries }), { mode: 0o600 });
    await fs.rename(temp, this.file);
    this.entries = entries; this.revision = revision;
  }
  async exclusive(task) {
    if (this.busy) { const e = new Error('Hay otra edición de audio en curso.'); e.status = 409; throw e; }
    this.busy = true;
    try { return await task(); } finally { this.busy = false; }
  }
  async save(track, start, end) {
    const bounds = trimBounds(track.duration, start, end);
    return this.exclusive(async () => {
      const entries = Object.assign(Object.create(null), this.entries);
      const old = entries[track.id];
      if (bounds.start === 0 && bounds.end === track.duration) {
        delete entries[track.id]; await this.write(entries);
        if (old) await fs.rm(this.mediaPath(old.token), { force: true }).catch(() => {});
        return this.info(track);
      }
      await fs.mkdir(this.dir, { recursive: true });
      const token = crypto.randomBytes(16).toString('hex'), output = this.mediaPath(token);
      try {
        await this.execute(this.encoder, trimArgs(track, bounds, output), { timeout: 120000, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' });
        const stat = await fs.stat(output);
        if (stat.size < 100 || stat.size > 200 * 1024 * 1024) throw new Error('Invalid trimmed file');
        const result = await parseFile(output, { duration: true, skipCovers: true });
        const duration = Math.round(result.format.duration * 100) / 100;
        if (!Number.isFinite(duration) || Math.abs(duration - (bounds.end - bounds.start)) > 2) throw new Error('Invalid trimmed duration');
        entries[track.id] = { ...bounds, token, duration, size: stat.size, fingerprint: fingerprint(track) };
        await this.write(entries);
      } catch (error) {
        await fs.rm(output, { force: true }).catch(() => {});
        console.warn('Audio trim failed:', error.message);
        const failure = new Error('No se pudo generar el audio recortado. El original sigue intacto.'); failure.status = 503; throw failure;
      }
      if (old) await fs.rm(this.mediaPath(old.token), { force: true }).catch(() => {});
      return this.info(track);
    });
  }
  async detect(track) {
    trimBounds(track.duration, 0, track.duration);
    return this.exclusive(async () => {
      try {
        const { stderr } = await this.execute(this.encoder, ['-nostdin', '-hide_banner', '-loglevel', 'info',
          '-threads', '1', '-i', track.filePath, '-vn', '-af', 'silencedetect=noise=-45dB:d=0.5',
          '-f', 'null', '-'], { timeout: 90000, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL' });
        return edgeSilence(stderr, track.duration);
      } catch { const error = new Error('No se pudo analizar el silencio.'); error.status = 503; throw error; }
    });
  }
}
export function registerAudioTrim(app, { library, audioTrim, requireManagementAction }) {
  const handler = task => async (request, response) => {
    const track = library.get(request.params.id);
    if (!track) return response.sendStatus(404);
    try { response.set('Cache-Control', 'no-store').json(await task(track, request)); }
    catch (error) { response.status(error.status || 400).json({ error: error.message }); }
  };
  app.get('/api/tracks/:id/trim', handler(track => audioTrim.info(track)));
  app.post('/api/tracks/:id/trim', requireManagementAction, handler((track, req) => audioTrim.save(track, req.body?.start, req.body?.end)));
  app.post('/api/tracks/:id/trim/detect', requireManagementAction, handler(track => audioTrim.detect(track)));
}
