import { updateSettingsStatus } from './settings.js?v=20261201-identity';
import { mountAdminCenter } from './admin-center.js?v=4';
let adminCenter;
const elements = {
  launcher: document.querySelector('#managementButton'),
  statusDot: document.querySelector('#managementStatusDot'),
  close: document.querySelector('#managementCloseButton'),
  refresh: document.querySelector('#managementRefreshButton'),
  library: document.querySelector('#libraryMain'),
  view: document.querySelector('#managementView'),
  notice: document.querySelector('#managementNotice'),
  playerLight: document.querySelector('#playerStatusLight'),
  playerValue: document.querySelector('#managementPlayerValue'),
  playerMeta: document.querySelector('#managementPlayerMeta'),
  spotifyLight: document.querySelector('#spotifyStatusLight'),
  spotifyValue: document.querySelector('#managementSpotifyValue'),
  spotifyMeta: document.querySelector('#managementSpotifyMeta'),
  automationLight: document.querySelector('#automationStatusLight'),
  automationValue: document.querySelector('#managementAutomationValue'),
  automationMeta: document.querySelector('#managementAutomationMeta'),
  downloadsLight: document.querySelector('#downloadsStatusLight'),
  downloadsValue: document.querySelector('#managementDownloadsValue'),
  downloadsMeta: document.querySelector('#managementDownloadsMeta'),
  downloadPercent: document.querySelector('#managementDownloadPercent'),
  downloadProgress: document.querySelector('#managementDownloadProgress'),
  downloadStats: document.querySelector('#managementDownloadStats'),
  activeDownloads: document.querySelector('#managementActiveDownloads'),
  sync: document.querySelector('#managementSyncButton'),
  retryFailed: document.querySelector('#managementRetryFailedButton'),
  recover: document.querySelector('#managementRecoverButton'),
  spotifyLogin: document.querySelector('#managementSpotifyLogin'),
  failureCount: document.querySelector('#managementFailureCount'),
  failureList: document.querySelector('#managementFailureList'),
  playlistCount: document.querySelector('#managementPlaylistCount'),
  playlistList: document.querySelector('#managementPlaylistList'),
  lyricsValue: document.querySelector('#managementLyricsValue'),
  lyricsMeta: document.querySelector('#managementLyricsMeta'),
  translationsValue: document.querySelector('#managementTranslationsValue'),
  translationsMeta: document.querySelector('#managementTranslationsMeta'),
  logsDetails: document.querySelector('#managementLogsDetails'),
  logList: document.querySelector('#managementLogList'),
};

let managementOpen = false;
let statusBusy = false;
let noticeTimer = null;

function formatNumber(value) {
  return new Intl.NumberFormat('es-ES').format(Number(value || 0));
}

function formatDate(value) {
  if (!value) return 'Todavía no';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha desconocida';
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function setLight(element, state) {
  element.className = `status-light ${state ? `is-${state}` : ''}`.trim();
}

function showNotice(message, type = 'success', persistent = false) {
  clearTimeout(noticeTimer);
  elements.notice.textContent = message;
  elements.notice.className = `management-notice is-${type}`;
  elements.notice.hidden = false;
  if (!persistent) {
    noticeTimer = setTimeout(() => {
      elements.notice.hidden = true;
    }, 6500);
  }
}

async function fetchJson(url, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') headers['x-pi-music-action'] = '1';
  const response = await fetch(url, { ...options, headers, cache: 'no-store', signal: options.signal || AbortSignal.timeout(20_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

function appendStat(label, value) {
  const item = document.createElement('div');
  const strong = document.createElement('strong');
  const span = document.createElement('span');
  strong.textContent = formatNumber(value);
  span.textContent = label;
  item.append(strong, span);
  elements.downloadStats.append(item);
}

function renderDownloads(downloads, backendOnline) {
  elements.downloadStats.replaceChildren();
  elements.activeDownloads.replaceChildren();
  const statuses = downloads?.statuses || {};
  const completed = Number(statuses.completed || 0);
  const pending = Number(downloads?.pending || 0);
  const failed = Number(statuses.error || 0);
  const total = Number(downloads?.total || 0);
  const percent = Number(downloads?.progress?.percent || 0);
  const downloading = Number(statuses.downloading || 0);
  const rate = Number(downloads?.speed?.ratePerHour || 0);

  elements.downloadsValue.textContent = backendOnline ? `${formatNumber(completed)} canciones` : 'Motor parado';
  elements.downloadsMeta.textContent = backendOnline
    ? `${formatNumber(pending)} pendientes · ${formatNumber(failed)} fallidas`
    : 'El reproductor local sigue funcionando';
  setLight(elements.downloadsLight, !backendOnline ? 'error' : failed > 0 ? 'warning' : pending > 0 ? 'working' : 'ok');
  elements.downloadPercent.textContent = total ? `${percent.toLocaleString('es-ES')} %` : '—';
  elements.downloadProgress.style.width = `${Math.max(0, Math.min(100, percent))}%`;

  appendStat('Completadas', completed);
  appendStat('Pendientes', pending);
  appendStat('Descargando', downloading);
  appendStat('Fallidas', failed);
  appendStat('Velocidad/h', rate);

  const active = Array.isArray(downloads?.active) ? downloads.active : [];
  if (!active.length) {
    const empty = document.createElement('p');
    empty.className = 'management-empty-inline';
    empty.textContent = pending ? 'La cola está esperando al siguiente trabajo.' : 'No hay descargas activas.';
    elements.activeDownloads.append(empty);
    return;
  }

  for (const track of active) {
    const row = document.createElement('div');
    row.className = 'management-active-row';
    const copy = document.createElement('span');
    const title = document.createElement('strong');
    const meta = document.createElement('small');
    const progress = document.createElement('span');
    copy.className = 'management-active-copy';
    title.textContent = track.name || 'Canción';
    meta.textContent = [track.artist, track.playlist].filter(Boolean).join(' · ');
    progress.className = 'management-active-percent';
    progress.textContent = `${Math.round(Number(track.percent || 0))} %`;
    copy.append(title, meta);
    row.append(copy, progress);
    elements.activeDownloads.append(row);
  }
}

function reasonLabel(reason) {
  const value = String(reason || 'Motivo no registrado');
  if (/HTTP Error 403|Forbidden/i.test(value)) return 'Bloqueo temporal de YouTube.';
  if (/No reliable studio match/i.test(value)) return 'No se encontró una versión fiable.';
  if (/Video unavailable|content isn.t available/i.test(value)) return 'Vídeo no disponible.';
  if (/rate-limited/i.test(value)) return 'Límite temporal de YouTube.';
  if (/ffprobe/i.test(value)) return 'El archivo no superó la comprobación de audio.';
  return compactText(value.replace(/^Error:\s*/i, ''), 72);
}

function compactText(value, maximum = 80) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > maximum ? `${text.slice(0, Math.max(1, maximum - 1)).trimEnd()}…` : text;
}

const failedState = {page: 1, pageSize: 30, q: '', visibility: 'visible', selected: new Set(), records: new Map(), busy: false, total: 0, generation: 0};
const failureTools = document.createElement('div');
failureTools.className = 'failure-tools';
failureTools.innerHTML = `<input type="search" aria-label="Buscar canciones fallidas" placeholder="Buscar título, artista o motivo"><select aria-label="Estado de exclusión"><option value="visible">Fallidas visibles</option><option value="excluded">Excluidas</option><option value="all">Todas</option></select><label><input type="checkbox" data-select-page> Seleccionar página</label><button type="button" data-action="retry">Reintentar seleccionadas</button><button type="button" data-action="exclude">Excluir seleccionadas</button><button type="button" data-action="restore">Restaurar seleccionadas</button><output aria-live="polite"></output>`;
elements.failureList.before(failureTools);
const failurePages = document.createElement('div'); failurePages.className = 'failure-pages';
failurePages.innerHTML = '<button type="button" data-prev>Anterior</button><span aria-live="polite"></span><button type="button" data-next>Siguiente</button>';
elements.failureList.after(failurePages);
function updateFailedControls() {
  failureTools.querySelector('output').textContent = `${failedState.selected.size} seleccionadas`;
  for (const button of failureTools.querySelectorAll('[data-action]')) {
    const retryUnavailable = button.dataset.action === 'retry' && (!latestStatus?.backend?.online || [...failedState.selected].some(id => failedState.records.get(id)?.local || failedState.records.get(id)?.excluded));
    button.disabled = failedState.busy || !latestStatus || failedState.selected.size === 0 || retryUnavailable;
  }
  failurePages.querySelector('[data-prev]').disabled = failedState.busy || failedState.page === 1;
  failurePages.querySelector('[data-next]').disabled = failedState.busy || failedState.page * failedState.pageSize >= failedState.total;
}
async function loadFailures() {
  const generation = ++failedState.generation;
  try {
    const data = await fetchJson(`/api/management/failed?${new URLSearchParams({q: failedState.q, visibility: failedState.visibility, page: failedState.page, pageSize: failedState.pageSize})}`);
    if (generation !== failedState.generation) return;
    failedState.total = data.total; elements.failureCount.textContent = formatNumber(data.total);
    elements.failureList.replaceChildren();
    for (const failure of data.items || []) {
      failedState.records.set(String(failure.id), failure);
      const item = document.createElement('article'); item.className = `management-failure${failure.excluded ? ' is-excluded' : ''}`;
      const label = document.createElement('label'); label.className = 'failure-select';
      const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.failureId = failure.id; input.checked = failedState.selected.has(String(failure.id)); input.setAttribute('aria-label', `Seleccionar ${failure.name || 'canción'}`);
      const name = document.createElement('strong'); name.textContent = failure.name || 'Canción'; label.append(input, name);
      const reason = document.createElement('p'); reason.textContent = [failure.artist, reasonLabel(failure.error), failure.excluded ? 'Excluida' : ''].filter(Boolean).join(' · ');
      item.append(label, reason);
      for (const action of failure.excluded ? ['restore'] : failure.local ? ['exclude'] : ['retry', 'exclude']) {
        const button = document.createElement('button'); button.type = 'button'; button.dataset.failureAction = action; button.dataset.failureId = failure.id; button.textContent = {restore:'Restaurar', retry:'Reintentar', exclude:'Excluir'}[action]; item.append(button);
      }
      elements.failureList.append(item);
    }
    if (!data.items?.length) elements.failureList.textContent = 'No hay canciones con estos filtros.';
    failurePages.querySelector('span').textContent = `Página ${failedState.page} · ${formatNumber(data.total)} canciones`;
    failureTools.querySelector('[data-select-page]').checked = false; updateFailedControls();
  } catch (error) { showNotice(`No se pudieron cargar las fallidas: ${error.message}`, 'error'); }
}
async function failureAction(action, ids) {
  if (failedState.busy || !ids.length || !latestStatus) return;
  if (action === 'retry' && (!latestStatus.backend?.online || ids.some(id => failedState.records.get(String(id))?.local || failedState.records.get(String(id))?.excluded))) return;
  failedState.busy = true; updateFailedControls();
  try {
    const result = await fetchJson('/api/management/failed/actions', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({action,ids})});
    const failed = (result?.results || []).filter(item => item.error || item.skipped);
    failedState.selected.clear();
    for (const item of failed) failedState.selected.add(String(item.id));
    if (failed.length) showNotice(`${ids.length - failed.length} reintentos aceptados · ${failed.length} pendientes: ${failed[0].error || 'restaura las excluidas antes de reintentar'}`, 'error', true);
    else showNotice({retry:'Reintento solicitado.',exclude:'Canciones excluidas. Puedes restaurarlas desde el filtro Excluidas.',restore:'Canciones restauradas.'}[action]);
    if (action !== 'retry') window.dispatchEvent(new CustomEvent('pi-library-changed'));
    await loadFailures();
  } catch (error) { showNotice(error.message, 'error', true); }
  finally { failedState.busy = false; updateFailedControls(); }
}
let failureSearchTimer;
failureTools.querySelector('input[type=search]').addEventListener('input', event => {clearTimeout(failureSearchTimer); failureSearchTimer = setTimeout(() => {failedState.q = event.target.value; failedState.page = 1; loadFailures();}, 250);});
failureTools.querySelector('select').addEventListener('change', event => {failedState.visibility = event.target.value; failedState.page = 1; failedState.selected.clear(); loadFailures();});
failureTools.addEventListener('click', event => {const action = event.target.dataset.action; if (action) failureAction(action, [...failedState.selected]);});
failureTools.querySelector('[data-select-page]').addEventListener('change', event => {for (const input of elements.failureList.querySelectorAll('input')) {input.checked = event.target.checked; if(input.checked) failedState.selected.add(String(input.dataset.failureId)); else failedState.selected.delete(String(input.dataset.failureId));} updateFailedControls();});
elements.failureList.addEventListener('change', event => {const id=String(event.target.dataset.failureId); if(event.target.checked) failedState.selected.add(id); else failedState.selected.delete(id); updateFailedControls();});
elements.failureList.addEventListener('click', event => {const button=event.target.closest('[data-failure-action]'); if(button) failureAction(button.dataset.failureAction,[String(button.dataset.failureId)]);});
failurePages.querySelector('[data-prev]').addEventListener('click',()=>{failedState.page--;loadFailures();});
failurePages.querySelector('[data-next]').addEventListener('click',()=>{failedState.page++;loadFailures();});
function renderFailures(downloads) {
  elements.retryFailed.disabled = failedState.busy || busyActions.has(elements.retryFailed) || !latestStatus?.backend?.online || Number(downloads?.statuses?.error || 0) === 0;
}

function renderPlaylists(playlists) {
  elements.playlistList.replaceChildren();
  const managed = Array.isArray(playlists) ? playlists : [];
  elements.playlistCount.textContent = formatNumber(managed.length);
  if (!managed.length) {
    const empty = document.createElement('p');
    empty.className = 'management-empty';
    empty.textContent = latestStatus?.spotify?.connected ? 'Cuenta conectada. Las listas aparecerán cuando haya una copia disponible del proveedor.' : 'Conecta Spotify para cargar tus playlists.';
    elements.playlistList.append(empty);
    return;
  }

  const sorted = [...managed].sort((left, right) => {
    const leftMissing = Math.max(0, Number(left.tracksTotal || 0) - Number(left.localTrackCount || 0));
    const rightMissing = Math.max(0, Number(right.tracksTotal || 0) - Number(right.localTrackCount || 0));
    return rightMissing - leftMissing || String(left.name).localeCompare(String(right.name), 'es');
  });

  for (const playlist of sorted) {
    const row = document.createElement('div');
    row.className = 'management-playlist-row';
    const copy = document.createElement('span');
    const name = document.createElement('strong');
    const owner = document.createElement('small');
    const counts = document.createElement('span');
    const local = Number(playlist.localTrackCount || 0);
    const remote = Number(playlist.tracksTotal || 0);
    const hasRemoteTotal = remote > 0;
    const missing = hasRemoteTotal ? Math.max(0, remote - local) : 0;
    name.textContent = playlist.name || 'Playlist';
    owner.textContent = playlist.imported
      ? `${playlist.ownerName || 'Spotify'} · vigilada`
      : `${playlist.ownerName || 'Spotify'} · pendiente de importar`;
    counts.className = missing ? 'has-missing' : '';
    counts.textContent = hasRemoteTotal
      ? `${formatNumber(local)} / ${formatNumber(remote)}`
      : `${formatNumber(local)} locales`;
    copy.append(name, owner);
    row.append(copy, counts);
    elements.playlistList.append(row);
  }
}

function renderLyrics(state) {
  const lyrics = state.lyrics || {};
  const translations = state.translations || {};
  elements.lyricsValue.textContent = lyrics.total
    ? `${formatNumber(lyrics.completed)} / ${formatNumber(lyrics.total)}`
    : `${formatNumber(state.player?.uniqueTotal ?? state.player?.total)} canciones`;
  elements.lyricsMeta.textContent = lyrics.running
    ? lyrics.paused ? `En espera hasta ${new Date(lyrics.retryAt).toLocaleTimeString()} · límite del proveedor` : `${lyrics.progress || 0} % · ${lyrics.current || 'procesando'}`
    : `${formatNumber(lyrics.found)} encontradas · ${formatNumber(lyrics.missing)} sin letra`;
  elements.translationsValue.textContent = translations.total
    ? `${formatNumber(translations.completed)} / ${formatNumber(translations.total)}`
    : 'Preparando';
  elements.translationsMeta.textContent = translations.running
    ? translations.paused ? `En espera hasta ${new Date(translations.retryAt).toLocaleTimeString()} · límite del proveedor` : `${translations.progress || 0} % · ${translations.current || 'procesando'}`
    : `${formatNumber((Number(translations.translated || 0) + Number(translations.cached || 0)))} listas · ${formatNumber(translations.skippedSpanish)} en español`;
}

let latestStatus = null;
const busyActions = new Set();
function renderStatus(state) {
  latestStatus = state;
  adminCenter?.renderStatus(state);
  const backendOnline = Boolean(state.backend?.online);
  const spotifyConnected = Boolean(state.spotify?.connected);
  const spotifyLimited = Boolean(state.spotify?.warning);
  elements.statusDot.className = `management-status-dot ${!backendOnline || !spotifyConnected ? 'is-error' : spotifyLimited || Number(state.downloads?.statuses?.error || 0) ? 'is-warning' : 'is-ok'}`;
  if (!managementOpen) return;
  updateSettingsStatus(state);
  const player = state.player || {};
  const automation = state.automation || {};

  elements.playerValue.textContent = `${formatNumber(player.uniqueTotal ?? player.total)} canciones únicas`;
  elements.playerMeta.textContent = `${formatNumber(player.playlists?.length)} playlists · ${formatNumber(player.duplicateCopies || 0)} copias/versiones agrupadas · ${player.scanning ? 'actualizando' : 'listo'}`;
  setLight(elements.playerLight, 'ok');

  elements.spotifyValue.textContent = spotifyConnected ? state.spotify.accountName || 'Conectado' : 'Desconectado';
  elements.spotifyMeta.textContent = spotifyConnected
    ? (state.spotify.warning || `Comprobado ${formatDate(state.backend?.checkedAt)}`)
    : state.spotify?.error || 'Inicia sesión para reanudar la sincronización';
  setLight(elements.spotifyLight, spotifyConnected ? (spotifyLimited ? 'warning' : 'ok') : backendOnline ? 'error' : 'offline');

  const automationWorking = automation.syncRunning || automation.recoveryRunning;
  elements.automationValue.textContent = automationWorking
    ? automation.syncRunning ? 'Sincronizando…' : 'Recuperando cola…'
    : automation.enabled === false ? 'Sincronización manual' : `Cada ${automation.syncIntervalMinutes || 15} min`;
  elements.automationMeta.textContent = spotifyLimited
    ? `Aplazada · último intento ${formatDate(automation.lastSyncAttemptAt || automation.lastSyncAt)} · último éxito ${formatDate(automation.lastSyncSuccessAt)} · reintento ${formatDate(state.spotify?.retryAt || automation.nextSyncAt)}${state.spotify?.retryAfterSeconds ? ` (espera ${state.spotify.retryAfterSeconds}s)` : ''}`
    : automation.lastSyncError
    ? `Último error: ${automation.lastSyncError}`
    : `Intento: ${formatDate(automation.lastSyncAttemptAt || automation.lastSyncAt)} · Éxito: ${formatDate(automation.lastSyncSuccessAt)} · Próxima: ${formatDate(automation.nextSyncAt)}`;
  setLight(elements.automationLight, spotifyLimited ? 'warning' : automation.lastSyncError ? 'error' : automationWorking ? 'working' : 'ok');

  elements.statusDot.className = `management-status-dot ${!backendOnline || !spotifyConnected ? 'is-error' : spotifyLimited || Number(state.downloads?.statuses?.error || 0) ? 'is-warning' : 'is-ok'}`;
  elements.spotifyLogin.textContent = spotifyConnected ? 'Cuenta Spotify conectada' : 'Conectar Spotify';
  elements.spotifyLogin.hidden = spotifyConnected;
  const syncHelp = document.querySelector('.management-actions-help');
  if (syncHelp) syncHelp.textContent = automation.enabled === false ? 'Sincronización manual. Actualizar solicita los cambios de las listas seleccionadas; Descargar pendientes recupera la cola local.' : `Sincronización cada ${automation.syncIntervalMinutes || 15} minutos de las listas seleccionadas. El último éxito confirma la actualización; un intento aplazado espera al proveedor.`;
  const failureHelp = document.querySelector('#failuresTitle')?.closest('section')?.querySelector('.management-help');
  if (failureHelp) failureHelp.textContent = 'Filtra y selecciona canciones para reintentar o excluir. Las exclusiones son reversibles y compartidas por todos los dispositivos.';
  elements.sync.disabled = !backendOnline || !spotifyConnected || spotifyLimited || automation.syncRunning || busyActions.has(elements.sync);
  elements.recover.disabled = !backendOnline || automation.recoveryRunning || busyActions.has(elements.recover);

  renderDownloads(state.downloads, backendOnline);
  renderFailures(state.downloads);
  updateFailedControls();
  renderPlaylists(state.playlists);
  renderLyrics(state);
}

async function loadStatus(detailed = false) {
  if (statusBusy) return;
  statusBusy = true;
  elements.refresh.classList.add('is-loading');
  try {
    const state = await fetchJson(`/api/management/status${detailed ? '?details=1' : ''}`);
    renderStatus(state);
  } catch (error) {
    elements.statusDot.className = 'management-status-dot is-error';
    elements.sync.disabled = true; elements.recover.disabled = true; elements.retryFailed.disabled = true;
    if (managementOpen) showNotice(`No se pudo actualizar la gestión: ${error.message}`, 'error', true);
  } finally {
    statusBusy = false;
    elements.refresh.classList.remove('is-loading');
  }
}

async function loadLogs() {
  if (!managementOpen || !elements.logsDetails.open) return;
  try {
    const { events = [] } = await fetchJson('/api/management/logs?limit=120');
    elements.logList.replaceChildren();
    if (!events.length) {
      const empty = document.createElement('p');
      empty.className = 'management-empty';
      empty.textContent = 'Todavía no hay actividad registrada.';
      elements.logList.append(empty);
      return;
    }
    for (const event of events) {
      const row = document.createElement('div');
      const marker = document.createElement('span');
      const copy = document.createElement('span');
      const message = document.createElement('strong');
      const meta = document.createElement('small');
      row.className = `management-log-row is-${event.level || 'info'}`;
      marker.className = 'management-log-marker';
      message.textContent = event.message || 'Evento';
      meta.textContent = `${event.component || 'sistema'} · ${formatDate(event.at)}`;
      if (event.details) meta.title = JSON.stringify(event.details);
      copy.append(message, meta);
      row.append(marker, copy);
      elements.logList.append(row);
    }
  } catch (error) {
    showNotice(`No se pudo cargar el registro: ${error.message}`, 'error');
  }
}

export function openManagement() {
  managementOpen = true;
  elements.library.hidden = true;
  elements.view.hidden = false;
  elements.launcher.setAttribute('aria-expanded', 'true');
  document.body.classList.add('has-management');
  if (location.hash !== '#management') history.pushState({ ...(history.state || {}), piMusicView: 'management' }, '', `${location.pathname}${location.search}#management`);
  window.scrollTo({ top: 0, behavior: 'auto' });
  adminCenter?.open();
  loadStatus(true);
  loadFailures();
  loadLogs();
}

export function closeManagement() {
  if (location.hash === '#management') { history.back(); return; }
  managementOpen = false;
  adminCenter?.close();
  elements.view.hidden = true;
  elements.library.hidden = false;
  elements.launcher.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('has-management');
  if (location.hash === '#management') history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  window.scrollTo({ top: 0, behavior: 'auto' });
}

async function runAction(button, url, successMessage) {
  busyActions.add(button);
  button.disabled = true;
  button.classList.add('is-loading');
  try {
    const result = await fetchJson(url, { method: 'POST' });
    const failures = (result.results || []).filter(item => item.error || item.skipped);
    if (failures.length) showNotice(`${result.results.length - failures.length} aceptados · ${failures.length} pendientes: ${failures[0].error || failures[0].reason}`, 'error', true);
    else showNotice(result.skipped || result.deferred ? `Sincronización aplazada: ${result.reason || 'límite temporal del proveedor'}` : successMessage, result.skipped || result.deferred ? 'warning' : 'success');
  } catch (error) {
    if (url === '/api/management/sync') {
      await loadStatus(true);
      const automation = latestStatus?.automation;
      if (automation?.syncRunning) showNotice('La sincronización sigue en el servidor. El último éxito se actualizará al terminar.');
      else if (automation?.lastSyncResult?.skipped) showNotice(`Sincronización aplazada: ${automation.lastSyncResult.reason || 'límite temporal del proveedor'}`);
      else showNotice(error.message, 'error', true);
    } else showNotice(error.message, 'error', true);
  } finally {
    button.classList.remove('is-loading');
    busyActions.delete(button);
    if (latestStatus) renderStatus(latestStatus);
  }
  await loadStatus(true);
  if (managementOpen) await loadFailures();
  await loadLogs();
}

adminCenter = mountAdminCenter({fetchJson,showNotice});
elements.close.addEventListener('click', closeManagement);
elements.refresh.addEventListener('click', async () => {
  adminCenter?.refresh();
  await loadStatus(true);
  if (managementOpen) await loadFailures();
  await loadLogs();
});
elements.sync.addEventListener('click', () => runAction(elements.sync, '/api/management/sync', 'Solicitud registrada. Consulta el último éxito para confirmar la sincronización.'));
elements.retryFailed.addEventListener('click', () => runAction(elements.retryFailed, '/api/management/retry-failed', 'Las canciones fallidas se han devuelto a la cola.'));
elements.recover.addEventListener('click', () => runAction(elements.recover, '/api/management/recover-queue', 'Las descargas pendientes se han devuelto a la cola.'));
elements.failureList.addEventListener('click', (event) => {
  const button = event.target.closest('[data-track-id]');
  if (!button) return;
  runAction(button, `/api/management/retry-track/${encodeURIComponent(button.dataset.trackId)}`, 'Canción devuelta a la cola.');
});
elements.logsDetails.addEventListener('toggle', loadLogs);
window.addEventListener('hashchange', () => {
  if (location.hash === '#management' && !managementOpen) openManagement();
  if (location.hash !== '#management' && managementOpen) closeManagement();
});

const spotifyResult = new URLSearchParams(location.search).get('spotify');
if (spotifyResult || location.hash === '#management') {
  openManagement();
  if (spotifyResult === 'connected') showNotice('Spotify se ha conectado correctamente.');
  if (spotifyResult === 'error') {
    const message = new URLSearchParams(location.search).get('message') || 'No se pudo conectar Spotify.';
    showNotice(message, 'error', true);
  }
}

let backgroundPollTick = 0;
setInterval(() => {
  backgroundPollTick += 1;
  if (document.visibilityState === 'visible' && (managementOpen || backgroundPollTick % 2 === 0)) {
    loadStatus(managementOpen);
  }
  if (!document.hidden && managementOpen && elements.logsDetails.open) loadLogs();
}, 30_000);
