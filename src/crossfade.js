import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const run = promisify(execFile);
export const MAX_CROSSFADE_TRACK_SECONDS = 600;

export function validCrossfadePair(current, next, seconds) {
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= 12 &&
    current && next && current.id !== next.id &&
    typeof current.filePath === 'string' && typeof next.filePath === 'string' &&
    Number.isFinite(current.duration) && Number.isFinite(next.duration) &&
    current.duration >= 2 * seconds + 2 && current.duration <= MAX_CROSSFADE_TRACK_SECONDS &&
    next.duration >= seconds + 2;
}

export function crossfadeArgs(current, next, seconds, output) {
  if (!validCrossfadePair(current, next, seconds)) throw new Error('Invalid crossfade pair');
  // The second input contributes only its first N seconds. The output keeps
  // the outgoing track's duration, including an equal-time overlap at its end.
  const format = 'aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const filter = '[0:a]' + format + '[a];[1:a]' + format + ',atrim=duration=' + seconds +
    ',asetpts=PTS-STARTPTS[b];[a][b]acrossfade=d=' + seconds + ':c1=tri:c2=tri[out]';
  return ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', current.filePath,
    '-threads', '1', '-i', next.filePath, '-filter_complex_threads', '1',
    '-filter_complex', filter, '-map', '[out]', '-map_metadata', '-1',
    '-c:a', 'libmp3lame', '-b:a', '192k', '-threads', '1',
    '-t', String(MAX_CROSSFADE_TRACK_SECONDS + 1), '-f', 'mp3', '-y', output];
}

export class CrossfadeUnavailable extends Error {}

export function createCrossfadeCache({ encoder = 'ffmpeg', maxEntries = 6, maxBytes = 96 * 1024 * 1024, timeout = 25000 } = {}) {
  const entries = new Map();
  let folder = null, running = null, bytes = 0;
  async function render(key, current, next, seconds) {
    folder ||= await fs.mkdtemp(path.join(os.tmpdir(), 'pi-music-crossfade-'));
    const output = path.join(folder, key + '.mp3');
    try {
      await run(encoder, crossfadeArgs(current, next, seconds, output), { timeout, maxBuffer: 64 * 1024, killSignal: 'SIGKILL' });
      const stat = await fs.stat(output);
      if (!stat.size || stat.size > maxBytes) throw new Error('Invalid mix size');
      // Preserve recent mixes for Range requests and limit disk usage.
      while (entries.size >= maxEntries || bytes + stat.size > maxBytes) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        const entry = entries.get(oldest);
        entries.delete(oldest);
        bytes -= entry.size;
        await fs.rm(entry.file, { force: true });
      }
      entries.set(key, { file: output, size: stat.size });
      bytes += stat.size;
      return output;
    } catch {
      await fs.rm(output, { force: true }).catch(() => {});
      throw new CrossfadeUnavailable('Crossfade rendering unavailable');
    }
  }
  async function get(current, next, seconds) {
    if (!validCrossfadePair(current, next, seconds)) throw new CrossfadeUnavailable('Invalid crossfade pair');
    const key = crypto.createHash('sha256').update(JSON.stringify([
      current.id, current.size, current.mtimeMs, next.id, next.size, next.mtimeMs, seconds
    ])).digest('hex');
    const cached = entries.get(key);
    if (cached) {
      entries.delete(key); entries.set(key, cached);
      return cached.file;
    }
    if (running) {
      if (running.key === key) return running.promise;
      throw new CrossfadeUnavailable('Crossfade encoder busy');
    }
    // One encoder per server, no unbounded job queue.
    const promise = render(key, current, next, seconds).finally(() => { running = null; });
    running = { key, promise };
    return promise;
  }
  return { get, async close() {
    if (running) await running.promise.catch(() => {});
    if (folder) await fs.rm(folder, { recursive: true, force: true });
    entries.clear(); bytes = 0; folder = null;
  } };
}
