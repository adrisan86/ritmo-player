const link = document.createElement('link');
link.rel = 'stylesheet'; link.href = '/settings.css?v=20261020-perf-1'; document.head.append(link);
const shell = document.querySelector('.management-shell');
const panel = document.createElement('form');
panel.className = 'management-section pi-settings';
panel.innerHTML = `<h3>Ajustes compartidos</h3><p>Guardados en el servidor y compartidos por web y Android.</p>
<fieldset><legend>Cuenta y sincronización</legend><label><input name="syncEnabled" type="checkbox"> Sincronización automática</label><label>Intervalo (minutos)<input name="syncIntervalMinutes" type="number" min="5" max="1440" required></label><details><summary>Listas seleccionadas</summary><p>Sin selección se incluyen todas las listas. Esta preferencia no modifica Spotify.</p><div data-playlists></div></details></fieldset>
<fieldset><legend>Biblioteca</legend><label>Orden<select name="sortOrder"><option value="spotify">Spotify</option><option value="title">Título</option><option value="artist">Artista</option></select></label><p>La biblioteca muestra una sola canción por título y artista; las versiones siguen disponibles en el menú de cada canción.</p></fieldset>
<fieldset><legend>Reproducción</legend><label><input name="autoSkip" type="checkbox"> Saltar canciones con error de audio</label><label>Máximo de saltos consecutivos<input name="autoSkipLimit" type="number" min="1" max="20" required></label><small>Los errores de conexión detienen la reproducción para volver a intentar.</small></fieldset>
<fieldset><legend>Descargas de este dispositivo</legend><p>Las canciones offline y su almacenamiento pertenecen a este dispositivo.</p><button type="button" data-offline>Mostrar canciones offline</button><output data-storage aria-live="polite"></output></fieldset>
<fieldset><legend>Apariencia</legend><label>Tema<select name="theme"><option value="system">Sistema</option><option value="dark">Oscuro</option><option value="light">Claro</option></select></label></fieldset>
<fieldset><legend>Diagnóstico</legend><p data-diagnostic>Comprobando servidor…</p></fieldset>
<div class="pi-settings-actions"><button type="submit" class="pill-button">Guardar ajustes</button><button type="button" data-reload class="pill-button secondary">Recargar</button><output data-save-state role="status" aria-live="polite"></output></div>`;
shell.insertBefore(panel, shell.querySelector('.management-status-grid'));
const output = panel.querySelector('[data-save-state]');
let current = null;
let dirty = false;
let playlistState = [];
async function request(options) {
  const response = await fetch('/api/settings', {cache: 'no-store', signal: AbortSignal.timeout(15_000), ...options});
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body.settings || body;
}
function publish(settings) {
  window.piMusicSettings = settings;
  window.dispatchEvent(new CustomEvent('pi-settings-changed', {detail: settings}));
}
function playlists() {
  const host = panel.querySelector('[data-playlists]'); host.replaceChildren();
  for (const list of playlistState) {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox'; input.name = 'selectedPlaylistIds'; input.value = String(list.id);
    input.checked = (current?.selectedPlaylistIds || []).includes(String(list.id));
    label.append(input, document.createTextNode(list.name || 'Lista')); host.append(label);
  }
  if (!playlistState.length) host.textContent = 'Las listas aparecerán cuando el servidor tenga una copia disponible.';
}
function fill(settings, broadcast = true) {
  current = settings;
  for (const [key, value] of Object.entries(settings)) {
    const field = panel.elements.namedItem(key);
    if (!field || key === 'selectedPlaylistIds') continue;
    if (field.type === 'checkbox') field.checked = Boolean(value); else field.value = value;
  }
  playlists(); dirty = false; if (broadcast) publish(settings);
}
async function load() {
  output.textContent = 'Cargando…';
  try { fill(await request()); output.textContent = 'Ajustes cargados'; }
  catch (error) { output.textContent = `Error: ${error.message}`; }
}
panel.addEventListener('input', () => {dirty = true; output.textContent = 'Cambios sin guardar';});
panel.addEventListener('submit', async (event) => {
  event.preventDefault(); if (!panel.reportValidity()) return;
  const button = panel.querySelector('[type=submit]'); button.disabled = true; output.textContent = 'Guardando…';
  const settings = {};
  for (const name of ['theme', 'sortOrder']) settings[name] = panel.elements[name].value;
  for (const name of ['autoSkip', 'syncEnabled']) settings[name] = panel.elements[name].checked;
  settings.hideDuplicates=true;
  for (const name of ['autoSkipLimit', 'syncIntervalMinutes']) settings[name] = Number(panel.elements[name].value);
  settings.selectedPlaylistIds = playlistState.length ? [...panel.querySelectorAll('[name=selectedPlaylistIds]:checked')].map(input => input.value) : current?.selectedPlaylistIds || [];
  try { fill(await request({method: 'PUT', headers: {'content-type':'application/json', 'x-pi-music-action':'1'}, body:JSON.stringify(settings)})); output.textContent = 'Guardado en el servidor'; }
  catch (error) { output.textContent = `No se guardó: ${error.message}`; }
  finally { button.disabled = false; }
});
panel.querySelector('[data-reload]').addEventListener('click', load);
panel.querySelector('[data-offline]').addEventListener('click', () => { document.querySelector('#managementCloseButton').click(); const offline = document.querySelector('#offlineOnlyButton'); if (offline && offline.getAttribute('aria-pressed') !== 'true') offline.click(); });
export function updateSettingsStatus(state) {
  panel.querySelector('[data-diagnostic]').textContent = `Servidor ${state.backend?.online ? 'disponible' : 'sin conexión al motor'} · ${Number(state.player?.uniqueTotal ?? state.player?.total ?? 0).toLocaleString('es-ES')} canciones únicas`;
  const next = (state.playlists || []).filter(list => list.id != null).map(({ id, name }) => ({ id, name }));
  if (JSON.stringify(next) !== JSON.stringify(playlistState)) {
    playlistState = next;
    if (!dirty) playlists();
  }
}
if (navigator.storage?.estimate) navigator.storage.estimate().then(info => { panel.querySelector('[data-storage]').textContent = `Caché de este navegador: ${(Number(info.usage || 0)/1048576).toFixed(1)} MB · cuota ${(Number(info.quota || 0)/1048576).toFixed(0)} MB`; }).catch(() => {});
if (window.piMusicSettings) { fill(window.piMusicSettings, false); output.textContent = 'Ajustes cargados'; }
else load();

window.addEventListener('pi-settings-changed', event => { if (!dirty && JSON.stringify(current) !== JSON.stringify(event.detail)) fill(event.detail, false); });
