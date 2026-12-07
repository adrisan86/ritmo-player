import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

export function lyricsCacheKey(track) {
  const signature = [track.title, track.artist, Math.round(track.duration || 0)]
    .map((value) => String(value).trim().toLocaleLowerCase('es'))
    .join('\0');
  return crypto.createHash('sha256').update(signature).digest('base64url').slice(0, 28);
}

export function createFileLyricsCache(lyricsCacheDirectory, { clock = Date.now, files = fs.promises } = {}) {
  const lyricsCache = new Map();
  const operations = new Map();
  const positiveLyricsCacheTtlMs = 180 * 24 * 60 * 60 * 1000;
  const negativeLyricsCacheTtlMs = 7 * 24 * 60 * 60 * 1000;
  function lyricsCachePath(key) {
    return path.join(lyricsCacheDirectory, `${key}.json`);
  }

  function lyricsCacheLifetime(payload) {
    if (payload?.source === 'custom') return Number.POSITIVE_INFINITY;
    return payload?.available ? positiveLyricsCacheTtlMs : negativeLyricsCacheTtlMs;
  }

  function isFreshLyricsCache(entry) {
    return entry?.payload && Number.isFinite(entry.savedAt) &&
      clock() - entry.savedAt < lyricsCacheLifetime(entry.payload);
  }

  async function readLyricsCache(track) {
    const key = lyricsCacheKey(track);
    const memoryEntry = lyricsCache.get(key);
    if (isFreshLyricsCache(memoryEntry)) return memoryEntry.payload;
    lyricsCache.delete(key);

    for (const candidate of [key, track.id]) {
      try {
        const entry = JSON.parse(await files.readFile(lyricsCachePath(candidate), 'utf8'));
        if (!isFreshLyricsCache(entry)) {
          await files.rm(lyricsCachePath(candidate), { force: true });
          continue;
        }
        lyricsCache.set(key, entry);
        if (candidate !== key) await writeLyricsCache(track, entry.payload);
        return entry.payload;
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Lyrics cache read failed for ${candidate}: ${error.message}`);
      }
    }
    return null;
  }

  async function writeLyricsCache(track, payload) {
    const key = lyricsCacheKey(track);
    const entry = { savedAt: clock(), payload };
    lyricsCache.set(key, entry);
    const destination = lyricsCachePath(key);
    const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
    try {
      await files.mkdir(lyricsCacheDirectory, { recursive: true });
      await files.writeFile(temporary, JSON.stringify(entry), 'utf8');
      await files.rename(temporary, destination);
    } catch (error) {
      console.warn(`Lyrics cache write failed for ${key}: ${error.message}`);
      await files.rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function deleteLyricsCache(track) {
    const key = lyricsCacheKey(track);
    lyricsCache.delete(key);
    await Promise.all([key, track.id].map((candidate) =>
      files.rm(lyricsCachePath(candidate), { force: true }),
    ));
  }


  function serialize(track, operation) {
    const key = lyricsCacheKey(track);
    const pending = (operations.get(key) || Promise.resolve()).then(operation);
    const settled = pending.catch(() => {});
    operations.set(key, settled);
    settled.then(() => {
      if (operations.get(key) === settled) operations.delete(key);
    });
    return pending;
  }

  return {
    read: track => serialize(track, () => readLyricsCache(track)),
    write: (track, payload) => serialize(track, () => writeLyricsCache(track, payload)),
    remove: track => serialize(track, () => deleteLyricsCache(track)),
  };
}
