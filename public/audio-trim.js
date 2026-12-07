// The preview always uses the untouched source and its original time axis.
export function originalTime(track, position) { return (Number(track?.trimStart) || 0) + (Number(position) || 0); }
export function playbackTime(track, position) { return Math.max(0, (Number(position) || 0) - (Number(track?.trimStart) || 0)); }

export async function openAudioTrim(track, { pause, refresh, notify }) {
  const sheet = document.querySelector('#audioTrimSheet');
  if (sheet.open) return;
  const get = id => sheet.querySelector('#' + id);
  const audio = get('trimPreview'), start = get('trimStart'), end = get('trimEnd');
  const startRange = get('trimStartRange'), endRange = get('trimEndRange');
  const status = get('trimStatus'), result = get('trimDuration'), save = get('trimSave');
  const detect = get('trimDetect'), restore = get('trimRestore'), preview = get('trimPlay');
  const close = get('trimClose'), position = get('trimPosition');
  const focus = document.activeElement;
  let info = null, busy = true, selection = false, disposed = false;
  const url = '/api/tracks/' + encodeURIComponent(track.id) + '/trim';
  const fetchJson = async (path, body) => {
    const response = await fetch(path, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pi-music-action': '1' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(150000),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'No se pudo completar la edición.');
    return response.json();
  };
  const time = value => { const n = Math.max(0, Number(value) || 0); return Math.floor(n / 60) + ':' + (n % 60).toFixed(1).padStart(4, '0'); };
  const valid = () => info && Number.isFinite(start.valueAsNumber) && Number.isFinite(end.valueAsNumber) &&
    start.valueAsNumber >= 0 && end.valueAsNumber <= info.originalDuration && end.valueAsNumber - start.valueAsNumber >= 1;
  function update() {
    startRange.value = start.value; endRange.value = end.value;
    result.textContent = valid() ? 'Duración resultante: ' + time(end.valueAsNumber - start.valueAsNumber) +
      ' · se eliminan ' + time(start.valueAsNumber + info.originalDuration - end.valueAsNumber) : 'Conserva al menos un segundo de audio.';
    save.disabled = busy || !valid(); preview.disabled = busy || !valid();
    detect.disabled = busy; restore.disabled = busy || !info?.edited;
    for (const control of [start,end,startRange,endRange,get('trimMarkStart'),get('trimMarkEnd')]) control.disabled = busy;
    close.disabled = busy && Boolean(info);
  }
  function bounds(a,b) { start.value = String(a); end.value = String(b); update(); }
  function change() { selection = false; audio.pause(); update(); }
  start.oninput = end.oninput = change;
  startRange.oninput = () => { start.value = startRange.value; change(); };
  endRange.oninput = () => { end.value = endRange.value; change(); };
  get('trimMarkStart').onclick = () => { start.value = String(Math.round(audio.currentTime * 100) / 100); change(); };
  get('trimMarkEnd').onclick = () => { end.value = String(Math.min(info.originalDuration, Math.round(audio.currentTime * 100) / 100)); change(); };
  audio.ontimeupdate = () => {
    position.textContent = 'Posición original: ' + time(audio.currentTime);
    if (selection && audio.currentTime >= Number(end.value)) { audio.pause(); selection = false; }
  };
  audio.onplay = () => { preview.textContent = 'Pausar preescucha'; };
  audio.onpause = () => { preview.textContent = 'Escuchar selección'; };
  audio.onended = () => { selection = false; };
  preview.onclick = () => {
    if (!audio.paused) { audio.pause(); selection = false; return; }
    if (!valid()) return;
    selection = true; audio.currentTime = Number(start.value);
    audio.play().catch(() => { selection = false; status.textContent = 'No se pudo reproducir la preescucha.'; });
  };
  detect.onclick = async () => {
    busy = true; selection = false; audio.pause(); update(); status.textContent = 'Analizando silencios del original…';
    try { const suggested = await fetchJson(url + '/detect', {}); bounds(suggested.start, suggested.end); status.textContent = 'Propuesta de recorte. Escúchala antes de guardar.'; }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; update(); }
  };
  async function commit(reset = false) {
    if (busy || (!reset && !valid())) return;
    busy = true; audio.pause(); selection = false; update(); status.textContent = reset ? 'Restaurando original…' : 'Generando audio recortado…';
    try {
      await fetchJson(url, { start: reset ? 0 : start.valueAsNumber, end: reset ? info.originalDuration : end.valueAsNumber });
      try { await refresh(); } catch { notify('Guardado. Actualiza la biblioteca para verlo.'); sheet.close(); return; }
      sheet.close(); notify(reset ? 'Audio original restaurado' : 'Recorte guardado');
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; update(); }
  }
  save.onclick = () => commit();
  restore.onclick = () => commit(true);
  close.onclick = () => { if (!busy || !info) sheet.close(); };
  sheet.oncancel = event => { if (busy && info) event.preventDefault(); };
  sheet.onclose = () => {
    disposed = true; selection = false; audio.pause(); audio.removeAttribute('src'); audio.load();
    focus?.focus({ preventScroll: true });
  };
  pause(); status.textContent = 'Cargando audio original…'; result.textContent = ''; position.textContent = '';
  get('trimSong').textContent = track.title + ' · ' + track.artist;
  update(); sheet.showModal();
  try {
    info = await fetchJson(url);
    if (disposed) return;
    if (!(info.originalDuration >= 1 && info.originalDuration <= 7200)) throw new Error('Esta pista no admite recorte.');
    for (const input of [start,end,startRange,endRange]) input.max = String(info.originalDuration);
    bounds(info.start, info.end);
    audio.src = '/api/tracks/' + encodeURIComponent(track.id) + '/stream?original=1';
    status.textContent = 'El original y sus letras se conservan. Puedes restaurarlo cuando quieras.';
  } catch (error) { if (!disposed) status.textContent = error.message; }
  finally { if (!disposed) { busy = false; update(); if (!info) { detect.disabled = restore.disabled = true; close.disabled = false; } } }
}
