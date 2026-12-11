import fs from 'node:fs';
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Preferences, paginateFailures, validateSettings } from './src/preferences.js';
import { LyricsService } from './src/lyrics-service.js';
import { createFileLyricsCache, lyricsCacheKey } from './src/file-lyrics-cache.js';
import { MusicLibrary } from './src/library.js';
import { countUniqueSongs, projectSongIdentities } from './public/song-versions.js';
import { MetadataStore, applyMetadata, registerAdmin } from './src/admin.js';
import { PlaylistStore, registerPlaylists } from './src/playlists.js';
import { projectPlaylists } from './public/playlist-model.js';
import { ArtworkStore, registerArtwork } from './src/artwork.js';
import { createLyricsLookup } from './src/lyrics-provider.js';
import { lyricsPayload } from './src/lyrics.js';
import { SpootyManager } from './src/spooty-manager.js';
import { translateLyrics } from './src/translation.js';
import { createProviderFetch, ProviderDeferredError, waitForProvider } from './src/provider-fetch.js';
import { parseByteRange, RangeNotSatisfiableError } from './src/range.js';
import { AudioTrimStore, registerAudioTrim } from './src/audio-trim.js';
import { createSoundCache, soundProfile } from './src/sound.js';
import { createQualityAudit, registerQualityAudit } from './src/audio-quality.js';
import { createCrossfadeCache, validCrossfadePair } from './src/crossfade.js';
const crossfadeCache = createCrossfadeCache();
const soundCache = createSoundCache();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number.parseInt(process.env.PORT || '3080', 10);
const musicDirectory = path.resolve(process.env.MUSIC_DIR || path.join(__dirname, 'music'));
const lyricsCacheDirectory = path.resolve(process.env.LYRICS_CACHE_DIR || path.join(__dirname, 'data', 'lyrics'));
const managementDataDirectory = path.resolve(process.env.MANAGEMENT_DATA_DIR || path.join(__dirname, 'data', 'management'));
const providerFetch = createProviderFetch(path.join(managementDataDirectory, 'provider-state.json'));
const translationStatusPath = path.join(lyricsCacheDirectory, '.translation-status.json');
const library = new MusicLibrary(musicDirectory);
const app = express();
const preferences = new Preferences(managementDataDirectory);
await preferences.load();
const metadata = new MetadataStore(managementDataDirectory);
await metadata.load();
const playlistStore=new PlaylistStore(managementDataDirectory);
await playlistStore.load();
const artwork = new ArtworkStore(managementDataDirectory);
await artwork.load();
const audioTrim = new AudioTrimStore(managementDataDirectory);
await audioTrim.load();
const qualityAudit=createQualityAudit({directory:managementDataDirectory,library});
await qualityAudit.load();
const spootyManager = new SpootyManager({
  baseUrl: 'http://127.0.0.1:1',
  dataDirectory: managementDataDirectory,
  library,
  hermesEnvFile: '',
  publicUrl: '',
  syncIntervalMs: Math.max(5, Number.parseInt(process.env.SPOTIFY_SYNC_INTERVAL_MINUTES || '15', 10)) * 60_000,
  statusIntervalMs: Math.max(30, Number.parseInt(process.env.SPOTIFY_STATUS_INTERVAL_SECONDS || '60', 10)) * 1000,
  onLibraryRefresh: () => queueNewTracksForLyrics(),
});
const lyricsBulkStatusPath = path.join(lyricsCacheDirectory, '.bulk-status.json');
const lyricsBulkConcurrency = Math.max(1, Math.min(4, Number.parseInt(process.env.LYRICS_PRECACHE_CONCURRENCY || '3', 10)));
const translationBulkConcurrency = 1;
const lyricsBulkState = {
  running: false,
  total: 0,
  completed: 0,
  cached: 0,
  downloaded: 0,
  found: 0,
  missing: 0,
  failed: 0,
  current: '',
  startedAt: null,
  finishedAt: null,
  lastError: null,
  paused: false,
  retryAt: null,
};
const translationBulkState = {
  running: false,
  total: 0,
  completed: 0,
  cached: 0,
  translated: 0,
  skippedSpanish: 0,
  missingLyrics: 0,
  failed: 0,
  current: '',
  startedAt: null,
  finishedAt: null,
  lastError: null,
  paused: false,
  retryAt: null,
};
let lyricsBulkPromise = null;
let translationBulkPromise = null;
let knownLibraryTrackIds = new Set();
let queuedLyricsTracks = new Map();
let lyricsAutomationTimer = null;

const contentTypes = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
};

function attachmentName(track) {
  const baseName = path.basename(track.relativePath).replace(/["\\\r\n]/g, '_');
  return baseName || `track${track.extension || '.mp3'}`;
}

const onlineLyrics = process.env.ENABLE_ONLINE_LYRICS === "true";
const lookupLyrics = createLyricsLookup({ library, providerFetch, enableOnline: onlineLyrics });

const lyricsService = new LyricsService({
  cache: createFileLyricsCache(lyricsCacheDirectory),
  lookup: lookupLyrics,
  translate: payload => onlineLyrics ? translateLyrics(payload, 'es', providerFetch) : null,
  key: lyricsCacheKey,
});
const readLyricsCache = track => lyricsService.read(track);
const writeLyricsCache = (track, payload) => lyricsService.save(track, payload);
const deleteLyricsCache = track => lyricsService.remove(track);
const resolveLyrics = track => lyricsService.resolve(track);
const resolveTranslation = (track, payload) => lyricsService.resolveTranslation(track, payload);

function lyricsBulkSnapshot() {
  const progress = lyricsBulkState.total > 0
    ? Math.round((lyricsBulkState.completed / lyricsBulkState.total) * 1000) / 10
    : 0;
  return { ...lyricsBulkState, progress };
}

async function saveLyricsBulkStatus() {
  const temporary = `${lyricsBulkStatusPath}.${process.pid}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(lyricsBulkStatusPath), { recursive: true });
    await fs.promises.writeFile(temporary, JSON.stringify(lyricsBulkSnapshot(), null, 2), 'utf8');
    await fs.promises.rename(temporary, lyricsBulkStatusPath);
  } catch (error) {
    console.warn(`Lyrics bulk status write failed: ${error.message}`);
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
  }
}

function uniqueLibraryTracks() {
  const tracks = new Map();
  for (const track of library.tracks) {
    const key = lyricsCacheKey(track);
    if (!tracks.has(key)) tracks.set(key, track);
  }
  return [...tracks.values()];
}

async function resumeAfterProvider(error, state) {
  state.paused = true;
  state.retryAt = new Date(error.retryAt).toISOString();
  state.lastError = error.message;
  await saveLyricsBulkStatus();
  await saveTranslationBulkStatus();
  await waitForProvider(error.retryAt - Date.now());
  state.paused = false;
  state.retryAt = null;
}

async function cacheTrackLyrics(track) {
  const existing = await readLyricsCache(track);
  if (existing) {
    lyricsBulkState.cached += 1;
    return existing;
  }

  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const payload = await resolveLyrics(track);
      lyricsBulkState.downloaded += 1;
      return payload;
    } catch (error) {
      if (error instanceof ProviderDeferredError) {
        await resumeAfterProvider(error, lyricsBulkState);
        attempt -= 1;
        continue;
      }
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
  throw lastError;
}

async function runLyricsBulkCache(tracks = uniqueLibraryTracks()) {
  Object.assign(lyricsBulkState, {
    running: true,
    total: tracks.length,
    completed: 0,
    cached: 0,
    downloaded: 0,
    found: 0,
    missing: 0,
    failed: 0,
    current: '',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    lastError: null,
    paused: false,
    retryAt: null,
  });
  await saveLyricsBulkStatus();
  console.log(`[lyrics-cache] Starting ${tracks.length} unique songs with concurrency ${lyricsBulkConcurrency}`);

  let cursor = 0;
  async function worker() {
    while (cursor < tracks.length) {
      const track = tracks[cursor];
      cursor += 1;
      lyricsBulkState.current = `${track.artist} — ${track.title}`;
      try {
        const payload = await cacheTrackLyrics(track);
        if (payload.available) lyricsBulkState.found += 1;
        else lyricsBulkState.missing += 1;
      } catch (error) {
        lyricsBulkState.failed += 1;
        lyricsBulkState.lastError = error.message;
        retryLyricsLater(track);
      } finally {
        lyricsBulkState.completed += 1;
        if (lyricsBulkState.completed % 10 === 0 || lyricsBulkState.completed === tracks.length) {
          console.log(`[lyrics-cache] ${lyricsBulkState.completed}/${tracks.length} (${lyricsBulkSnapshot().progress}%)`);
          await saveLyricsBulkStatus();
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(lyricsBulkConcurrency, tracks.length) }, worker));
  lyricsBulkState.running = false;
  lyricsBulkState.current = '';
  lyricsBulkState.finishedAt = new Date().toISOString();
  await saveLyricsBulkStatus();
  console.log(`[lyrics-cache] Finished: ${lyricsBulkState.found} found, ${lyricsBulkState.missing} missing, ${lyricsBulkState.failed} failed`);
}

function startLyricsBulkCache(tracks) {
  if (lyricsBulkState.running) return false;
  lyricsBulkPromise = runLyricsBulkCache(tracks).catch((error) => {
    lyricsBulkState.running = false;
    lyricsBulkState.lastError = error.message;
    lyricsBulkState.finishedAt = new Date().toISOString();
    saveLyricsBulkStatus().catch(() => {});
    console.error('[lyrics-cache] Bulk cache failed', error);
  }).finally(() => {
    lyricsBulkPromise = null;
  });
  return true;
}

function translationBulkSnapshot() {
  const progress = translationBulkState.total > 0
    ? Math.round((translationBulkState.completed / translationBulkState.total) * 1000) / 10
    : 0;
  return { ...translationBulkState, progress };
}

let translationStatusWrites = Promise.resolve();
function saveTranslationBulkStatus() {
  const raw = JSON.stringify(translationBulkSnapshot(), null, 2);
  translationStatusWrites = translationStatusWrites.catch(() => {}).then(async () => {
    await fs.promises.mkdir(lyricsCacheDirectory, { recursive: true });
    const temporary = `${translationStatusPath}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporary, raw);
    await fs.promises.rename(temporary, translationStatusPath);
  });
  return translationStatusWrites;
}

async function runTranslationBulkCache(tracks = uniqueLibraryTracks()) {
  Object.assign(translationBulkState, {
    running: true, total: tracks.length, completed: 0, cached: 0, translated: 0,
    skippedSpanish: 0, missingLyrics: 0, failed: 0, current: '',
    startedAt: new Date().toISOString(), finishedAt: null, lastError: null,
    paused: false, retryAt: null,
  });
  await saveTranslationBulkStatus();
  console.log(`[translation-cache] Starting ${tracks.length} unique songs with concurrency ${translationBulkConcurrency}`);
  let cursor = 0;
  async function worker() {
    while (cursor < tracks.length) {
      const track = tracks[cursor++];
      translationBulkState.current = `${track.artist} — ${track.title}`;
      let deferred = false;
      try {
        const payload = await resolveLyrics(track);
        if (!payload.available) translationBulkState.missingLyrics += 1;
        else if (payload.translation?.target === 'es') translationBulkState.cached += 1;
        else {
          const updated = await resolveTranslation(track, payload);
          if (updated.translation?.skipped) translationBulkState.skippedSpanish += 1;
          else if (updated.translation?.available) translationBulkState.translated += 1;
        }
      } catch (error) {
        if (error instanceof ProviderDeferredError) {
          deferred = true;
          cursor -= 1;
          await resumeAfterProvider(error, translationBulkState);
          continue;
        }
        translationBulkState.failed += 1;
        translationBulkState.lastError = error.message;
        retryLyricsLater(track);
        await new Promise((resolve) => setTimeout(resolve, 500));
      } finally {
        if (!deferred) translationBulkState.completed += 1;
        if (translationBulkState.completed % 25 === 0 || translationBulkState.completed === tracks.length) {
          console.log(`[translation-cache] ${translationBulkState.completed}/${tracks.length} (${translationBulkSnapshot().progress}%)`);
          await saveTranslationBulkStatus();
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(translationBulkConcurrency, tracks.length) }, worker));
  translationBulkState.running = false;
  translationBulkState.current = '';
  translationBulkState.finishedAt = new Date().toISOString();
  await saveTranslationBulkStatus();
  console.log(`[translation-cache] Finished: ${translationBulkState.translated} translated, ${translationBulkState.skippedSpanish} Spanish skipped, ${translationBulkState.failed} failed`);
}

function startTranslationBulkCache(tracks) {
  if (translationBulkState.running) return false;
  translationBulkPromise = runTranslationBulkCache(tracks).catch((error) => {
    translationBulkState.running = false;
    translationBulkState.lastError = error.message;
    translationBulkState.finishedAt = new Date().toISOString();
    saveTranslationBulkStatus().catch(() => {});
    console.error('[translation-cache] Bulk cache failed', error);
  }).finally(() => {
    translationBulkPromise = null;
  });
  return true;
}

function queueNewTracksForLyrics() {
  if (!onlineLyrics) return;
  const newTracks = library.tracks.filter((track) => !knownLibraryTrackIds.has(track.id));
  knownLibraryTrackIds = new Set(library.tracks.map((track) => track.id));
  for (const track of newTracks) queuedLyricsTracks.set(track.id, track);
  if (!queuedLyricsTracks.size || lyricsAutomationTimer) return;
  lyricsAutomationTimer = setTimeout(runQueuedLyricsAutomation, 2500);
  lyricsAutomationTimer.unref();
}

function retryLyricsLater(track) {
  queuedLyricsTracks.set(track.id, track);
  if (!lyricsAutomationTimer) {
    lyricsAutomationTimer = setTimeout(runQueuedLyricsAutomation, 30 * 60_000);
    lyricsAutomationTimer.unref();
  }
}

async function runQueuedLyricsAutomation() {
  lyricsAutomationTimer = null;
  if (!queuedLyricsTracks.size) return;
  if (lyricsBulkState.running || translationBulkState.running) {
    lyricsAutomationTimer = setTimeout(runQueuedLyricsAutomation, 15_000);
    lyricsAutomationTimer.unref();
    return;
  }
  const tracks = [...queuedLyricsTracks.values()];
  queuedLyricsTracks = new Map();
  if (!startLyricsBulkCache(tracks)) {
    for (const track of tracks) queuedLyricsTracks.set(track.id, track);
    return queueNewTracksForLyrics();
  }
  await lyricsBulkPromise;
  if (!startTranslationBulkCache(tracks)) {
    for (const track of tracks) queuedLyricsTracks.set(track.id, track);
    return queueNewTracksForLyrics();
  }
  await translationBulkPromise;
}

function sendTrack(request, response, next, disposition) {
  const original = library.get(request.params.id);
  if (!original) return response.sendStatus(404);
  const track = audioTrim.media(original, request.query.trim);
  if (!track) return response.sendStatus(404);
  return sendMedia(request,response,next,disposition,track);
}

function sendMedia(request,response,next,disposition,track) {
  const commonHeaders = {
    'Accept-Ranges': 'bytes',
    'Content-Type': contentTypes[track.extension] || 'application/octet-stream',
    'Cache-Control': disposition === 'attachment' ? 'private, max-age=86400' : 'private, max-age=3600',
    'Content-Disposition': disposition === 'attachment'
      ? `attachment; filename="${attachmentName(track)}"`
      : 'inline',
  };

  try {
    const range = parseByteRange(request.headers.range, track.size);
    if (!range) {
      response.status(200).set({ ...commonHeaders, 'Content-Length': String(track.size) });
      if (request.method === 'HEAD') return response.end();
      return fs.createReadStream(track.filePath).on('error', next).pipe(response);
    }

    const length = range.end - range.start + 1;
    response.status(206).set({
      ...commonHeaders,
      'Content-Length': String(length),
      'Content-Range': `bytes ${range.start}-${range.end}/${track.size}`,
    });
    if (request.method === 'HEAD') return response.end();
    return fs
      .createReadStream(track.filePath, { start: range.start, end: range.end })
      .on('error', next)
      .pipe(response);
  } catch (error) {
    if (error instanceof RangeNotSatisfiableError) {
      response.status(416).set('Content-Range', `bytes */${track.size}`).end();
      return;
    }
    next(error);
  }
}

app.disable('x-powered-by');
app.use((request, response, next) => {
  response.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  next();
});
app.use(express.json({ limit: '128kb' }));

app.get('/api/health', (_request, response) => {
  response.json({ ok: true, ...library.summary(), ...libraryCounts() });
});

function libraryRevision() { return crypto.createHash('sha256').update(`identity-v4:${library.revision || library.updatedAt || ''}:${metadata.revision}:${playlistStore.revision}:${artwork.revision}:${audioTrim.revision}:${spootyManager.orderRevision}:${preferences.snapshot().exclusions.slice().sort().join(',')}`).digest('hex').slice(0, 20); }
app.get('/api/library/revision', (_request, response) => response.set('Cache-Control', 'no-store').json({ revision: libraryRevision() }));

let countCache=null;
function libraryCounts() {
  const revision=libraryRevision();
  if(countCache?.revision===revision && countCache.source===library.tracks)return countCache.counts;
  const excluded=new Set(preferences.snapshot().exclusions);
  const visible=library.tracks.filter(t=>!excluded.has(t.id)).map(t=>applyMetadata(t,metadata.edits));
  const uniqueTotal=countUniqueSongs(visible);
  const counts={uniqueTotal,visibleFiles:visible.length,duplicateCopies:visible.length-uniqueTotal,totalIncludingExcluded:library.tracks.length,playlists:[...projectPlaylists(visible,playlistStore.data).keys()]};
  countCache={revision,source:library.tracks,counts};return counts;
}
let libraryResponseCache = null;
app.get('/api/library', async (request, response) => {
  const order = spootyManager.cachedPlaylistOrder();
  const revision = libraryRevision();
  const etag = `W/"library-unique-v4-${revision}"`;
  response.set({ 'Cache-Control': 'private, no-cache', ETag: etag, Vary: 'Accept-Encoding' });
  if (request.headers?.['if-none-match'] === etag) return response.status(304).end();
  if (libraryResponseCache?.revision !== revision || libraryResponseCache.source !== library.tracks) {
    const excluded = new Set(preferences.snapshot().exclusions);
    const artworkContext = artwork.context(library,metadata);
    const tracks = projectSongIdentities(library.list(order).filter(track => !excluded.has(track.id)).map(track => audioTrim.project(artworkContext.project(applyMetadata(track, metadata.edits)), library.get(track.id))));
    const json = Buffer.from(JSON.stringify({ ...library.summary(), total: tracks.length, ...libraryCounts(), revision, tracks, playlistEdits:playlistStore.data, excludedIds: [...excluded] }));
    libraryResponseCache = { revision, source: library.tracks, json, gzip: json.length >= 1024 ? gzipSync(json) : null };
  }
  response.set('Content-Type', 'application/json; charset=utf-8');
  if (libraryResponseCache.gzip && request.acceptsEncodings?.('gzip') === 'gzip') {
    response.set('Content-Encoding', 'gzip');
    return response.send(libraryResponseCache.gzip);
  }
  response.send(libraryResponseCache.json);
});

app.post('/api/library/rescan', async (_request, response, next) => {
  try {
    const summary = await library.refresh();
    queueNewTracksForLyrics();
    response.json(summary);
  } catch (error) {
    next(error);
  }
});

app.get('/api/management/status', async (request, response) => {
  const detailed = request.query.details === '1';
  const state = await spootyManager.refreshStatus(detailed).catch(() => spootyManager.snapshot());
  response.set('Cache-Control', 'no-store').json({
    player: { online: true, ...library.summary(), ...libraryCounts() },
    lyrics: lyricsBulkSnapshot(),
    translations: translationBulkSnapshot(),
    ...state,
  });
});

app.get('/api/management/logs', async (request, response, next) => {
  try {
    const limit = Number.parseInt(request.query.limit || '100', 10);
    response.set('Cache-Control', 'no-store').json({
      events: await spootyManager.recentLogs(Number.isFinite(limit) ? limit : 100),
    });
  } catch (error) {
    next(error);
  }
});

function requireManagementAction(request, response, next) {
  if (request.get('x-pi-music-action') !== '1') {
    return response.status(403).json({ error: 'Acción de gestión no autorizada.' });
  }
  next();
}

registerAdmin(app,{library,preferences,metadata,artwork,requireManagementAction,musicDirectory,managementDataDirectory,playlistStore});
registerPlaylists(app,{store:playlistStore,tracks:()=>{const excluded=new Set(preferences.snapshot().exclusions);return library.list(spootyManager.cachedPlaylistOrder()).filter(t=>!excluded.has(t.id)).map(t=>applyMetadata(t,metadata.edits));},requireManagementAction});
registerArtwork(app,{library,metadata,artwork,requireManagementAction});
registerAudioTrim(app,{library,audioTrim,requireManagementAction});
registerQualityAudit(app,{qualityAudit,requireManagementAction});

app.get('/api/settings', (_request, response) => response.set('Cache-Control', 'no-store').json(preferences.snapshot().settings));
app.put('/api/settings', requireManagementAction, async (request, response, next) => {
  try { validateSettings(request.body); if (Object.keys(request.body || {}).some(key => ['syncEnabled', 'syncIntervalMinutes', 'selectedPlaylistIds'].includes(key))) await spootyManager.claimSyncOwnership(); const state = await preferences.update(request.body); spootyManager.configure(state.settings); response.json(state.settings); }
  catch (error) { response.status(400).json({ error: error.message }); }
});
app.post('/api/library/exclusions', requireManagementAction, async (request, response) => {
  try { response.json(await preferences.exclude(request.body.ids, request.body.excluded)); }
  catch (error) { response.status(400).json({ error: error.message }); }
});
app.get('/api/management/failed', async (request, response, next) => {
  try {
    const exclusions = preferences.snapshot().exclusions;
    const excluded = new Set(exclusions);
    const local = library.tracks.filter(track => excluded.has(track.id)).map(track => ({ id: track.id, name: track.title, artist: track.artist, playlist: track.playlist, error: 'Oculta de biblioteca', local: true }));
    let remote = [];
    try { remote = await spootyManager.failedTracks(); } catch (error) { if (!local.length) throw error; }
    response.set('Cache-Control', 'no-store').json(paginateFailures([...local, ...remote], exclusions, request.query));
  }
  catch (error) { next(error); }
});
app.post('/api/management/failed/actions', requireManagementAction, async (request, response, next) => {
  const { action, ids } = request.body || {};
  if (!['exclude', 'restore', 'retry'].includes(action) || !Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => !/^[\w:-]{1,128}$/.test(String(id)) || (action === 'retry' && (!Number.isSafeInteger(Number(id)) || Number(id) <= 0)))) return response.status(400).json({ error: 'Acción o selección no válida.' });
  try {
    if (action !== 'retry') return response.json(await preferences.exclude(ids, action === 'exclude'));
    const excluded = new Set(preferences.snapshot().exclusions);
    const results = [];
    for (const id of ids) { if (excluded.has(String(id))) { results.push({ id, skipped: true, reason: 'excluded' }); continue; } try { results.push(await spootyManager.retryTrack(id)); } catch (error) { results.push({ id, error: error.message }); } }
    response.json({ results });
  } catch (error) { next(error); }
});

app.post('/api/management/sync', requireManagementAction, async (_request, response, next) => {
  try {
    const state = spootyManager.snapshot();
    if (state.automation.syncRunning) return response.json({ started: false, running: true });
    const result = await spootyManager.requestSync('manual');
    response.json(result);
  } catch (error) { next(error); }
});

app.post('/api/management/retry-failed', requireManagementAction, async (_request, response, next) => {
  try {
    const excluded = new Set(preferences.snapshot().exclusions);
    const results = [];
    for (const track of await spootyManager.failedTracks()) { if (!excluded.has(String(track.id))) { try { results.push(await spootyManager.retryTrack(track.id)); } catch (error) { results.push({ id: track.id, error: error.message }); } } }
    response.json({ results });
  } catch (error) {
    next(error);
  }
});

app.post('/api/management/retry-track/:id', requireManagementAction, async (request, response, next) => {
  try {
    if (preferences.snapshot().exclusions.includes(String(request.params.id))) return response.status(409).json({ error: 'Restaura la canción antes de reintentar.' });
    response.json(await spootyManager.retryTrack(request.params.id));
  } catch (error) {
    next(error);
  }
});

app.post('/api/management/recover-queue', requireManagementAction, async (_request, response, next) => {
  try {
    response.json(await spootyManager.recoverPending('manual'));
  } catch (error) {
    next(error);
  }
});

app.get('/api/management/spotify/login', async (_request, response, next) => {
  try {
    response.redirect(await spootyManager.loginRedirect());
  } catch (error) {
    next(error);
  }
});

app.get('/api/tracks/:id/cover', async (request, response, next) => {
  try {
    const track = library.get(request.params.id);
    if (!track) return response.sendStatus(404);
    const etag = `W/\"cover-${track.size}-${track.mtimeMs}\"`;
    const cacheHeaders = { 'Cache-Control': 'public, max-age=86400', ETag: etag };
    if (request.headers['if-none-match'] === etag) return response.set(cacheHeaders).status(304).end();
    const cover = await library.cover(request.params.id);
    if (!cover) return response.set(cacheHeaders).sendStatus(404);
    response.set({
      'Content-Type': cover.format,
      'Content-Length': String(cover.data.length),
      'Cache-Control': 'public, max-age=86400',
      ETag: etag,
    });
    response.send(cover.data);
  } catch (error) {
    response.set('Cache-Control', 'no-store');
    next(error);
  }
});

app.get('/api/tracks/:id/lyrics', async (request, response, next) => {
  try {
    const track = library.get(request.params.id);
    if (!track) return response.sendStatus(404);
    let payload = await resolveLyrics(track);
    // Playback reads existing translations. New work is queued in background.
    if (onlineLyrics && request.query.translate === 'es' && payload.available && payload.translation?.target !== 'es') {
      queuedLyricsTracks.set(track.id, track);
      if (!lyricsAutomationTimer) {
        lyricsAutomationTimer = setTimeout(runQueuedLyricsAutomation, 2500);
        lyricsAutomationTimer.unref();
      }
    }
    response.set('Cache-Control', payload.available
      ? 'private, max-age=604800, stale-while-revalidate=2592000'
      : 'private, max-age=86400');
    response.json(payload);
  } catch (error) {
    if (error instanceof ProviderDeferredError) {
      response.set('Retry-After', String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))));
      return response.status(503).json({ error: 'Proveedor de letras temporalmente en espera', retryAt: new Date(error.retryAt).toISOString() });
    }
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return response.status(504).json({ error: 'Lyrics lookup timed out' });
    }
    next(error);
  }
});

app.put('/api/tracks/:id/lyrics', async (request, response, next) => {
  try {
    const track = library.get(request.params.id);
    if (!track) return response.sendStatus(404);
    if (typeof request.body?.lyrics !== 'string') {
      return response.status(400).json({ error: 'lyrics must be a string' });
    }

    const lyrics = request.body.lyrics.replace(/\r/g, '').trim();
    if (lyrics.length > 100_000) {
      return response.status(413).json({ error: 'Lyrics are too large' });
    }

    const payload = lyricsPayload({
      syncedLyrics: lyrics,
      plainLyrics: lyrics,
      source: 'custom',
    });
    await writeLyricsCache(track, payload);
    response.set('Cache-Control', 'no-store').json(payload);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/tracks/:id/lyrics', async (request, response, next) => {
  try {
    const track = library.get(request.params.id);
    if (!track) return response.sendStatus(404);
    await deleteLyricsCache(track);
    const payload = await resolveLyrics(track);
    response.set('Cache-Control', 'no-store').json(payload);
  } catch (error) {
    next(error);
  }
});

app.get('/api/lyrics/cache-all', (_request, response) => {
  response.json(lyricsBulkSnapshot());
});

app.post('/api/lyrics/cache-all', (_request, response) => {
  const started = startLyricsBulkCache();
  response.status(started ? 202 : 200).json({ started, ...lyricsBulkSnapshot() });
});

app.get('/api/lyrics/translations', (_request, response) => {
  response.json(translationBulkSnapshot());
});

app.post('/api/lyrics/translations', (_request, response) => {
  const started = startTranslationBulkCache();
  response.status(started ? 202 : 200).json({ started, ...translationBulkSnapshot() });
});

// A separate URL keeps the original HTTP Range and offline download paths intact.
app.get('/api/crossfade/:id/:nextId/:seconds', async (request, response, next) => {
  response.set('Cache-Control', 'no-store');
  const current = library.get(request.params.id);
  const following = library.get(request.params.nextId);
  const seconds = Number(request.params.seconds);
  if (!current || !following) return response.sendStatus(404);
  if (audioTrim.get(current) || audioTrim.get(following)) return response.sendStatus(400);
  if (!validCrossfadePair(current, following, seconds)) return response.sendStatus(400);
  try {
    const file = await crossfadeCache.get(current, following, seconds);
    if (response.destroyed) return;
    response.type('audio/mpeg').sendFile(file, { cacheControl: false, acceptRanges: true }, error => {
      if (error && !response.destroyed) next(error);
    });
  } catch {
    if (!response.destroyed) response.sendStatus(503);
  }
});

app.get('/api/tracks/:id/sound', async (request, response, next) => {
  const original=library.get(request.params.id);
  if(!original)return response.sendStatus(404);
  try {soundProfile(request.query.profile);} catch {return response.sendStatus(400);}
  const source=audioTrim.media(original,request.query.trim);
  if(!source)return response.sendStatus(404);
  try {
    const measurement=source===original?qualityAudit.measurement(original):null;
    const track=request.query.cached==='1'?soundCache.peek(source,request.query.profile,measurement):await soundCache.get(source,request.query.profile,measurement);
    if(!track)return response.sendStatus(503);
    if(!response.destroyed)sendMedia(request,response,next,'inline',track);
  }
  catch {if(!response.destroyed)response.sendStatus(503);}
});

app.get('/api/tracks/:id/stream', (request, response, next) => {
  sendTrack(request, response, next, 'inline');
});

app.get('/api/tracks/:id/download', (request, response, next) => {
  sendTrack(request, response, next, 'attachment');
});

// Dedicated launch route for the installed Pi Music PWA; legacy root stays available.
app.get('/pi-music/', (_request, response) => {
  response.set('Cache-Control', 'no-cache').sendFile(path.join(__dirname, 'public', 'index.html'));
});

const staticUI = express.static(path.join(__dirname, 'public'), {
  maxAge: '1h',
  etag: true,
  setHeaders(response, filePath) {
    if (['index.html', 'sw.js'].includes(path.basename(filePath))) {
      response.set('Cache-Control', 'no-cache');
    }
  },
});
// Mount separately so Express also serves root-relative assets and /sw.js.
app.use('/pi-music', staticUI);
app.use(staticUI);

app.use((error, request, response, _next) => {
  console.error(error);
  if (!response.headersSent) {
    const managementError = request.path.startsWith('/api/management/')
      ? String(error?.message || 'Error de gestión').replace(/bot[^/\s]+/gi, 'bot<redacted>').slice(0, 500)
      : 'Internal server error';
    response.status(500).json({ error: managementError });
  }
});

export { app, preferences, spootyManager, library };

if (process.env.PI_MUSIC_TEST_MODE !== 'true') {
await library.refresh();
knownLibraryTrackIds = new Set(library.tracks.map((track) => track.id));
app.listen(port, process.env.HOST || '127.0.0.1', () => {
  console.log(`Pi Music Web listening on :${port} with ${library.tracks.length} tracks`);
});

spootyManager.configure(preferences.snapshot().settings);

if (onlineLyrics && process.env.LYRICS_PRECACHE_ALL === 'true') {
  setTimeout(startLyricsBulkCache, 1500).unref();
}

if (onlineLyrics && process.env.TRANSLATIONS_PRECACHE_ALL === 'true') {
  setTimeout(startTranslationBulkCache, 5000).unref();
}

setInterval(() => {
  library.refresh()
    .then(() => queueNewTracksForLyrics())
    .catch((error) => console.error('Library refresh failed', error));
}, 5 * 60 * 1000).unref();

}
