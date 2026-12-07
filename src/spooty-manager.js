import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function retryAfterSeconds(value, now = Date.now()) {
  const text = String(value || '').trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(1, Math.ceil(Number(text)));
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(1, Math.ceil((date - now) / 1000)) : 900;
}

function cleanError(error) {
  const text = error instanceof Error ? error.message : String(error || 'Error desconocido');
  return text
    .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/gi, 'https://api.telegram.org/bot<redacted>')
    .slice(0, 1200);
}

function parseEnv(text) {
  const values = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function firstTelegramChatId(value) {
  return String(value || '').match(/-?\d+/)?.[0] || '';
}

function compactPlaylist(playlist) {
  return {
    id: playlist.id,
    name: playlist.name,
    tracksTotal: playlist.tracksTotal || 0,
    localTrackCount: playlist.localTrackCount || 0,
    imported: Boolean(playlist.imported),
    active: Boolean(playlist.active),
    ownerName: playlist.ownerName || '',
  };
}

export class SpootyManager {
  constructor({
    baseUrl,
    dataDirectory,
    library,
    logger = console,
    hermesEnvFile = '',
    publicUrl = '',
    syncIntervalMs = 15 * 60 * 1000,
    statusIntervalMs = 60 * 1000,
    onLibraryRefresh = null,
    fetchImpl = fetch,
  }) {
    this.baseUrl = String(baseUrl || 'http://spooty:3000').replace(/\/+$/, '');
    this.dataDirectory = dataDirectory;
    this.library = library;
    this.logger = logger;
    this.hermesEnvFile = hermesEnvFile;
    this.publicUrl = String(publicUrl || '').replace(/\/+$/, '');
    this.syncIntervalMs = syncIntervalMs;
    this.statusIntervalMs = statusIntervalMs;
    this.onLibraryRefresh = onLibraryRefresh;
    this.fetchImpl = fetchImpl;
    this.statePath = path.join(dataDirectory, 'spotify-manager-state.json');
    this.logPath = path.join(dataDirectory, 'spotify-manager-events.jsonl');
    this.syncPromise = null;
    this.statusPromise = null;
    this.statusFetchedAt = 0;
    this.detailedFetchedAt = 0;
    this.recoveryPromise = null;
    this.timer = null;
    this.lastPlaylistsFetchAt = 0;
    this.syncOwnershipConfirmed = false;
    this.settings = { syncEnabled: true, selectedPlaylistIds: [] };
    this.orderCache = [];
    this.orderRevision = '';
    this.orderFetchedAt = 0;
    this.orderPromise = null;
    this.failedCache = null;
    this.failedFetchedAt = 0;
    this.state = {
      backend: { online: false, checkedAt: null, error: null },
      spotify: { connected: false },
      downloads: null,
      playlists: [],
      automation: {
        enabled: true,
        syncIntervalMinutes: Math.round(syncIntervalMs / 60000),
        syncRunning: false,
        lastSyncAt: null,
        lastSyncAttemptAt: null,
        lastSyncSuccessAt: null,
        deferredUntil: null,
        lastSyncResult: null,
        lastSyncError: null,
        nextSyncAt: null,
        recoveryRunning: false,
        lastRecoveryAt: null,
        lastRecoveryResult: null,
      },
      watchdog: {
        backendFailures: 0,
        spotifyFailures: 0,
        lastErrorCount: 0,
        downloadStallChecks: 0,
      },
      alerts: {
        backendDownSent: false,
        spotifyDownSent: false,
        downloadStormSent: false,
      },
    };
  }

  async start() {
    await fs.mkdir(this.dataDirectory, { recursive: true });
    await this.#loadState();
    this.configure(this.settings);
    await this.claimSyncOwnership().catch(error => { this.state.automation.lastSyncError = cleanError(error); });
    await this.refreshStatus().catch(() => {});
    this.#scheduleNextTick(5000);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  snapshot() {
    return structuredClone(this.state);
  }

  async claimSyncOwnership() {
    const result = await this.#requestJson('/api/playlist/sync-owner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ owner: 'pi-music-web' }) }, 5000);
    if (result?.owner !== 'pi-music-web') throw new Error('El motor no confirmó la sincronización gestionada por Pi Music.');
    this.syncOwnershipConfirmed = true;
    return result;
  }

  configure(settings) {
    this.settings = { ...this.settings, ...settings };
    this.syncIntervalMs = (settings.syncIntervalMinutes || 15) * 60000;
    this.state.automation.enabled = settings.syncEnabled !== false;
    this.state.automation.syncIntervalMinutes = this.syncIntervalMs / 60000;
    this.#updateNextSyncAt();
  }

  cachedPlaylistOrder() {
    if (!this.orderPromise && Date.now() - this.orderFetchedAt > 300000) {
      this.orderFetchedAt = Date.now();
      this.orderPromise = this.playlistOrder().then(order => { if (Array.isArray(order)) { this.orderCache = order; this.orderRevision = crypto.createHash('sha256').update(JSON.stringify(order)).digest('hex').slice(0, 20); } }).catch(() => {}).finally(() => { this.orderPromise = null; });
    }
    return this.orderCache;
  }

  async failedTracks() {
    if (!this.failedCache || Date.now() - this.failedFetchedAt > 15000) {
      try {
        this.failedCache = await this.#requestJson('/api/track/failed', {}, 20000);
        if (!Array.isArray(this.failedCache)) throw new Error('Respuesta de fallidas no válida.');
        await fs.mkdir(this.dataDirectory, { recursive: true });
        await fs.writeFile(path.join(this.dataDirectory, 'failed-tracks-cache.json'), JSON.stringify(this.failedCache));
      } catch (error) {
        if (!this.failedCache) { try { this.failedCache = JSON.parse(await fs.readFile(path.join(this.dataDirectory, 'failed-tracks-cache.json'), 'utf8')); } catch { throw error; } }
        this.failedCache = this.failedCache.map(item => ({ ...item, stale: true }));
      }
      this.failedFetchedAt = Date.now();
    }
    return this.failedCache;
  }

  async recentLogs(limit = 100) {
    try {
      const text = await fs.readFile(this.logPath, 'utf8');
      return text
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-Math.max(1, Math.min(300, limit)))
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return { at: null, level: 'error', component: 'sistema', message: line };
          }
        })
        .reverse();
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async refreshStatus(detailed = false) {
    if (this.statusPromise) return this.statusPromise;
    if (Date.now() - this.statusFetchedAt < 15000 && (!detailed || Date.now() - this.detailedFetchedAt < 15000)) return this.snapshot();
    this.statusPromise = this.#refreshStatus(detailed).finally(() => {
      this.statusPromise = null;
    });
    return this.statusPromise;
  }

  async requestSync(reason = 'manual') {
    if (Date.parse(this.state.automation.deferredUntil || '') > Date.now()) return { started: false, running: false, skipped: true, reason: 'rate-limited', deferredUntil: this.state.automation.deferredUntil };
    if (this.syncPromise) return { started: false, running: true, ...this.state.automation };
    this.syncPromise = this.#runSync(reason).finally(() => {
      this.syncPromise = null;
    });
    return this.syncPromise;
  }

  async retryFailed() {
    const result = await this.#requestJson('/api/track/retry-failed', { method: 'POST' }, 120_000);
    await this.#event('info', 'descargas', 'Reintento global de descargas fallidas solicitado.', result);
    await this.refreshStatus(true);
    return result;
  }

  async retryTrack(id) {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) throw new Error('ID de canción no válido.');
    await this.#requestJson(`/api/track/retry/${numericId}`, { method: 'GET' }, 30_000, true);
    this.failedFetchedAt = 0;
    await this.#event('info', 'descargas', `Reintento solicitado para la canción ${numericId}.`);
    return { ok: true, id: numericId };
  }

  async recoverPending(reason = 'manual') {
    if (this.recoveryPromise) return { started: false, running: true };
    this.recoveryPromise = this.#recoverPending(reason).finally(() => {
      this.recoveryPromise = null;
    });
    return this.recoveryPromise;
  }

  async loginRedirect() {
    const response = await this.fetchImpl(`${this.baseUrl}/api/spotify/login`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    const location = response.headers.get('location');
    if (!location) throw new Error(`El motor no devolvió el enlace de Spotify (${response.status}).`);
    return location;
  }

  async playlistOrder() {
    return this.#requestJson('/api/playlist/spotify-order', {}, 5000);
  }

  async #refreshStatus(detailed) {
    const previousBackend = this.state.backend.online;
    let shouldRecover = false;
    try {
      await this.#requestText('/api', {}, 10_000);
      this.state.backend = { online: true, checkedAt: new Date().toISOString(), error: null };
      this.state.watchdog.backendFailures = 0;
      const shouldFetchPlaylists = !(Date.parse(this.state.automation.deferredUntil || '') > Date.now()) && Date.now() - this.lastPlaylistsFetchAt >= 5 * 60_000;
      if (shouldFetchPlaylists) this.lastPlaylistsFetchAt = Date.now();
      const [spotifyResult, downloadResult] = await Promise.allSettled([
        this.#requestJson('/api/spotify/status', {}, 20_000),
        this.#requestJson(detailed ? '/api/track/download-status' : '/api/track/download-summary', {}, 20_000),
      ]);

      this.state.spotify = spotifyResult.status === 'fulfilled'
        ? spotifyResult.value
        : { connected: false, error: cleanError(spotifyResult.reason) };
      if (downloadResult.status === 'fulfilled') this.state.downloads = downloadResult.value;
      if (shouldFetchPlaylists && this.state.spotify.connected && !this.state.spotify.warning) {
        try { const playlists = await this.#requestJson('/api/spotify/playlists', {}, 5000); if (Array.isArray(playlists)) this.state.playlists = playlists.map(compactPlaylist); } catch {}
      }

      if (!previousBackend) {
        shouldRecover = true;
        if (this.state.alerts.backendDownSent) {
          await this.#sendTelegram('✅ Pi Music: el motor de Spotify y descargas vuelve a estar disponible.');
          this.state.alerts.backendDownSent = false;
          await this.#event('info', 'motor', 'Motor de Spotify recuperado.');
        }
      }

      if (!this.state.spotify.connected) {
        this.state.watchdog.spotifyFailures += 1;
        if (this.state.watchdog.spotifyFailures >= 3) await this.#notifySpotifyDisconnected();
      } else {
        this.state.watchdog.spotifyFailures = 0;
        if (this.state.alerts.spotifyDownSent) {
          await this.#sendTelegram(`✅ Pi Music: Spotify vuelve a estar conectado${this.state.spotify.accountName ? ` como ${this.state.spotify.accountName}` : ''}.`);
          this.state.alerts.spotifyDownSent = false;
          await this.#event('info', 'spotify', 'Sesión de Spotify recuperada.');
        }
      }

      await this.#checkDownloadStorm();
    } catch (error) {
      this.state.backend = { online: false, checkedAt: new Date().toISOString(), error: cleanError(error) };
      this.state.spotify = { connected: false, error: 'Motor de Spotify no disponible.' };
      this.state.watchdog.backendFailures += 1;
      if (this.state.watchdog.backendFailures >= 3 && !this.state.alerts.backendDownSent) {
        await this.#sendTelegram('⚠️ Pi Music: el motor de Spotify/descargas no responde. La reproducción local sigue disponible.');
        this.state.alerts.backendDownSent = true;
        await this.#event('error', 'motor', 'Motor de Spotify no disponible.', { error: cleanError(error) });
      }
    }

    this.statusFetchedAt = Date.now();
    if (detailed) this.detailedFetchedAt = Date.now();
    this.#updateNextSyncAt();
    await this.#saveState();
    if (shouldRecover) this.recoverPending('arranque o recuperación').catch(() => {});
    return this.snapshot();
  }

  async #runSync(reason) {
    if (!this.syncOwnershipConfirmed) await this.claimSyncOwnership();
    this.state.automation.syncRunning = true;
    this.state.automation.lastSyncError = null;
    this.state.automation.lastSyncAttemptAt = new Date().toISOString();
    await this.#event('info', 'spotify', `Sincronización de Spotify iniciada (${reason}).`);
    await this.#saveState();
    try {
      const spotify = await this.#requestJson('/api/spotify/status', {}, 20_000);
      this.state.spotify = spotify;
      if (!spotify.connected) {
        await this.#notifySpotifyDisconnected();
        throw new Error('La cuenta de Spotify no está conectada.');
      }
      if (spotify.warning) {
        this.state.automation.deferredUntil = new Date(Date.now() + Math.max(60, Number(spotify.retryAfterSeconds) || 900) * 1000).toISOString();
        this.state.automation.lastSyncResult = { skipped: true, reason: spotify.warning };
        await this.#event('warn', 'spotify', 'Sincronización aplazada por el límite temporal de Spotify.', {
          retryAfterSeconds: spotify.retryAfterSeconds,
        });
        return { started: false, running: false, skipped: true, reason: spotify.warning };
      }
      const selected = this.settings.selectedPlaylistIds || [];
      const imported = selected.length ? await Promise.all(selected.map(id => this.#requestJson(`/api/spotify/import/${encodeURIComponent(id)}`, { method: 'POST' }, 10 * 60_000))) : await this.#requestJson('/api/spotify/import-all', { method: 'POST' }, 10 * 60_000);
      if (imported?.deferred || (Array.isArray(imported) && imported.some(item => item?.deferred))) {
        this.state.automation.lastSyncResult = { skipped: true, reason: imported.reason || 'import-deferred' };
        this.state.automation.deferredUntil = new Date(Date.now() + 900000).toISOString();
        return { started: false, running: false, ...this.state.automation.lastSyncResult };
      }
      const synced = await this.#requestJson('/api/playlist/sync-active', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selectedPlaylistIds: selected }) }, 20 * 60_000, true);
      if ((Array.isArray(imported) ? imported.some(item => Number(item?.errors || 0) > 0 || item?.error) : Number(imported?.errors || 0) > 0) || synced?.errors?.length) throw new Error('Sincronización parcial: algunas listas no se pudieron sincronizar.');
      const libraryBefore = this.library.summary().total;
      await this.library.refresh();
      this.onLibraryRefresh?.();
      const libraryAfter = this.library.summary().total;
      const result = {
        imported,
        synced,
        libraryBefore,
        libraryAfter,
        addedToLibrary: Math.max(0, libraryAfter - libraryBefore),
      };
      this.state.automation.lastSyncAt = new Date().toISOString();
      this.state.automation.lastSyncSuccessAt = this.state.automation.lastSyncAt;
      this.state.automation.deferredUntil = null;
      this.state.automation.lastSyncResult = result;
      await this.#event('info', 'spotify', 'Sincronización de Spotify completada.', result);
      return { started: true, running: false, ...result };
    } catch (error) {
      const message = cleanError(error);
      this.state.automation.lastSyncError = message;
      // Count a failed attempt as an attempt too. Otherwise the minute ticker
      // immediately starts another import while Spotify is rate-limiting us.
      this.state.automation.deferredUntil = new Date(Date.now() + Math.max(60000, (error.retryAfterSeconds || this.syncIntervalMs / 1000) * 1000)).toISOString();
      await this.#event('error', 'spotify', 'La sincronización de Spotify ha fallado.', { error: message });
      throw error;
    } finally {
      this.state.automation.syncRunning = false;
      this.#updateNextSyncAt();
      await this.#saveState();
      await this.refreshStatus().catch(() => {});
    }
  }

  async #recoverPending(reason) {
    this.state.automation.recoveryRunning = true;
    await this.#saveState();
    try {
      const result = await this.#requestJson('/api/track/recover-pending', { method: 'POST' }, 5 * 60_000);
      this.state.automation.lastRecoveryAt = new Date().toISOString();
      this.state.automation.lastRecoveryResult = result;
      await this.#event('info', 'descargas', `Cola pendiente recuperada (${reason}).`, result);
      return { started: true, running: false, ...result };
    } catch (error) {
      await this.#event('error', 'descargas', 'No se pudo recuperar la cola pendiente.', { error: cleanError(error) });
      throw error;
    } finally {
      this.state.automation.recoveryRunning = false;
      await this.#saveState();
    }
  }

  #scheduleNextTick(delay = this.statusIntervalMs) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try {
        await this.refreshStatus();
        if (!this.syncOwnershipConfirmed && this.state.backend.online) await this.claimSyncOwnership();
        const lastSyncValue = this.state.automation.lastSyncAttemptAt || this.state.automation.lastSyncAt;
        const lastSync = lastSyncValue ? Date.parse(lastSyncValue) || 0 : 0;
        if (this.syncOwnershipConfirmed && this.state.automation.enabled && this.state.backend.online && this.state.spotify.connected && !(Date.parse(this.state.automation.deferredUntil || '') > Date.now()) && Date.now() - lastSync >= this.syncIntervalMs) {
          await this.requestSync('automática');
        }
      } catch (error) {
        this.logger.warn?.(`Spotify manager tick failed: ${cleanError(error)}`);
      } finally {
        this.#scheduleNextTick();
      }
    }, delay);
    this.timer.unref?.();
  }

  #updateNextSyncAt() {
    const lastSyncValue = this.state.automation.lastSyncAttemptAt || this.state.automation.lastSyncAt;
    const lastSync = lastSyncValue ? Date.parse(lastSyncValue) || Date.now() : Date.now();
    this.state.automation.nextSyncAt = new Date(Math.max(lastSync + this.syncIntervalMs, Date.parse(this.state.automation.deferredUntil || '') || 0)).toISOString();
  }

  async #notifySpotifyDisconnected() {
    if (this.state.alerts.spotifyDownSent) return;
    const link = this.publicUrl ? `\nReconectar: ${this.publicUrl}/api/management/spotify/login` : '';
    await this.#sendTelegram(`⚠️ Pi Music: la cuenta de Spotify se ha desconectado. Las descargas automáticas quedan pausadas.${link}`);
    this.state.alerts.spotifyDownSent = true;
    await this.#event('error', 'spotify', 'Cuenta de Spotify desconectada.');
  }

  async #checkDownloadStorm() {
    const downloads = this.state.downloads;
    if (!downloads) return;
    const errorCount = Number(downloads.statuses?.error || 0);
    const recentErrors = Array.isArray(downloads.recentErrors) ? downloads.recentErrors : [];
    const forbidden = recentErrors.filter((item) => /(?:HTTP Error 403|Forbidden)/i.test(item.error || '')).length;
    const stalled = Number(downloads.pending || 0) > 0 && Number(downloads.speed?.ratePerHour || 0) === 0;
    this.state.watchdog.downloadStallChecks = forbidden >= 8 && stalled
      ? this.state.watchdog.downloadStallChecks + 1
      : 0;

    if (this.state.watchdog.downloadStallChecks >= 3 && !this.state.alerts.downloadStormSent) {
      await this.#sendTelegram(`⚠️ Pi Music: las descargas están detenidas por errores de YouTube (403). Hay ${errorCount} canciones fallidas; el detalle está en Gestión.`);
      this.state.alerts.downloadStormSent = true;
      await this.#event('error', 'descargas', 'Tormenta de errores 403 detectada.', {
        errorCount,
        forbiddenRecent: forbidden,
      });
    } else if (this.state.alerts.downloadStormSent && (!stalled || forbidden < 3)) {
      this.state.alerts.downloadStormSent = false;
      this.state.watchdog.downloadStallChecks = 0;
      await this.#event('info', 'descargas', 'Las descargas han recuperado actividad.');
    }
    this.state.watchdog.lastErrorCount = errorCount;
  }

  async #sendTelegram(text) {
    if (!this.hermesEnvFile) return false;
    try {
      const env = parseEnv(await fs.readFile(this.hermesEnvFile, 'utf8'));
      const token = env.TELEGRAM_BOT_TOKEN || '';
      const chatId = firstTelegramChatId(env.TELEGRAM_ALLOWED_USERS || env.TELEGRAM_ALLOWED_CHAT_ID);
      if (!token || !chatId) return false;
      const response = await this.fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Telegram HTTP ${response.status}`);
      return true;
    } catch (error) {
      this.logger.warn?.(`Telegram alert failed: ${cleanError(error)}`);
      return false;
    }
  }

  async #event(level, component, message, details = null) {
    const entry = { at: new Date().toISOString(), level, component, message, details };
    await fs.mkdir(this.dataDirectory, { recursive: true });
    await fs.appendFile(this.logPath, `${JSON.stringify(entry)}\n`, 'utf8');
    await this.#trimLog();
    this.logger[level === 'error' ? 'error' : 'log']?.(`[spotify-manager] ${component}: ${message}`);
  }

  async #trimLog() {
    try {
      const stats = await fs.stat(this.logPath);
      if (stats.size < 2 * 1024 * 1024) return;
      const lines = (await fs.readFile(this.logPath, 'utf8')).trim().split('\n').slice(-1000);
      const temporary = `${this.logPath}.${process.pid}.tmp`;
      await fs.writeFile(temporary, `${lines.join('\n')}\n`, 'utf8');
      await fs.rename(temporary, this.logPath);
    } catch (error) {
      this.logger.warn?.(`Management log rotation failed: ${cleanError(error)}`);
    }
  }

  async #loadState() {
    try {
      const saved = JSON.parse(await fs.readFile(this.statePath, 'utf8'));
      this.state = {
        ...this.state,
        automation: {
          ...this.state.automation,
          ...saved.automation,
          syncRunning: false,
          recoveryRunning: false,
        },
        watchdog: { ...this.state.watchdog, ...saved.watchdog },
        alerts: { ...this.state.alerts, ...saved.alerts },
      };
    } catch (error) {
      if (error.code !== 'ENOENT') this.logger.warn?.(`Spotify manager state read failed: ${cleanError(error)}`);
    }
  }

  async #saveState() {
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await fs.mkdir(this.dataDirectory, { recursive: true });
    await fs.writeFile(temporary, JSON.stringify(this.state, null, 2), 'utf8');
    await fs.rename(temporary, this.statePath);
  }

  async #requestJson(pathname, options = {}, timeout = 30_000, allowEmpty = false) {
    const response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
      ...options,
      headers: { accept: 'application/json', ...(options.headers || {}) },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) { const error = new Error(`Motor HTTP ${response.status} en ${pathname}`); error.retryAfterSeconds = response.status === 429 ? retryAfterSeconds(response.headers.get('retry-after')) : null; throw error; }
    const text = await response.text();
    if (!text.trim() && allowEmpty) return null;
    return JSON.parse(text);
  }

  async #requestText(pathname, options = {}, timeout = 30_000) {
    const response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
      ...options,
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) { const error = new Error(`Motor HTTP ${response.status} en ${pathname}`); error.retryAfterSeconds = response.status === 429 ? retryAfterSeconds(response.headers.get('retry-after')) : null; throw error; }
    return response.text();
  }
}

export const spootyManagerInternals = { parseEnv, firstTelegramChatId, cleanError };
