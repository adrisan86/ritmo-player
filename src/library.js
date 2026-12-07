import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile, selectCover } from 'music-metadata';

const MEDIA_EXTENSIONS = new Set(['.mp3', '.m4a', '.flac', '.ogg', '.opus', '.wav']);

function trackId(relativePath) {
  return crypto.createHash('sha256').update(relativePath).digest('base64url').slice(0, 22);
}

function titleFromFile(filePath) {
  return path.basename(filePath, path.extname(filePath));
}

function publicTrack(track) {
  const { filePath: _filePath, mtimeMs: _mtimeMs, ...visible } = track;
  return {...visible,audioRevision:`${track.size?.toString(36)||'0'}-${_mtimeMs?.toString(36)||'0'}`};
}

function orderKey(playlist, artist, title) {
  const normalize = (value) => String(value || '')
    .toLocaleLowerCase('es')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return [normalize(playlist), normalize(artist), normalize(title)].join('\0');
}

async function listMediaFiles(root) {
  const files = [];

  async function walk(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory() && !entry.name.startsWith('.import-')) {
          await walk(fullPath);
        } else if (entry.isFile() && MEDIA_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          files.push(fullPath);
        }
      }),
    );
  }

  await walk(root);
  return files;
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

export class MusicLibrary {
  constructor(root, { readMetadata = parseFile } = {}) {
    this.root = path.resolve(root);
    this.tracks = [];
    this.byId = new Map();
    this.updatedAt = null;
    this.refreshPromise = null;
    this.coverCache = new Map();
    this.coverCacheBytes = 0;
    this.coverPromises = new Map();
    this.readMetadata = readMetadata;
    this.revision = null;
  }

  async refresh() {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.#refresh();
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  async #refresh() {
    const files = await listMediaFiles(this.root);
    const previous = this.byId;
    const parsed = await mapWithConcurrency(files, 6, async (filePath) => {
      const relativePath = path.relative(this.root, filePath);
      const id = trackId(relativePath);
      const stats = await fs.stat(filePath);
      const cached = previous.get(id);
      if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) {
        return cached;
      }

      try {
        const metadata = await this.readMetadata(filePath, { duration: true, skipCovers: true });
        const pathParts = relativePath.split(path.sep);
        const playlist = (pathParts.length > 1 ? pathParts[0] : '').trim() || 'Canciones';
        return {
          id,
          title: metadata.common.title?.trim() || titleFromFile(filePath),
          artist: metadata.common.artist?.trim() || 'Artista desconocido',
          artists: (Array.isArray(metadata.common.artists) ? metadata.common.artists : []).filter(name => typeof name === 'string' && name.trim()).map(name => name.trim()),
          albumArtist: metadata.common.albumartist?.trim() || null,
          album: metadata.common.album?.trim() || playlist,
          year: metadata.common.year || null,
          trackNumber: metadata.common.track?.no || null,
          discNumber: metadata.common.disk?.no || null,
          duration: Math.round(metadata.format.duration || 0),
          bitrate: Number.isFinite(metadata.format.bitrate) && metadata.format.bitrate>0 ? Math.round(metadata.format.bitrate / 1000 * 100) / 100 : null,
          lossless: metadata.format.lossless === true,
          codec: metadata.format.codec || null,
          playlist,
          relativePath,
          extension: path.extname(filePath).toLowerCase(),
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          filePath,
          coverUrl: `/api/tracks/${id}/cover?v=${stats.size.toString(36)}-${stats.mtimeMs.toString(36)}`,
          streamUrl: `/api/tracks/${id}/stream`,
          downloadUrl: `/api/tracks/${id}/download`,
        };
      } catch (error) {
        console.warn(`Metadata failed for ${relativePath}: ${error.message}`);
        const pathParts = relativePath.split(path.sep);
        const playlist = (pathParts.length > 1 ? pathParts[0] : '').trim() || 'Canciones';
        return {
          id,
          title: titleFromFile(filePath),
          artist: 'Artista desconocido',
          artists: [],
          albumArtist: null,
          album: playlist,
          year: null,
          trackNumber: null,
          discNumber: null,
          duration: 0,
          bitrate: null,
          lossless: false,
          codec: null,
          playlist,
          relativePath,
          extension: path.extname(filePath).toLowerCase(),
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          filePath,
          coverUrl: `/api/tracks/${id}/cover?v=${stats.size.toString(36)}-${stats.mtimeMs.toString(36)}`,
          streamUrl: `/api/tracks/${id}/stream`,
          downloadUrl: `/api/tracks/${id}/download`,
        };
      }
    });

    parsed.sort((a, b) =>
      a.artist.localeCompare(b.artist, 'es', { sensitivity: 'base' }) ||
      a.album.localeCompare(b.album, 'es', { sensitivity: 'base' }) ||
      (a.trackNumber || 0) - (b.trackNumber || 0) ||
      a.title.localeCompare(b.title, 'es', { sensitivity: 'base' }) || a.id.localeCompare(b.id),
    );

    // Unchanged scans must not invalidate every client or rebuild the library JSON.
    const revision = crypto.createHash('sha256').update(JSON.stringify(parsed.map(track => [track.id, track.size, track.mtimeMs]))).digest('hex');
    if (revision !== this.revision) {
      this.tracks = parsed;
      this.byId = new Map(parsed.map((track) => [track.id, track]));
      this.revision = revision;
      // Retire obsolete image buffers immediately after edits/deletions.
      const validKeys = new Set(parsed.map(track => `${track.id}:${track.size}:${track.mtimeMs}`));
      for (const [key, cover] of this.coverCache) {
        if (!validKeys.has(key)) { this.coverCache.delete(key); this.coverCacheBytes -= cover?.data.length || 0; }
      }
    }
    this.updatedAt = new Date().toISOString();
    return this.summary();
  }

  get(id) {
    return this.byId.get(id);
  }

  list(spotifyOrder = []) {
    const positions = new Map();
    for (const playlist of spotifyOrder) {
      for (const track of playlist.tracks || []) {
        if (!Number.isInteger(track.spotifyPosition)) continue;
        const key = orderKey(playlist.name, track.artist, track.name);
        if (!positions.has(key)) positions.set(key, []);
        positions.get(key).push(track.spotifyPosition);
      }
    }
    for (const values of positions.values()) values.sort((left, right) => left - right);

    return this.tracks.map((track) => {
      const values = positions.get(orderKey(track.playlist, track.artist, track.title));
      return {
        ...publicTrack(track),
        spotifyPosition: values?.length ? values.shift() : null,
      };
    });
  }

  summary() {
    const playlists = [...new Set(this.tracks.map((track) => track.playlist))].sort((a, b) =>
      a.localeCompare(b, 'es', { sensitivity: 'base' }),
    );
    return {
      total: this.tracks.length,
      playlists,
      updatedAt: this.updatedAt,
      scanning: Boolean(this.refreshPromise),
    };
  }

  async cover(id) {
    const track = this.get(id);
    if (!track) return null;
    const key = `${id}:${track.size}:${track.mtimeMs}`;
    if (this.coverCache.has(key)) {
      const cached = this.coverCache.get(key);
      this.coverCache.delete(key); this.coverCache.set(key, cached);
      return cached;
    }
    if (this.coverPromises.has(key)) return this.coverPromises.get(key);
    const promise = this.#readCover(track, key).finally(() => this.coverPromises.delete(key));
    this.coverPromises.set(key, promise);
    return promise;
  }

  async #readCover(track, key) {
    let cover = null;
    try {
      const metadata = await this.readMetadata(track.filePath, { duration: false, skipCovers: false });
      const picture = metadata.common.picture?.length ? selectCover(metadata.common.picture) : null;
      if (picture) cover = { data: picture.data, format: picture.format || 'image/jpeg' };
    } catch (error) {
      console.warn(`Cover metadata failed for ${track.relativePath}: ${error.message}`);
      // A failed read does not establish that this file has no embedded image.
      // Release the in-flight entry and let a later request retry instead.
      throw error;
    }
    // Cache embedded images and missing-cover results, bounded by bytes and entries.
    const size = cover?.data.length || 0;
    if (size <= 8 * 1024 * 1024 && this.get(track.id) === track) {
      while (this.coverCache.size && (this.coverCacheBytes + size > 32 * 1024 * 1024 || this.coverCache.size >= 256)) {
        const oldest = this.coverCache.keys().next().value;
        this.coverCacheBytes -= this.coverCache.get(oldest)?.data.length || 0;
        this.coverCache.delete(oldest);
      }
      this.coverCache.set(key, cover); this.coverCacheBytes += size;
    }
    return cover;
  }

  async lyrics(id) {
    const track = this.get(id);
    if (!track) return null;

    const basePath = track.filePath.slice(0, -path.extname(track.filePath).length);
    const sidecars = [
      { filePath: `${basePath}.lrc`, type: 'synced' },
      { filePath: `${basePath}.txt`, type: 'plain' },
      { filePath: `${track.filePath}.lrc`, type: 'synced' },
    ];

    for (const sidecar of sidecars) {
      try {
        const text = await fs.readFile(sidecar.filePath, 'utf8');
        if (text.trim()) {
          return {
            syncedLyrics: sidecar.type === 'synced' ? text : null,
            plainLyrics: sidecar.type === 'plain' ? text : null,
            source: 'local',
          };
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }

    try {
      const metadata = await parseFile(track.filePath, { duration: false, skipCovers: true });
      const tags = metadata.common.lyrics || [];
      const synchronized = tags.find((tag) => Array.isArray(tag.syncText) && tag.syncText.length > 0);
      if (synchronized) {
        const syncedLyrics = synchronized.syncText
          .map(({ timestamp, text }) => {
            const seconds = Number(timestamp) / 1000;
            const minutes = Math.floor(seconds / 60);
            const remainder = (seconds % 60).toFixed(3).padStart(6, '0');
            return `[${String(minutes).padStart(2, '0')}:${remainder}]${text || ''}`;
          })
          .join('\n');
        return { syncedLyrics, plainLyrics: synchronized.text || null, source: 'embedded' };
      }
      const plain = tags.find((tag) => typeof tag.text === 'string' && tag.text.trim());
      if (plain) return { syncedLyrics: null, plainLyrics: plain.text, source: 'embedded' };
    } catch (error) {
      console.warn(`Lyrics metadata failed for ${track.relativePath}: ${error.message}`);
    }

    return null;
  }
}
