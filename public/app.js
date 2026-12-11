import {compileSearch,searchRecord,rankedSearch} from './smart-search.js?v=1';
import { configureAudioSession, registerMediaActions, syncMediaState, nextQueueIndex, boundedSeek, normalizeCrossfade, planCrossfade, crossfadeStartOffset, useNativeLockScreen, updateLockScreenMetadata, boundedMediaPlay } from './pwa-media.js?v=7';

import { buildCatalog, artistNames, artistKey, albumKey, catalogMatches, searchKey, sortGroups, sortCatalogTracks, resolveCatalogGroup } from './catalog.js?v=2';

import { songKey, preferredVersion, versionKind, versionQuality, countUniqueSongs, groupUniqueTracks } from './song-versions.js?v=5';
import { openAudioTrim, originalTime, playbackTime } from './audio-trim.js?v=1';
import { validSound, soundEnabled, soundUrl, createSoundReadiness, createSleepTimer, initSoundPanel, initYoutubePanel } from './sound-controls.js?v=5';
import { initQualityPanel } from './audio-quality.js?v=3';

import { projectPlaylists, orderedPlaylistNames } from './playlist-model.js?v=4';
import { initPlaylistEditor } from './playlist-editor.js?v=3';

// Keep legacy home-screen installs on the dedicated launch path without reloading.
// Do not move an offline client before the new route can be served.
try {
  if (navigator.onLine && location.pathname === '/' && (navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches)) {
    history.replaceState(history.state, '', '/pi-music/' + location.search + location.hash);
  }
} catch {}

const soundReadiness=createSoundReadiness();
let catalog = buildCatalog([]);
let lockScreenMode='auto';
try {const mode=localStorage.getItem('pi-music-lockscreen-v1');if(['auto','native','rich'].includes(mode))lockScreenMode=mode;}catch{}
function nativeLockScreen(){return useNativeLockScreen(navigator,window.matchMedia?.('(display-mode: standalone)').matches,lockScreenMode);}
let catalogSorts = {};
try { const saved = JSON.parse(localStorage.getItem('pi-music-catalog-sorts') || '{}'); if (saved && typeof saved === 'object' && !Array.isArray(saved)) catalogSorts = saved; } catch {}
let crossfadeSeconds = 0;
try { crossfadeSeconds = normalizeCrossfade(localStorage.getItem('pi-music-crossfade')); } catch {}
let activeCrossfade = null;
let prefetchedCrossfade = '';
let playbackGeneration = 0;
let pendingNetworkRetry = null;
let pendingSeek = null;
let lastMediaUpdate = 0;
let resumeAttempt = 0;
let resumeWatchdog = null;
let lastMetadataSignature = null;
const playbackSessionKey = 'pi-music-playback-session-v1';
let playbackSessionRestored = false;
let playbackPageLeaving = false;
let lastPlaybackCheckpoint = 0;
function readPlaybackSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(playbackSessionKey) || 'null');
    return saved && typeof saved.currentId === 'string' && Array.isArray(saved.queueIds)
      && Number.isFinite(saved.savedAt) && Date.now() - saved.savedAt < 86400000 ? saved : null;
  } catch { return null; }
}
const initialPlaybackSession = readPlaybackSession();

const usageKey = 'pi-music-playlist-usage';
const lyricsStorageKey = 'pi-music-lyrics-cache-v2';
const lyricsStorageLimit = 40;
const lyricsPositiveTtlMs = 90 * 24 * 60 * 60 * 1000;
const lyricsNegativeTtlMs = 24 * 60 * 60 * 1000;
let lyricsPrefetchTimer = null;
let visibleLyricsPrefetchTimer = null;
let loadedLibraryRevision = null;
let libraryLoadGeneration = 0;
function storedOfflineIds() {
  try { const ids = JSON.parse(localStorage.getItem('pi-music-offline-ids') || '[]'); return Array.isArray(ids) ? ids : []; }
  catch { return []; }
}
const lyricsBackgroundModes = ['album', 'green', 'dark'];
const lrcTimestampPattern = /\[(-?)(\d{1,3}):(\d{2}(?:[.:]\d{1,3})?)\]/g;

const state = {
  settings: { hideDuplicates: true, sortOrder: "spotify", autoSkip: false, autoSkipLimit: 3 },
  trackPage: 0,
  tracks: [],
  filtered: [],
  playlists: [],
  playlistEdits: {lists:[],order:[]},
  queue: [],
  current: null,
  playbackWanted: false,
  activeSoundUrl: null,
  soundProfile: null,
  sleepTimer: null,
  audioInterruption: null,
  queueIndex: -1,
  shuffleHistory: [],
  shuffleHistoryIndex: -1,
  view: 'playlists',
  selectedPlaylist: '',
  playlistSort: localStorage.getItem('pi-music-playlist-sort') || 'spotify',
  shuffle: localStorage.getItem('pi-music-shuffle') === 'true',
  repeat: localStorage.getItem('pi-music-repeat') || 'off',
  offlineOnly: localStorage.getItem('pi-music-offline-only') === 'true',
  offlineIds: new Set(storedOfflineIds()),
  offlineBusy: new Set(),
  bulkBusy: false,
  lyrics: new Map(),
  lyricsTrackId: '',
  lyricLineElements: [],
  activeLyricIndex: -1,
  lyricsFollowPausedUntil: 0,
  lyricsFollowAnimationId: null,
  lyricsSwipeStart: null,
  lyricsSwipeTriggeredUntil: 0,
  nowPlayingOpen: false,
  lyricsFullscreen: false,
  // Foreign songs open bilingual by default. Spanish lyrics are skipped by the
  // server, so they remain cleanly in their original language.
  showTranslations: true,
  lyricsBackground: localStorage.getItem('pi-music-lyrics-background') || 'album',
  lyricsEditorLineIndex: 0,
  lyricsEditorMode: 'sync',
  lyricsEditorTrackId: null,
  lyricsOffsetBase: '',
  lyricsOffsetSeconds: 0,
  lyricsSyncSaving: false,
  lyricsSyncSaved: false,
};

const elements = {
  audio: document.querySelector('#audio'),
  trackList: document.querySelector('#trackList'),
  playlistGrid: document.querySelector('#playlistGrid'),
  emptyState: document.querySelector('#emptyState'),
  search: document.querySelector('#searchInput'),
  offlineOnly: document.querySelector('#offlineOnlyButton'),
  summary: document.querySelector('#librarySummary'),
  viewEyebrow: document.querySelector('#viewEyebrow'),
  viewTitle: document.querySelector('#viewTitle'),
  back: document.querySelector('#backButton'),
  playlistSort: document.querySelector('#playlistSort'),
  playlistsTab: document.querySelector('#playlistsTab'),
  songsTab: document.querySelector('#songsTab'),
  rescan: document.querySelector('#rescanButton'),
  shuffleAll: document.querySelector('#shuffleAllButton'),
  playerCover: document.querySelector('#playerCover'),
  playerTitle: document.querySelector('#playerTitle'),
  playerArtist: document.querySelector('#playerArtist'),
  play: document.querySelector('#playButton'),
  previous: document.querySelector('#previousButton'),
  next: document.querySelector('#nextButton'),
  shuffle: document.querySelector('#shuffleButton'),
  repeat: document.querySelector('#repeatButton'),
  player: document.querySelector('#player'),
  seek: document.querySelector('#seek'),
  elapsed: document.querySelector('#elapsed'),
  duration: document.querySelector('#duration'),
  queueList: document.querySelector('#queueList'),
  clearQueue: document.querySelector('#clearQueueButton'),
  queueToggle: document.querySelector('#queueToggleButton'),
  queuePanel: document.querySelector('#queuePanel'),
  queueBackdrop: document.querySelector('#queueBackdrop'),
  queueClose: document.querySelector('#queueCloseButton'),
  nowPlayingView: document.querySelector('#nowPlayingView'),
  nowPlayingScroller: document.querySelector('#nowPlayingScroller'),
  nowPlayingClose: document.querySelector('#nowPlayingCloseButton'),
  miniPlayerOpen: document.querySelector('#miniPlayerOpenButton'),
  miniNext: document.querySelector('#miniNextButton'),
  miniProgress: document.querySelector('#miniProgress'),
  fullCover: document.querySelector('#fullCover'),
  fullTitle: document.querySelector('#fullTitle'),
  fullArtist: document.querySelector('#fullArtist'),
  fullAlbum: document.querySelector('#fullAlbum'),
  fullPlaylist: document.querySelector('#fullPlaylist'),
  fullPlay: document.querySelector('#fullPlayButton'),
  lyricsFullscreenTitle: document.querySelector('#lyricsFullscreenTitle'),
  lyricsFullscreenArtist: document.querySelector('#lyricsFullscreenArtist'),
  lyricsFullscreenPlay: document.querySelector('#lyricsFullscreenPlayButton'),
  lyricsFullscreenPrevious: document.querySelector('#lyricsFullscreenPreviousButton'),
  lyricsFullscreenNext: document.querySelector('#lyricsFullscreenNextButton'),
  lyricsContent: document.querySelector('#lyricsContent'),
  lyricsSource: document.querySelector('#lyricsSource'),
  lyricsCard: document.querySelector('.lyrics-card'),
  lyricsFullscreen: document.querySelector('#lyricsFullscreenButton'),
  lyricsMenuButton: document.querySelector('#lyricsMenuButton'),
  lyricsMenu: document.querySelector('#lyricsMenu'),
  lyricsMenuTranslation: document.querySelector('#lyricsMenuTranslationButton'),
  lyricsMenuEdit: document.querySelector('#lyricsMenuEditButton'),
  lyricsMenuVersions: document.querySelector('#lyricsMenuVersionsButton'),
  lyricsMenuFollow: document.querySelector('#lyricsMenuFollowButton'),
  lyricsBackgroundSwatches: document.querySelectorAll('[data-lyrics-background]'),
  lyricsEditorBackdrop: document.querySelector('#lyricsEditorBackdrop'),
  lyricsEditorClose: document.querySelector('#lyricsEditorCloseButton'),
  lyricsEditorCancel: document.querySelector('#lyricsEditorCancelButton'),
  lyricsEditorTrack: document.querySelector('#lyricsEditorTrack'),
  lyricsEditorHelp: document.querySelector('#lyricsEditorHelp'),
  lyricsTextTab: document.querySelector('#lyricsTextTab'),
  lyricsSyncTab: document.querySelector('#lyricsSyncTab'),
  lyricsTextPanel: document.querySelector('#lyricsTextPanel'),
  lyricsSyncPanel: document.querySelector('#lyricsSyncPanel'),
  lyricsEditorText: document.querySelector('#lyricsEditorText'),
  lyricsEditorStatus: document.querySelector('#lyricsEditorStatus'),
  lyricsEditorPlay: document.querySelector('#lyricsEditorPlayButton'),
  lyricsShiftBack: document.querySelector('#lyricsShiftBackButton'),
  lyricsShiftForward: document.querySelector('#lyricsShiftForwardButton'),
  lyricsMark: document.querySelector('#lyricsMarkButton'),
  lyricsUndo: document.querySelector('#lyricsUndoButton'),
  lyricsResetSync: document.querySelector('#lyricsResetSyncButton'),
  lyricsSyncClock: document.querySelector('#lyricsSyncClock'),
  lyricsSyncProgress: document.querySelector('#lyricsSyncProgress'),
  lyricsSyncProgressFill: document.querySelector('#lyricsSyncProgressFill'),
  lyricsSyncPrevious: document.querySelector('#lyricsSyncPrevious'),
  lyricsSyncCurrent: document.querySelector('#lyricsSyncCurrent'),
  lyricsSyncNext: document.querySelector('#lyricsSyncNext'),
  lyricsAutomatic: document.querySelector('#lyricsAutomaticButton'),
  lyricsEditorSave: document.querySelector('#lyricsEditorSaveButton'),
};

function readUsage() {
  try {
    return JSON.parse(localStorage.getItem(usageKey) || '{}');
  } catch {
    return {};
  }
}

function writeUsage(usage) {
  localStorage.setItem(usageKey, JSON.stringify(usage));
}

function markPlaylistUsed(name) {
  const usage = readUsage();
  const current = usage[name] || { plays: 0, lastUsed: 0 };
  usage[name] = { plays: current.plays + 1, lastUsed: Date.now() };
  writeUsage(usage);
}

function playlistUsage(name) {
  return readUsage()[name] || { plays: 0, lastUsed: 0 };
}

function formatTime(value) {
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60).toString().padStart(2, '0');
  return minutes + ':' + seconds;
}

function fallbackCover(image) {
  image.onerror = () => {
    image.onerror = null;
    image.src = '/icon.svg';
  };
}

function showPlayer() {
  elements.player.hidden = false;
  document.body.classList.add('has-player');
}

function setNowPlayingVisible(open) {
  state.nowPlayingOpen = open;
  elements.nowPlayingView.hidden = !open;
  document.body.classList.toggle('has-now-playing', open);
  persistPlaybackSession();
  if (open) {
    elements.nowPlayingScroller.scrollTop = 0;
    syncActiveLyric(true);
    requestAnimationFrame(() => elements.nowPlayingClose.focus({ preventScroll: true }));
  } else {
    setLyricsMenu(false);
    setLyricsFullscreen(false);
  }
}

function openNowPlaying() {
  if (!state.current || state.nowPlayingOpen) return;
  history.replaceState({ ...(history.state || {}), piMusicLibrary: state.view, playlist: state.selectedPlaylist, search: elements.search.value }, '');
  history.pushState({ ...(history.state || {}), piMusicView: 'now-playing' }, '');
  setNowPlayingVisible(true);
}

function closeNowPlaying() {
  if (!state.nowPlayingOpen) return;
  if (history.state?.piMusicView === 'now-playing') history.back();
  else setNowPlayingVisible(false);
}

function setLyricsBackground(mode, persist = true) {
  const selected = lyricsBackgroundModes.includes(mode) ? mode : 'album';
  state.lyricsBackground = selected;
  elements.lyricsCard.classList.remove(...lyricsBackgroundModes.map((item) => `lyrics-bg-${item}`));
  elements.lyricsCard.classList.add(`lyrics-bg-${selected}`);
  elements.lyricsBackgroundSwatches.forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.lyricsBackground === selected));
  });
  if (persist) localStorage.setItem('pi-music-lyrics-background', selected);
}

function positionLyricsMenu() {
  const anchor = elements.lyricsMenuButton.getBoundingClientRect();
  const menuWidth = elements.lyricsMenu.offsetWidth || 238;
  const menuHeight = elements.lyricsMenu.offsetHeight || 150;
  const gap = 8;
  const margin = 8;
  const left = Math.min(
    window.innerWidth - menuWidth - margin,
    Math.max(margin, anchor.right - menuWidth),
  );
  const below = anchor.bottom + gap;
  const top = below + menuHeight <= window.innerHeight - margin
    ? below
    : Math.max(margin, anchor.top - menuHeight - gap);
  elements.lyricsMenu.style.left = `${Math.round(left)}px`;
  elements.lyricsMenu.style.top = `${Math.round(top)}px`;
}

function setLyricsMenu(open) {
  elements.lyricsMenu.hidden = !open;
  elements.lyricsMenuButton.setAttribute('aria-expanded', String(open));
  elements.lyricsMenuButton.classList.toggle('is-active', open);
  if (open) positionLyricsMenu();
  else { const settings = document.querySelector('#crossfadeSettings'); if (settings) settings.open = false; }
}

function setLyricsFullscreen(value) {
  state.lyricsFullscreen = Boolean(value);
  setLyricsMenu(false);
  elements.nowPlayingView.classList.toggle('lyrics-fullscreen', state.lyricsFullscreen);
  elements.lyricsFullscreen.setAttribute('aria-pressed', String(state.lyricsFullscreen));
  elements.lyricsFullscreen.setAttribute(
    'aria-label',
    state.lyricsFullscreen ? 'Salir de letra en pantalla completa' : 'Poner letra en pantalla completa',
  );
  state.activeLyricIndex = -1;
  requestAnimationFrame(() => syncActiveLyric(true));
}

function updateLyricsPalette() {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(elements.fullCover, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    let green = 0;
    let blue = 0;
    let weightTotal = 0;

    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] < 180) continue;
      const r = pixels[index];
      const g = pixels[index + 1];
      const b = pixels[index + 2];
      const maximum = Math.max(r, g, b);
      const minimum = Math.min(r, g, b);
      const brightness = (maximum + minimum) / 2;
      if (brightness < 24 || brightness > 235) continue;
      const weight = 1 + (maximum - minimum) / 80;
      red += r * weight;
      green += g * weight;
      blue += b * weight;
      weightTotal += weight;
    }

    if (!weightTotal) return;
    const color = [red, green, blue].map((value) => Math.round(value / weightTotal));
    const peak = Math.max(...color);
    const scale = peak > 150 ? 150 / peak : peak < 72 ? 72 / peak : 1;
    const album = color.map((value) => Math.max(18, Math.round(value * scale)));
    const dark = album.map((value) => Math.max(10, Math.round(value * 0.38)));
    elements.nowPlayingView.style.setProperty('--lyrics-rgb', album.join(', '));
    elements.nowPlayingView.style.setProperty('--lyrics-dark-rgb', dark.join(', '));
  } catch (error) {
    console.warn('Could not extract album colors', error);
  }
}

function updateNowPlayingDetails(track) {
  elements.fullCover.src = track.coverUrl;
  fallbackCover(elements.fullCover);
  elements.fullTitle.textContent = track.title;
  elements.fullArtist.textContent = track.artist;
  elements.fullArtist.title = 'Ver canciones de ' + track.artist;
  elements.lyricsFullscreenTitle.textContent = track.title;
  elements.lyricsFullscreenArtist.textContent = track.artist;
  elements.fullAlbum.textContent = track.album;
  elements.fullAlbum.title = `Ver canciones de ${track.album}`;
  elements.fullPlaylist.textContent = track.playlist;
  const versions = availableVersions(track);
  elements.lyricsMenuVersions.hidden = versions.length < 2;
  elements.lyricsMenuVersions.disabled = versions.length < 2;
  elements.lyricsMenuVersions.querySelector('span:last-child').textContent = versions.length > 1
    ? `Elegir otra versión (${versions.length})`
    : 'Elegir otra versión';
  elements.nowPlayingView.style.setProperty('--current-cover', `url("${track.coverUrl.replaceAll('"', '%22')}")`);
}

function lyricsSourceLabel(source, synced) {
  if (source === 'custom') return synced ? 'Editada · sincronizada' : 'Editada';
  if (source === 'local') return synced ? 'Local · sincronizada' : 'Local';
  if (source === 'embedded') return synced ? 'Archivo · sincronizada' : 'Archivo';
  if (source === 'lrclib') return synced ? 'Sincronizada' : 'LRCLIB';
  return '';
}

function renderLyrics(payload) {
  elements.lyricsContent.replaceChildren();
  elements.lyricsContent.scrollTop = 0;
  state.lyricLineElements = [];
  state.activeLyricIndex = -1;
  elements.lyricsContent.classList.toggle('is-synced', Boolean(payload?.synced));
  elements.lyricsSource.textContent = lyricsSourceLabel(payload?.source, payload?.synced);
  const translation = payload?.translation;
  elements.lyricsMenuTranslation.disabled = !payload?.available || Boolean(translation?.skipped);
  elements.lyricsMenuTranslation.querySelector('span:last-child').textContent = translation?.skipped
    ? 'Traducción: no hace falta (español)'
    : translation?.available
      ? `Traducción: ${state.showTranslations ? 'bilingüe' : 'solo original'}`
      : 'Traducción: preparar bilingüe';

  if (!payload?.available || !payload.lines?.length) {
    const empty = document.createElement('p');
    empty.className = 'lyrics-status';
    empty.textContent = 'No hemos encontrado letra para esta canción.';
    elements.lyricsContent.append(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const line of payload.lines) {
    const row = document.createElement('p');
    row.className = 'lyric-line';
    const original = document.createElement('span');
    original.className = 'lyric-original';
    original.textContent = line.text;
    row.append(original);
    const translated = translation?.lines?.[state.lyricLineElements.length];
    if (state.showTranslations && translation?.available && translated) {
      const translationLine = document.createElement('span');
      translationLine.className = 'lyric-translation';
      translationLine.lang = 'es';
      translationLine.textContent = translated;
      row.append(translationLine);
    }
    if (Number.isFinite(line.time)) {
      row.dataset.time = String(line.time);
      row.addEventListener('click', () => {
        if (Date.now() < state.lyricsSwipeTriggeredUntil) return;
        boundedSeek(elements.audio, playbackTime(state.current, line.time));
        requestPlayback();
      });
    }
    state.lyricLineElements.push(row);
    fragment.append(row);
  }
  elements.lyricsContent.append(fragment);
}

function formatLrcTimestamp(value) {
  const signed = Math.round(Number(value || 0) * 100);
  const centiseconds = Math.abs(signed);
  const minutes = Math.floor(centiseconds / 6000);
  const seconds = Math.floor((centiseconds % 6000) / 100);
  const fraction = centiseconds % 100;
  return `[${signed < 0 ? '-' : ''}${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(fraction).padStart(2, '0')}]`;
}

function lyricsPayloadToText(payload) {
  if (!payload?.lines?.length) return '';
  return payload.lines.map((line) => {
    const prefix = Number.isFinite(line.time) ? formatLrcTimestamp(line.time) : '';
    return prefix + line.text;
  }).join('\n');
}

function setLyricsEditorStatus(message, isError = false) {
  elements.lyricsEditorStatus.textContent = message;
  elements.lyricsEditorStatus.classList.toggle('is-error', isError);
}

function isEditableLyricLine(line) {
  if (!line.trim()) return false;
  return !/^\[(?:ar|al|ti|au|by|offset|re|ve|length):/i.test(line.trim());
}

function timeFromEditorLine(line) {
  const match = String(line || '').match(/\[(-?)(\d{1,3}):(\d{2}(?:[.:]\d{1,3})?)\]/);
  if (!match) return null;
  const time = (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(String(match[3]).replace(':', '.')));
  return Number.isFinite(time) ? time : null;
}

function editorPhrases() {
  return elements.lyricsEditorText.value.replace(/\r/g, '').split('\n').flatMap((line, lineIndex) => {
    if (!isEditableLyricLine(line)) return [];
    const text = line.replace(lrcTimestampPattern, '').trim();
    if (!text) return [];
    return [{ lineIndex, text, time: timeFromEditorLine(line) }];
  });
}

function formatPreciseTime(value) {
  const safe = Math.max(0, Number(value) || 0);
  return `${formatTime(safe)}.${String(Math.floor((safe % 1) * 100)).padStart(2, '0')}`;
}

function updateLyricsSyncClock() {
  elements.lyricsSyncClock.textContent = formatPreciseTime(originalTime(state.current, elements.audio.currentTime));
  if (!elements.lyricsEditorBackdrop.hidden && state.lyricsEditorMode === 'offset') renderOffsetPreview();
}

function shiftedLyricsText(text, delta) {
  const pattern = /\[(-?)(\d{1,3}):(\d{2}(?:[.:]\d{1,3})?)\]/g;
  const centiseconds = (sign,m,sec) => (sign === '-' ? -1 : 1)*Math.round((Number(m)*60+Number(sec.replace(':','.')))*100);
  const times = [...text.matchAll(pattern)].map(m => centiseconds(m[1],m[2],m[3]));
  if (!times.length || !Number.isFinite(delta)) return null;
  const offset = Math.round(delta*100);
  if (times.some(t => Math.abs(t+offset)>=6000000)) return null;
  return text.replace(pattern,(_,sign,m,sec)=>formatLrcTimestamp((centiseconds(sign,m,sec)+offset)/100));
}

function renderOffsetPreview() {
  const current = originalTime(state.current, elements.audio.currentTime);
  const phrases = editorPhrases().filter(p=>Number.isFinite(p.time));
  let index = -1;
  for (let i=0;i<phrases.length;i++) { if(phrases[i].time<=current) index=i; else break; }
  document.querySelector('#lyricsOffsetClock').textContent = formatPreciseTime(current);
  document.querySelector('#lyricsOffsetCurrent').textContent = phrases[index]?.text || 'Esperando la primera frase…';
  document.querySelector('#lyricsOffsetNext').textContent = phrases[index+1]?.text || '';
  const duration=elements.audio.duration;
  const seek=document.querySelector('#lyricsOffsetSeek');
  seek.disabled=!Number.isFinite(duration)||duration<=0;
  if(!seek.disabled) {seek.min=String(state.current?.trimStart || 0);seek.max=String(originalTime(state.current,duration));if(document.activeElement!==seek)seek.value=String(current);}
  document.querySelector('#lyricsOffsetPlay').textContent=elements.audio.paused?'▶ Reproducir':'Ⅱ Pausar';
  document.querySelector('#lyricsOffsetValue').textContent=(state.lyricsOffsetSeconds>0?'+':'')+state.lyricsOffsetSeconds.toLocaleString('es-ES',{minimumFractionDigits:1,maximumFractionDigits:2})+' s';
}

function applyLyricsOffset(delta) {
  if(state.lyricsSyncSaving || state.lyricsEditorTrackId!==state.current?.id) return;
  const next=Math.round(delta*100)/100;
  if(!Number.isFinite(next)||Math.abs(next)>120) {setLyricsEditorStatus('Introduce un desplazamiento entre −120 y +120 segundos.',true);return;}
  const shifted=shiftedLyricsText(state.lyricsOffsetBase,next);
  if(shifted===null) {setLyricsEditorStatus('No hay tiempos válidos que desplazar o el ajuste excede el rango permitido.',true);return;}
  elements.lyricsEditorText.value=shifted;
  state.lyricsOffsetSeconds=next;
  state.lyricsSyncSaved=false;
  document.querySelector('#lyricsOffsetInput').value=String(next);
  renderOffsetPreview();
  setLyricsEditorStatus(next===0?'Desplazamiento restablecido.':next>0?'Todas las frases aparecen más tarde.':'Todas las frases se adelantan; las anteriores al segundo 0 conservan su tiempo relativo.');
}

function renderGuidedSync() {
  const phrases = editorPhrases();
  const total = phrases.length;
  state.lyricsEditorLineIndex = Math.max(0, Math.min(state.lyricsEditorLineIndex, total));
  const index = state.lyricsEditorLineIndex;
  const complete = total > 0 && index >= total;
  const current = phrases[index];

  elements.lyricsSyncProgress.textContent = total === 0
    ? 'Sin frases'
    : complete ? `${total} de ${total} · completada` : `Frase ${index + 1} de ${total}`;
  elements.lyricsSyncProgressFill.style.transform = `scaleX(${total ? index / total : 0})`;
  elements.lyricsSyncPrevious.textContent = index > 0 ? phrases[index - 1].text : '';
  elements.lyricsSyncCurrent.textContent = current?.text || (complete
    ? 'Sincronización completa'
    : 'Añade una frase por línea en “Editar texto”.');
  elements.lyricsSyncNext.textContent = index + 1 < total ? phrases[index + 1].text : '';
  elements.lyricsMark.disabled = !current || state.lyricsSyncSaving;
  elements.lyricsUndo.disabled = index === 0 || state.lyricsSyncSaving;
  elements.lyricsMark.querySelector('strong').textContent = complete ? 'Sincronización completa' : 'Marcar esta frase';
  elements.lyricsMark.querySelector('span').textContent = complete
    ? state.lyricsSyncSaving ? 'Guardando…' : state.lyricsSyncSaved ? 'Guardada en tu biblioteca' : 'Pulsa Guardar sincronización'
    : 'Toca justo cuando empiece';
  updateLyricsSyncClock();
}

function setLyricsEditorMode(mode, resetPointer = true) {
  const selected = ['text','sync','offset'].includes(mode) ? mode : 'sync';
  if(selected==='offset' && state.lyricsEditorMode!=='offset'){state.lyricsOffsetBase=elements.lyricsEditorText.value;state.lyricsOffsetSeconds=0;document.querySelector('#lyricsOffsetInput').value='0';}
  state.lyricsEditorMode = selected;
  elements.lyricsTextPanel.hidden = selected !== 'text';
  elements.lyricsSyncPanel.hidden = selected !== 'sync';
  document.querySelector('#lyricsOffsetPanel').hidden=selected!=='offset';
  const offsetTab=document.querySelector('#lyricsOffsetTab');offsetTab.disabled=!editorPhrases().some(p=>Number.isFinite(p.time));offsetTab.classList.toggle('is-active',selected==='offset');offsetTab.setAttribute('aria-selected',String(selected==='offset'));
  elements.lyricsTextTab.classList.toggle('is-active', selected === 'text');
  elements.lyricsSyncTab.classList.toggle('is-active', selected === 'sync');
  elements.lyricsTextTab.setAttribute('aria-selected', String(selected === 'text'));
  elements.lyricsSyncTab.setAttribute('aria-selected', String(selected === 'sync'));
  elements.lyricsEditorHelp.textContent = selected === 'offset' ? 'Si la letra sale antes que la voz, pulsa + para retrasarla; si sale después, pulsa − para adelantarla.' : selected === 'sync'
    ? 'Dale a reproducir y toca el botón verde justo cuando empiece cada frase. Se guardará al completar la última.'
    : 'Corrige el texto directamente. Usa una frase por línea y vuelve a Sincronizar cuando esté listo.';
  elements.lyricsEditorSave.textContent = selected === 'offset' ? 'Guardar ajuste' : selected === 'sync' ? 'Guardar sincronización' : 'Guardar letra';
  if(selected==='offset')renderOffsetPreview();
  if (selected === 'sync') {
    if (resetPointer) state.lyricsEditorLineIndex = 0;
    renderGuidedSync();
  }
}

function openLyricsEditor() {
  if (!state.current) return;
  setLyricsMenu(false);
  const payload = state.lyrics.get(state.current.id);
  elements.lyricsEditorTrack.textContent = `${state.current.artist} · ${state.current.title}`;
  elements.lyricsEditorText.value = lyricsPayloadToText(payload);
  state.lyricsEditorTrackId=state.current.id;
  state.lyricsOffsetBase=elements.lyricsEditorText.value;
  state.lyricsOffsetSeconds=0;
  state.lyricsEditorMode='text';
  document.querySelector('#lyricsOffsetInput').value='0';
  document.querySelector('#lyricsOffsetTab').disabled=!payload?.synced;
  state.lyricsEditorLineIndex = 0;
  state.lyricsSyncSaved = false;
  setLyricsEditorStatus('Preparada para sincronizar frase a frase.');
  elements.lyricsEditorBackdrop.hidden = false;
  document.body.classList.add('has-lyrics-editor');
  setLyricsEditorMode(payload?.synced ? 'offset' : payload?.lines?.length ? 'sync' : 'text');
  if(payload?.synced)setLyricsEditorStatus('Ajusta toda la sincronización sin volver a marcar cada frase.');
}

function closeLyricsEditor() {
  state.lyricsEditorTrackId=null;
  elements.lyricsEditorBackdrop.hidden = true;
  document.body.classList.remove('has-lyrics-editor');
  elements.lyricsMenuButton.focus({ preventScroll: true });
}

async function markNextLyricLine() {
  if (state.lyricsSyncSaving) return;
  const phrases = editorPhrases();
  const phrase = phrases[state.lyricsEditorLineIndex];
  if (!phrase) {
    setLyricsEditorStatus('No quedan frases por marcar.');
    return;
  }
  const lines = elements.lyricsEditorText.value.replace(/\r/g, '').split('\n');
  const previous = phrases[state.lyricsEditorLineIndex - 1];
  const time = originalTime(state.current, elements.audio.currentTime);
  if (previous && Number.isFinite(previous.time) && time <= previous.time) {
    setLyricsEditorStatus('Esta frase debe empezar después de la anterior. Avanza un poco la canción.', true);
    return;
  }

  lines[phrase.lineIndex] = formatLrcTimestamp(time) + phrase.text;
  elements.lyricsEditorText.value = lines.join('\n');
  state.lyricsEditorLineIndex += 1;
  state.lyricsSyncSaved = false;
  renderGuidedSync();
  setLyricsEditorStatus(`Frase ${state.lyricsEditorLineIndex} marcada en ${formatPreciseTime(time)}.`);

  if (state.lyricsEditorLineIndex >= phrases.length) {
    setLyricsEditorStatus('Sincronización completa. Guardando…');
    await saveEditedLyrics({ closeOnSuccess: false, requireCompleteSync: true });
  }
}

function undoGuidedLyricMark() {
  if (state.lyricsEditorLineIndex <= 0 || state.lyricsSyncSaving) return;
  const phrases = editorPhrases();
  const target = phrases[state.lyricsEditorLineIndex - 1];
  if (!target) return;
  const rewindTo = Number.isFinite(target.time) ? playbackTime(state.current, target.time - 1.5) : elements.audio.currentTime;
  const lines = elements.lyricsEditorText.value.replace(/\r/g, '').split('\n');
  lines[target.lineIndex] = target.text;
  elements.lyricsEditorText.value = lines.join('\n');
  state.lyricsEditorLineIndex -= 1;
  state.lyricsSyncSaved = false;
  elements.audio.currentTime = rewindTo;
  renderGuidedSync();
  setLyricsEditorStatus(`Vuelve a marcar la frase ${state.lyricsEditorLineIndex + 1}.`);
}

function resetGuidedSync() {
  const phrases = editorPhrases();
  if (phrases.some((phrase) => Number.isFinite(phrase.time)) &&
      !window.confirm('¿Quitar todos los tiempos y empezar la sincronización desde cero?')) return;
  const lines = elements.lyricsEditorText.value.replace(/\r/g, '').split('\n');
  for (const phrase of phrases) lines[phrase.lineIndex] = phrase.text;
  elements.lyricsEditorText.value = lines.join('\n');
  state.lyricsEditorLineIndex = 0;
  state.lyricsSyncSaved = false;
  elements.audio.currentTime = 0;
  renderGuidedSync();
  setLyricsEditorStatus('Sincronización reiniciada. Pulsa reproducir y empieza por la primera frase.');
}

function shiftLyricsTiming(delta) {
  let changed = 0;
  elements.lyricsEditorText.value = elements.lyricsEditorText.value.replace(
    lrcTimestampPattern,
    (_match, sign, minutes, seconds) => {
      changed += 1;
      const time = (sign === '-' ? -1 : 1)*(Number(minutes) * 60 + Number(String(seconds).replace(':', '.'))) + delta;
      return formatLrcTimestamp(time);
    },
  );
  if (changed) state.lyricsSyncSaved = false;
  setLyricsEditorStatus(changed
    ? `Sincronización desplazada ${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)} s.`
    : 'Todavía no hay tiempos que desplazar.', !changed);
  if (state.lyricsEditorMode === 'sync') renderGuidedSync();
}

async function saveEditedLyrics({ closeOnSuccess = true, requireCompleteSync = state.lyricsEditorMode === 'sync' } = {}) {
  if (!state.current || state.lyricsSyncSaving || state.lyricsEditorTrackId!==state.current.id) return false;
  const trackId=state.current.id;
  const phrases = editorPhrases();
  const timed = phrases.filter((phrase) => Number.isFinite(phrase.time));
  if (!phrases.length) {
    setLyricsEditorStatus('Añade al menos una frase antes de guardar.', true);
    return false;
  }
  if ((requireCompleteSync || timed.length > 0) && timed.length !== phrases.length) {
    setLyricsEditorStatus(`Faltan ${phrases.length - timed.length} frases por sincronizar.`, true);
    return false;
  }
  if (timed.some((phrase, index) => index > 0 && phrase.time < timed[index - 1].time || (index > 0 && state.lyricsEditorMode !== 'offset' && phrase.time === timed[index - 1].time))) {
    setLyricsEditorStatus('Los tiempos deben avanzar frase a frase. Corrige o reinicia la sincronización.', true);
    return false;
  }

  state.lyricsSyncSaving = true;
  elements.lyricsEditorSave.disabled = true;
  renderGuidedSync();
  setLyricsEditorStatus('Guardando…');
  try {
    const response = await fetch(`/api/tracks/${trackId}/lyrics`, {
      method: 'PUT',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lyrics: elements.lyricsEditorText.value }),
    });
    if (!response.ok) throw new Error(`Letras HTTP ${response.status}`);
    const payload = await response.json();
    state.lyrics.set(trackId, payload);
    persistLyrics(trackId, payload);
    if(state.current?.id!==trackId || state.lyricsEditorTrackId!==trackId) return true;
    renderLyrics(payload);
    state.lyricsSyncSaved = true;
    if (closeOnSuccess) closeLyricsEditor();
    else setLyricsEditorStatus('Sincronización guardada permanentemente.');
    return true;
  } catch (error) {
    console.error('Lyrics save failed', error);
    setLyricsEditorStatus('No se pudo guardar la letra.', true);
    return false;
  } finally {
    state.lyricsSyncSaving = false;
    elements.lyricsEditorSave.disabled = false;
    if (state.lyricsEditorMode === 'sync') renderGuidedSync();
  }
}

async function restoreAutomaticLyrics() {
  if (!state.current || !window.confirm('¿Quitar tu edición y volver a buscar la letra automática?')) return;
  elements.lyricsAutomatic.disabled = true;
  setLyricsEditorStatus('Restaurando letra automática…');
  try {
    const response = await fetch(`/api/tracks/${state.current.id}/lyrics`, {
      method: 'DELETE',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`Letras HTTP ${response.status}`);
    const payload = await response.json();
    state.lyrics.set(state.current.id, payload);
    persistLyrics(state.current.id, payload);
    renderLyrics(payload);
    closeLyricsEditor();
  } catch (error) {
    console.error('Lyrics restore failed', error);
    setLyricsEditorStatus('No se pudo restaurar la letra automática.', true);
  } finally {
    elements.lyricsAutomatic.disabled = false;
  }
}

function syncLyricsEditorPlayButton() {
  elements.lyricsEditorPlay.textContent = elements.audio.paused ? '▶ Reproducir' : 'Ⅱ Pausar';
}

function readLyricsStorage() {
  try {
    return JSON.parse(localStorage.getItem(lyricsStorageKey) || '{}');
  } catch {
    return {};
  }
}

function lyricsEntryIsFresh(entry) {
  const ttl = entry?.payload?.available ? lyricsPositiveTtlMs : lyricsNegativeTtlMs;
  return entry?.payload && Number.isFinite(entry.savedAt) && Date.now() - entry.savedAt < ttl;
}

function hydrateLyricsCache() {
  const stored = readLyricsStorage();
  let changed = false;
  for (const [id, entry] of Object.entries(stored)) {
    if (lyricsEntryIsFresh(entry)) state.lyrics.set(id, entry.payload);
    else {
      delete stored[id];
      changed = true;
    }
  }
  if (changed) localStorage.setItem(lyricsStorageKey, JSON.stringify(stored));
}

function persistLyrics(id, payload) {
  try {
    const stored = readLyricsStorage();
    stored[id] = { savedAt: Date.now(), payload };
    const entries = Object.entries(stored).sort((left, right) => right[1].savedAt - left[1].savedAt);
    localStorage.setItem(lyricsStorageKey, JSON.stringify(Object.fromEntries(entries.slice(0, lyricsStorageLimit))));
  } catch (error) {
    console.warn('Lyrics browser cache is full', error);
  }
}

const lyricsRequests = new Map();
async function fetchLyrics(track, translate = false) {
  const existing = state.lyrics.get(track.id);
  if (existing && (!translate || existing.translation?.target === 'es')) return existing;
  const suffix = translate ? '?translate=es' : '';
  const key = track.id + suffix;
  if (lyricsRequests.has(key)) return lyricsRequests.get(key);
  const request = (async () => {
    const response = await fetch(`/api/tracks/${track.id}/lyrics${suffix}`, { cache: 'no-cache', signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Letras HTTP ${response.status}`);
    const payload = await response.json();
    state.lyrics.set(track.id, payload);
    persistLyrics(track.id, payload);
    return payload;
  })().finally(() => lyricsRequests.delete(key));
  lyricsRequests.set(key, request);
  return request;
}

function scheduleLyricsPrefetch() {
  clearTimeout(lyricsPrefetchTimer);
  const nextTracks = state.queue.slice(state.queueIndex + 1, state.queueIndex + 3)
    .filter((track) => !state.lyrics.has(track.id));
  if (!nextTracks.length) return;
  lyricsPrefetchTimer = setTimeout(async () => {
    for (const track of nextTracks) {
      if (document.hidden || !navigator.onLine || navigator.connection?.saveData) return;
      try {
        await fetchLyrics(track, true);
      } catch {
        // Prefetch is opportunistic; the foreground lookup will retry later.
      }
    }
  }, 1600);
}

function scheduleVisibleLyricsPrefetch(tracks) {
  clearTimeout(visibleLyricsPrefetchTimer);
  const pending = tracks
    .filter((track, index, all) => all.findIndex((item) => item.id === track.id) === index)
    .filter((track) => !state.lyrics.has(track.id))
    .slice(0, 4);
  if (!pending.length || navigator.connection?.saveData) return;

  visibleLyricsPrefetchTimer = setTimeout(async () => {
    for (let index = 0; index < pending.length; index += 2) {
      if (document.hidden) return;
      await Promise.allSettled(pending.slice(index, index + 2).map((track) => fetchLyrics(track, true)));
    }
  }, 700);
}

async function loadLyrics(track) {
  state.lyricsTrackId = track.id;
  elements.lyricsSource.textContent = '';
  elements.lyricsContent.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'lyrics-status is-loading';
  loading.textContent = 'Buscando letra…';
  elements.lyricsContent.append(loading);

  if (state.lyrics.has(track.id)) {
    const cached = state.lyrics.get(track.id);
    renderLyrics(cached);
    if (cached.available && !cached.translation?.target) {
      fetchLyrics(track, true).then((payload) => {
        if (state.lyricsTrackId === track.id) renderLyrics(payload);
      }).catch((error) => console.warn('Lyrics translation lookup failed', error));
    }
    scheduleLyricsPrefetch();
    return;
  }

  try {
    const payload = await fetchLyrics(track, true);
    if (state.lyricsTrackId === track.id) renderLyrics(payload);
    scheduleLyricsPrefetch();
  } catch (error) {
    console.warn('Lyrics lookup failed', error);
    if (state.lyricsTrackId !== track.id) return;
    renderLyrics({ available: false, source: 'error' });
  }
}

async function toggleLyricsTranslation() {
  const track = state.current;
  if (!track) return;
  const currentPayload = state.lyrics.get(track.id);
  if (currentPayload?.translation?.available) {
    state.showTranslations = !state.showTranslations;
    renderLyrics(currentPayload);
    return;
  }
  elements.lyricsMenuTranslation.disabled = true;
  elements.lyricsMenuTranslation.querySelector('span:last-child').textContent = 'Traducción: preparando…';
  try {
    const payload = await fetchLyrics(track, true);
    if (state.current?.id !== track.id || state.lyricsTrackId !== track.id) return;
    if (payload.translation?.available) {
      state.showTranslations = true;
      renderLyrics(payload);
    } else {
      state.showTranslations = false;
      renderLyrics(payload);
    }
  } catch (error) {
    console.warn('Lyrics translation failed', error);
    if (state.current?.id === track.id && state.lyricsTrackId === track.id) renderLyrics(currentPayload);
  }
}

function stopLyricsFollowAnimation() {
  if (state.lyricsFollowAnimationId !== null) {
    cancelAnimationFrame(state.lyricsFollowAnimationId);
    state.lyricsFollowAnimationId = null;
  }
}

function scrollLyricsTo(targetTop) {
  stopLyricsFollowAnimation();
  const container = elements.lyricsContent;
  const startTop = container.scrollTop;
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const destination = Math.min(maxTop, Math.max(0, targetTop));
  const distance = destination - startTop;
  if (Math.abs(distance) < 2) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    container.scrollTop = destination;
    return;
  }

  // A soft start and a long deceleration make the lyric glide into the centre
  // instead of jumping there at the next timestamp.
  const duration = Math.min(1450, Math.max(820, 700 + Math.abs(distance) * 0.42));
  const startedAt = performance.now();
  const step = (now) => {
    const progress = Math.min(1, (now - startedAt) / duration);
    const eased = progress < 0.5
      ? 16 * Math.pow(progress, 5)
      : 1 - Math.pow(-2 * progress + 2, 5) / 2;
    container.scrollTop = startTop + distance * eased;
    if (progress < 1) state.lyricsFollowAnimationId = requestAnimationFrame(step);
    else state.lyricsFollowAnimationId = null;
  };
  state.lyricsFollowAnimationId = requestAnimationFrame(step);
}

function syncActiveLyric(force = false) {
  if (!force && (document.hidden || !state.nowPlayingOpen)) return;
  const payload = state.current ? state.lyrics.get(state.current.id) : null;
  if (!payload?.synced || !state.lyricLineElements.length) return;
  const time = originalTime(state.current, elements.audio.currentTime) + 0.08;
  let active = -1;
  for (let index = 0; index < payload.lines.length; index += 1) {
    if (payload.lines[index].time > time) break;
    active = index;
  }
  if (active === state.activeLyricIndex && !force) return;
  const previous = state.activeLyricIndex;
  state.activeLyricIndex = active;
  if (force) state.lyricLineElements.forEach((line, index) => line.classList.toggle('is-active', index === active));
  else {
    state.lyricLineElements[previous]?.classList.toggle('is-active', false);
    state.lyricLineElements[active]?.classList.toggle('is-active', true);
  }
  if (active >= 0 && state.nowPlayingOpen && Date.now() >= state.lyricsFollowPausedUntil) {
    const line = state.lyricLineElements[active];
    const contentRect = elements.lyricsContent.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    const relativeTop = lineRect.top - contentRect.top;
    const safeTop = elements.lyricsContent.clientHeight * 0.28;
    const safeBottom = elements.lyricsContent.clientHeight * 0.72;
    if (relativeTop < safeTop || relativeTop + line.offsetHeight > safeBottom) {
      const lineMiddle = relativeTop + line.offsetHeight / 2;
      scrollLyricsTo(elements.lyricsContent.scrollTop + lineMiddle - elements.lyricsContent.clientHeight / 2);
    }
  }
}

function centerCurrentLyric() {
  state.lyricsFollowPausedUntil = 0;
  syncActiveLyric(true);
  setLyricsMenu(false);
}

function saveOfflineIds() {
  localStorage.setItem('pi-music-offline-ids', JSON.stringify([...state.offlineIds]));
}

function setOfflineOnly(value) {
  state.offlineOnly = value;
  localStorage.setItem('pi-music-offline-only', String(value));
  elements.offlineOnly.classList.toggle('is-active', value);
  elements.offlineOnly.setAttribute('aria-pressed', String(value));
  renderCurrentView();
}

function offlineButtonLabel(track) {
  if (state.offlineBusy.has(track.id)) return 'Guardando offline';
  if (state.offlineIds.has(track.id)) return 'Quitar offline';
  return 'Guardar offline';
}

function offlineButtonIcon(track) {
  if (state.offlineBusy.has(track.id)) return '↻';
  if (state.offlineIds.has(track.id)) return '✓';
  return '↓';
}

const searchIndex = new Map();
const versionIndex = new Map();
let dedupeCache = new WeakMap();
function rebuildLibraryIndices() {
  searchIndex.clear(); versionIndex.clear(); dedupeCache = new WeakMap();
  catalog = buildCatalog(state.tracks);
  for (const track of state.tracks) {
    searchIndex.set(track.id, searchRecord(track));
    const key = songKey(track);
    if (!key) continue;
    if (!versionIndex.has(key)) versionIndex.set(key, []);
    versionIndex.get(key).push(track);
  }
}
function filteredTracks(source) {
  const available=state.offlineOnly?source.filter(track=>state.offlineIds.has(track.id)):source;
  return rankedSearch(available,searchIndex,elements.search.value);
}

function buildPlaylists() {
  const grouped = projectPlaylists(state.tracks,state.playlistEdits);
  const usage = readUsage();
  const localNames=new Set((state.playlistEdits.lists||[]).filter(p=>p.local).map(p=>p.name));

  state.playlists = [...grouped.entries()]
    .map(([name, tracks]) => {
      const visibleTracks = deduplicateTracks(tracks);
      return {
        name,
        local:localNames.has(name),
        tracks: visibleTracks,
        rawTracks: tracks,
        count: visibleTracks.length,
        coverUrl: visibleTracks.find((track) => track.coverUrl)?.coverUrl || '/icon.svg',
        usage: usage[name] || { plays: 0, lastUsed: 0 },
      };
    })
    .sort((a, b) => {
      if (a.usage.plays !== b.usage.plays) return b.usage.plays - a.usage.plays;
      if (a.usage.lastUsed !== b.usage.lastUsed) return b.usage.lastUsed - a.usage.lastUsed;
      return a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
    });
  if(state.playlistEdits.order?.length){const byName=new Map(state.playlists.map(p=>[p.name,p]));state.playlists=orderedPlaylistNames(state.playlists.map(p=>p.name),state.playlistEdits).map(n=>byName.get(n));}
}

const directoryViews = ['artists', 'albums', 'artist-albums'];
const detailViews = ['playlist', 'artist', 'album', 'artist-albums'];
function collectionForView(view = state.view, id = state.selectedPlaylist) {
  if (view === 'artist' || view === 'artist-albums') return resolveCatalogGroup(catalog.artists,id);
  if (view === 'album') return resolveCatalogGroup(catalog.albums,id);
}
function sortOptions(view) {
  if (view === 'artists') return [['az','Nombre A–Z'],['za','Nombre Z–A'],['count','Más canciones']];
  if (view === 'albums' || view === 'artist-albums') return [['az','Álbum A–Z'],['za','Álbum Z–A'],['artist','Artista'],['year','Más recientes'],['count','Más canciones']];
  return [['default',view === 'album' ? 'Orden del álbum' : view === 'artist' ? 'Por álbum' : 'Preferencia general'],['title','Título'],['artist','Artista'],['album','Álbum'],['year','Más recientes']];
}
function currentCatalogSort(view = state.view) {
  const options = sortOptions(view);
  return options.some(([value]) => value === catalogSorts[view]) ? catalogSorts[view] : options[0][0];
}
function syncCatalogSort() {
  const select = document.querySelector('#catalogSort');
  select.hidden = state.view === 'playlists';
  select.replaceChildren(...sortOptions(state.view).map(([value,label]) => {
    const option = document.createElement('option'); option.value = value; option.textContent = label; return option;
  }));
  select.value = currentCatalogSort();
}
function setView(view, playlist = '', { restore = false, resetSearch = false } = {}) {
  if (!['playlists','songs','playlist','artists','artist','albums','album','artist-albums'].includes(view)) view = 'playlists';
  if (!restore && (state.view !== view || state.selectedPlaylist !== playlist)) {
    history.replaceState({ ...(history.state || {}), piMusicLibrary: state.view, playlist: state.selectedPlaylist, search: elements.search.value }, '');
    if (resetSearch) elements.search.value = '';
    history.pushState({ piMusicLibrary: view, playlist, search: elements.search.value, piMusicParent: true }, '');
  } else if (resetSearch) elements.search.value = '';
  state.trackPage = 0;
  state.view = view;
  state.selectedPlaylist = playlist;
  const tabs = {playlists: ['playlists','playlist'], songs: ['songs'], artists: ['artists','artist','artist-albums'], albums: ['albums','album']};
  for (const [tab,views] of Object.entries(tabs)) {
    const button = document.querySelector('#' + tab + 'Tab');
    const active = views.includes(view);
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed',String(active));
  }
  elements.back.hidden = !detailViews.includes(view);
  elements.playlistSort.hidden = true;
  elements.playlistSort.value = state.playlistSort;
  elements.search.placeholder = view === 'artists' ? 'Buscar artista' : (view === 'albums' || view === 'artist-albums') ? 'Buscar álbum o artista' : 'Buscar canción, artista o álbum';
  syncCatalogSort();
  renderCurrentView();
  if (state.current) showPlayer();
  persistPlaybackSession();
}

function openCatalogCollection(view, id) {
  if (state.nowPlayingOpen) {
    setNowPlayingVisible(false);
    elements.search.value = '';
    history.replaceState({piMusicLibrary:view,playlist:id,search:'',piMusicParent:history.state?.piMusicView === 'now-playing'},'');
    setView(view,id,{restore:true});
  } else setView(view,id,{resetSearch:true});
  window.scrollTo({top:0,behavior:'auto'});
}

function makeCatalogCard(group, type) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'playlist-card catalog-card catalog-' + type;
  const cover = document.createElement('img');
  cover.className = 'playlist-cover'; cover.src = group.coverUrl || '/icon.svg';
  cover.alt = ''; cover.loading = 'lazy'; cover.decoding = 'async'; fallbackCover(cover);
  const title = document.createElement('span'); title.className = 'playlist-title'; title.textContent = group.name;
  const meta = document.createElement('span'); meta.className = 'playlist-meta';
  meta.textContent = type === 'artist' ? group.count + ' canciones · ' + group.albumCount + ' álbumes'
    : [group.artist, group.year, group.count + ' canciones'].filter(Boolean).join(' · ');
  button.append(cover,title,meta);
  button.addEventListener('click',()=>openCatalogCollection(type,group.id));
  return button;
}
function catalogGroupList(view = state.view) {
  const artist = view === 'artist-albums' ? collectionForView() : null;
  const source = view === 'artists' ? [...catalog.artists.values()] : view === 'artist-albums'
    ? [...(artist?.albumIds || [])].map(id=>catalog.albums.get(id)).filter(Boolean)
    : [...catalog.albums.values()];
  const query = elements.search.value;
  return sortGroups(source.filter(group=>catalogMatches(group,query)).map(group=>{
    const tracks = state.offlineOnly ? group.tracks.filter(track=>state.offlineIds.has(track.id)) : group.tracks;
    const count = deduplicateTracks(tracks).length;
    return {...group,count,albumCount:group.albumIds ? (state.offlineOnly ? new Set(tracks.map(albumKey)).size : group.albumIds.size) : 0};
  }).filter(group=>group.count),currentCatalogSort(view));
}
function renderCatalogDirectory() {
  const type = state.view === 'artists' ? 'artist' : 'album';
  const groups = catalogGroupList();
  state.filtered = [];
  elements.trackList.replaceChildren(); elements.trackList.hidden = true;
  elements.playlistGrid.hidden = false;
  elements.viewEyebrow.textContent = 'BIBLIOTECA LOCAL';
  elements.viewTitle.textContent = state.view === 'artist-albums' ? 'Álbumes de ' + (collectionForView()?.name || 'artista') : type === 'artist' ? 'Artistas' : 'Álbumes';
  elements.emptyState.hidden = groups.length > 0;
  const size = 60;
  state.trackPage = Math.max(0,Math.min(state.trackPage,Math.max(0,Math.ceil(groups.length/size)-1)));
  const fragment = document.createDocumentFragment();
  for (const group of groups.slice(state.trackPage*size,(state.trackPage+1)*size)) fragment.append(makeCatalogCard(group,type));
  elements.playlistGrid.replaceChildren(fragment);
  const pager = document.querySelector('#trackPager');
  pager.hidden = groups.length <= size;
  pager.querySelector('span').textContent = (state.trackPage+1)+' / '+Math.max(1,Math.ceil(groups.length/size))+' · '+groups.length+' '+(type==='artist'?'artistas':'álbumes');
  pager.querySelector('[data-page=previous]').disabled = state.trackPage===0;
  pager.querySelector('[data-page=next]').disabled = (state.trackPage+1)*size>=groups.length;
}
function renderArtistAlbums() {
  const section = document.querySelector('#artistDiscography'), list = document.querySelector('#artistAlbumList');
  section.hidden = state.view !== 'artist'; list.replaceChildren();
  if (section.hidden) return;
  const artist = collectionForView();
  if (!artist) { section.hidden=true; return; }
  const groups = sortGroups([...artist.albumIds].map(id=>catalog.albums.get(id)).filter(Boolean).map(group=>({...group,count:deduplicateTracks(state.offlineOnly ? group.tracks.filter(t=>state.offlineIds.has(t.id)) : group.tracks).length})).filter(group=>group.count),'year');
  section.hidden = groups.length===0;
  for (const group of groups.slice(0,12)) list.append(makeCatalogCard(group,'album'));
  document.querySelector('#artistAlbumAll').hidden = groups.length <= 12;
}

function playlistMeta(playlist) {
  if (playlist.usage.plays > 0) return playlist.usage.plays + ' usos';
  return 'Playlist';
}

function renderPlaylists() {
  document.querySelector('#trackPager').hidden = true;
  elements.trackList.replaceChildren();
  elements.playlistGrid.replaceChildren();
  elements.playlistGrid.hidden = false;
  elements.trackList.hidden = true;
  elements.viewEyebrow.textContent = 'BIBLIOTECA LOCAL';
  elements.viewTitle.textContent = elements.search.value.trim() ? 'Playlists encontradas' : 'Playlists';

  const query = compileSearch(elements.search.value);
  const playlists = state.playlists.filter((playlist) => {
    if (state.offlineOnly && !playlist.rawTracks.some((track) => state.offlineIds.has(track.id))) return false;
    if (!query.active) return true;
    return query.score(searchRecord({title:playlist.name}))>=0 ||
      playlist.rawTracks.some(track => (!state.offlineOnly||state.offlineIds.has(track.id))&&query.score(searchIndex.get(track.id))>=0);
  });
  elements.emptyState.hidden = playlists.length > 0;

  const fragment = document.createDocumentFragment();
  for (const playlist of playlists) {
    const card = document.createElement('button');
    card.className = 'playlist-card';
    card.type = 'button';

    const cover = document.createElement('img');
    cover.className = 'playlist-cover';
    cover.src = playlist.coverUrl;
    cover.alt = '';
    cover.loading = 'lazy';
    cover.decoding = 'async';
    fallbackCover(cover);

    const title = document.createElement('span');
    title.className = 'playlist-title';
    title.textContent = playlist.name;

    const meta = document.createElement('span');
    meta.className = 'playlist-meta';
    meta.textContent = playlist.count + ' canciones · ' + playlistMeta(playlist);

    card.append(cover, title, meta);
    card.addEventListener('click', () => {
      markPlaylistUsed(playlist.name);
      buildPlaylists();
      setView('playlist', playlist.name);
    });
    fragment.append(card);
  }
  elements.playlistGrid.append(fragment);
}

function visibleTracksForCurrentView() {
  const order = currentCatalogSort();
  if (state.view === 'album' || state.view === 'artist') {
    const source = collectionForView()?.tracks || [];
    const tracks = deduplicateTracks(filteredTracks(source));
    if(elements.search.value.trim())return tracks;
    return sortCatalogTracks(tracks, order === 'default' ? (state.view === 'album' ? 'track' : 'album') : order);
  }
  if (state.view === 'playlist') {
    const tracks = deduplicateTracks(filteredTracks(state.playlists.find(p => p.name === state.selectedPlaylist)?.rawTracks || []));
    if(elements.search.value.trim())return tracks;
    if (order !== 'default') return sortCatalogTracks(tracks,order);
    const edit=state.playlistEdits.lists?.find(p=>p.name===state.selectedPlaylist);
    if(edit?.order?.length || edit?.local || edit?.added?.length) return tracks;
    if (state.playlistSort === 'alphabetical' || state.playlistSort === 'artist') {
      return tracks.sort((left, right) =>
        (state.playlistSort === 'artist' ? left.artist.localeCompare(right.artist, 'es', { sensitivity: 'base' }) : 0) ||
        left.title.localeCompare(right.title, 'es', { sensitivity: 'base' }) ||
        left.artist.localeCompare(right.artist, 'es', { sensitivity: 'base' }),
      );
    }
    return tracks.sort((left, right) => {
      const leftPosition = Number.isInteger(left.spotifyPosition) ? left.spotifyPosition : Number.MAX_SAFE_INTEGER;
      const rightPosition = Number.isInteger(right.spotifyPosition) ? right.spotifyPosition : Number.MAX_SAFE_INTEGER;
      return leftPosition - rightPosition ||
        left.title.localeCompare(right.title, 'es', { sensitivity: 'base' }) ||
        left.artist.localeCompare(right.artist, 'es', { sensitivity: 'base' });
    });
  }
  const tracks = deduplicateTracks(filteredTracks(state.tracks));
  if(elements.search.value.trim())return tracks;
    if (order !== 'default') return sortCatalogTracks(tracks,order);
  if (state.settings.sortOrder !== 'spotify') tracks.sort((a,b) => String(a[state.settings.sortOrder === 'artist' ? 'artist' : 'title']).localeCompare(String(b[state.settings.sortOrder === 'artist' ? 'artist' : 'title']), 'es'));
  return tracks;
}

function renderTracks() {
  elements.playlistGrid.replaceChildren();
  elements.playlistGrid.hidden = true;
  elements.trackList.hidden = false;

  state.filtered = visibleTracksForCurrentView();
  elements.emptyState.hidden = state.filtered.length > 0;
  elements.viewEyebrow.textContent = state.view === 'album' ? 'ÁLBUM' : state.view === 'artist' ? 'ARTISTA' : state.view === 'playlist' ? 'PLAYLIST' : 'BIBLIOTECA LOCAL';
  elements.viewTitle.textContent = ['artist','album'].includes(state.view)
    ? (collectionForView()?.name || 'Colección no disponible')
    : state.view === 'playlist' ? state.selectedPlaylist
    : (elements.search.value.trim() ? 'Resultados ('+state.filtered.length.toLocaleString('es-ES')+')' : 'Todas las canciones');

  const fragment = document.createDocumentFragment();
  const pageSize = 80;
  state.trackPage = Math.min(state.trackPage, Math.max(0, Math.ceil(state.filtered.length / pageSize) - 1));
  const pageTracks = state.filtered.slice(state.trackPage * pageSize, (state.trackPage + 1) * pageSize);
  for (const track of pageTracks) {
    const row = document.createElement('div');
    row.className = 'track-row' + (state.current && (state.current.id === track.id || (songKey(track) && songKey(track)===songKey(state.current))) ? ' is-current' : '');
    row.role = 'button';
    row.tabIndex = 0;
    row.dataset.id = track.id;
    row.dataset.songIdentity = songKey(track)||'id:'+track.id;

    const cover = document.createElement('img');
    cover.className = 'track-cover';
    cover.src = track.coverUrl;
    cover.alt = '';
    cover.loading = 'lazy';
    cover.decoding = 'async';
    fallbackCover(cover);

    const copy = document.createElement('span');
    copy.className = 'track-copy';
    const title = document.createElement('span');
    title.className = 'track-title';
    title.textContent = track.title;
    const subtitle = document.createElement('span');
    subtitle.className = 'track-subtitle';
    const artistLink = document.createElement('button');
    artistLink.type='button'; artistLink.className='track-collection-link'; artistLink.textContent=track.artist;
    artistLink.addEventListener('click',event=>{event.stopPropagation();openCatalogCollection('artist',artistKey(artistNames(track)[0]));});
    const separator = document.createElement('span'); separator.textContent=' · ';
    const albumLink = document.createElement('button');
    albumLink.type='button'; albumLink.className='track-collection-link'; albumLink.textContent=track.album;
    albumLink.addEventListener('click',event=>{event.stopPropagation();openCatalogCollection('album',albumKey(track));});
    subtitle.append(artistLink,separator,albumLink);
    copy.append(title, subtitle);

    const duration = document.createElement('span');
    duration.className = 'track-duration';
    duration.textContent = formatTime(track.duration);

    const actions = document.createElement('span');
    actions.className = 'track-actions';

    const playNow = trackAction('▶', 'Reproducir ahora', () => playTrack(track, state.filtered, { openDetails: true }));
    const playNext = trackAction('⏭', 'Poner siguiente', () => addNext(track));
    const addQueue = trackAction('☰', 'Añadir a la cola', () => addToQueue(track));
    const offline = trackAction(offlineButtonIcon(track), offlineButtonLabel(track), () => toggleOfflineTrack(track));
    offline.className = [
      'track-action',
      'offline-button',
      state.offlineIds.has(track.id) ? 'is-offline' : '',
      state.offlineBusy.has(track.id) ? 'is-busy' : '',
    ].filter(Boolean).join(' ');

    const hide = trackAction('⊖', 'Ocultar de la biblioteca (reversible)', async () => {
      try { const response = await fetch('/api/library/exclusions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pi-music-action': '1' }, body: JSON.stringify({ ids: [track.id], excluded: true }) }); if (!response.ok) throw new Error('No se pudo ocultar'); window.dispatchEvent(new CustomEvent('pi-library-changed')); } catch (error) { showPlaybackError(error.message); }
    });
    hide.classList.add('track-hide');
    actions.append(playNow, playNext, addQueue, offline, hide, trackAction('✂', 'Recortar audio', () => editTrackAudio(track)));
    const more = trackAction('⋯', 'Más opciones de ' + track.title, () => openTrackActions(track, { playNow, playNext, addQueue, offline, hide }));
    more.classList.add('track-more');
    more.setAttribute('aria-haspopup', 'dialog');
    actions.append(more);
    const coverButton=document.createElement('button');coverButton.type='button';coverButton.className='track-cover-button';
    coverButton.title='Elegir carátula';coverButton.setAttribute('aria-label','Elegir carátula de '+track.title);
    coverButton.append(cover);coverButton.addEventListener('click',event=>{event.stopPropagation();openArtworkSelector(track);});
    const versions=availableVersions(track);
    if(versions.length>1){const button=document.createElement('button');button.type='button';button.className='track-version-link';button.textContent=versions.length+' versiones';button.addEventListener('click',event=>{event.stopPropagation();chooseVersion(track,versions);});copy.append(button);}
    row.append(coverButton, copy, duration, actions);
    row.addEventListener('click', () => playTrack(track, state.filtered, { openDetails: true }));
    row.addEventListener('keydown', (event) => {
      if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      playTrack(track, state.filtered, { openDetails: true });
    });
    fragment.append(row);
  }
  elements.trackList.replaceChildren(fragment);
  const pager = document.querySelector('#trackPager');
  pager.hidden = state.filtered.length <= pageSize;
  pager.querySelector('span').textContent = `${state.trackPage + 1} / ${Math.max(1, Math.ceil(state.filtered.length / pageSize))} · ${state.filtered.length} canciones`;
  pager.querySelector('[data-page=previous]').disabled = state.trackPage === 0;
  pager.querySelector('[data-page=next]').disabled = (state.trackPage + 1) * pageSize >= state.filtered.length;
  scheduleVisibleLyricsPrefetch(pageTracks);
}

function trackAction(label, title, handler) {
  const button = document.createElement('button');
  button.className = 'track-action';
  button.type = 'button';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    handler();
  });
  return button;
}

let trackFeedbackTimer;
function showTrackFeedback(message) {
  const notice = document.querySelector('#trackActionFeedback');
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(trackFeedbackTimer);
  trackFeedbackTimer = setTimeout(() => { notice.hidden = true; }, 2500);
}

function openTrackActions(track, actions) {
  const sheet = document.querySelector('#trackActionSheet');
  if (sheet.open) return;
  const list = sheet.querySelector('#trackActionChoices');
  const cover = sheet.querySelector('img');
  cover.src = track.coverUrl;
  fallbackCover(cover);
  sheet.querySelector('#trackActionTitle').textContent = track.title;
  sheet.querySelector('#trackActionArtist').textContent = track.artist;
  list.replaceChildren();
  const add = (icon, label, handler, danger = false) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'track-sheet-action' + (danger ? ' is-danger' : '');
    const mark = document.createElement('span');
    mark.textContent = icon;
    mark.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('span');
    copy.textContent = label;
    button.append(mark, copy);
    button.addEventListener('click', () => { sheet.close(); handler(); });
    list.append(button);
  };
  add('▶', 'Reproducir ahora', () => actions.playNow.click());
  add('⏭', 'Reproducir a continuación', () => { const hasCurrent = Boolean(state.current); actions.playNext.click(); showTrackFeedback(hasCurrent ? 'Se reproducirá a continuación' : 'Reproduciendo canción'); });
  add('☰', 'Añadir a la cola', () => { const hasCurrent = Boolean(state.current); actions.addQueue.click(); showTrackFeedback(hasCurrent ? 'Añadida a la cola' : 'Reproduciendo canción'); });
  add('≡', 'Ver cola de reproducción', () => setQueuePanel(true));
  add(offlineButtonIcon(track), offlineButtonLabel(track), () => actions.offline.click());
  const versions = availableVersions(track);
  if (versions.length > 1) add('⇄', 'Elegir versión', () => chooseVersion(track, versions));
  add('✎', 'Editar título y artista', () => playlistEditor.open(track,'metadata'));
  add('＋', 'Añadir, mover o quitar de playlists', () => playlistEditor.open(track,'membership'));
  add('▧', 'Elegir carátula', () => openArtworkSelector(track));
  add('✂', 'Recortar audio', () => editTrackAudio(track));
  add('≋', 'Analizar calidad del audio'+(track.bitrate ? ' · '+Math.round(track.bitrate)+' kbps' : ''), () => qualityPanel.open(track.id));
  add('⊖', 'Ocultar de la biblioteca', () => actions.hide.click(), true);
  sheet.showModal();
}
document.querySelector('#trackActionClose').addEventListener('click', () => document.querySelector('#trackActionSheet').close());

function editTrackAudio(track) {
  openAudioTrim(track, { pause: requestPause, refresh: loadLibrary, notify: showTrackFeedback });
}

function deduplicateTracks(tracks) {
  if (dedupeCache.has(tracks)) return dedupeCache.get(tracks);
  const result=groupUniqueTracks(tracks);
  dedupeCache.set(tracks,result);
  return result;
}

function availableVersions(track) {
  const candidates=versionIndex.get(songKey(track))||[track];
  return [...candidates].sort((a,b)=>versionQuality(a)-versionQuality(b)||a.duration-b.duration||String(a.id).localeCompare(String(b.id)));
}

function replaceQueueVersion(track, alternative) {
  const index = state.current?.id === track.id ? state.queueIndex : state.queue.findIndex(item => item.id === track.id);
  if (index >= 0) {
    state.queue[index] = alternative;
    if (state.shuffleHistory[state.shuffleHistoryIndex]?.id === track.id) state.shuffleHistory[state.shuffleHistoryIndex] = alternative;
    return playTrack(alternative, state.queue, { openDetails: true, queueIndex: index, shuffleHistoryMode: 'restore' });
  }
  return playTrack(alternative, [alternative], { openDetails: true, queueIndex: 0 });
}
function chooseVersion(track, versions) {
  const sheet = document.querySelector('#versionSheet');
  const list = sheet.querySelector('#versionChoices');
  const preview = sheet.querySelector('audio');
  const focus = document.activeElement;
  list.replaceChildren();
  for (const candidate of versions) {
    const row = document.createElement('div'); row.className = 'version-choice';
    const choose = document.createElement('button'); choose.type = 'button';
    choose.setAttribute('aria-pressed', String(candidate.id === track.id));
    choose.textContent = `${candidate.title} · ${candidate.album} · ${formatTime(candidate.duration)} · ${candidate.playlist}${candidate.id === track.id ? ' · actual' : ''}${candidate.preferredVersionId===candidate.id?' · preferida':''}`;
    choose.addEventListener('click', async () => {
      if (!navigator.onLine) { sheet.close(); return replaceQueueVersion(track,candidate); }
      choose.disabled=true;
      try {
        const response=await fetch('/api/tracks/'+encodeURIComponent(track.id)+'/preferred-version',{method:'POST',headers:{'Content-Type':'application/json','x-pi-music-action':'1'},body:JSON.stringify({preferredId:candidate.id}),signal:AbortSignal.timeout(10000)});
        if(!response.ok)throw Error('No se pudo guardar la versión preferida.');
        for(const item of availableVersions(track))item.preferredVersionId=candidate.id;
        dedupeCache=new WeakMap();buildPlaylists();renderCurrentView();
        sheet.close();replaceQueueVersion(track,candidate);
        loadLibrary().catch(console.warn);
      }catch(e){sheet.querySelector('[role=status]').textContent=e.message;}
      finally{choose.disabled=false;}
    });
    const listen = document.createElement('button'); listen.type = 'button'; listen.textContent = 'Escuchar';
    listen.setAttribute('aria-label', 'Escuchar ' + candidate.title);
    listen.addEventListener('click', () => { requestPause(); preview.src = candidate.streamUrl; preview.play().catch(() => { sheet.querySelector('[role=status]').textContent = 'No se pudo escuchar esta versión.'; }); });
    row.append(choose, listen); list.append(row);
  }
  sheet.querySelector('[role=status]').textContent = '';
  sheet.addEventListener('close', () => { preview.pause(); preview.removeAttribute('src'); focus?.focus(); }, { once: true });
  sheet.showModal();
}
let artworkDialogGeneration=0;
const artworkStatusLabel=status=>({suspect:'Posible portada de playlist',missing:'Sin carátula',corrected:'Corregida',unflagged:'Sin anomalías detectadas',unknown:'Sin revisar'})[status]||'Sin revisar';
async function compressArtwork(file){
  if(!file||!file.type.startsWith('image/')||file.size>20*1024*1024)throw Error('Selecciona una imagen de hasta 20 MB.');
  const url=URL.createObjectURL(file);
  try{
    const image=new Image();image.src=url;await image.decode();
    if(!image.naturalWidth||!image.naturalHeight)throw Error('Imagen no válida.');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    for(const size of [512,384,256]){
      const ratio=Math.min(1,size/Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
      for(const quality of [.86,.72,.55]){
        const data=canvas.toDataURL('image/jpeg',quality).split(',')[1];if(data&&data.length<=120000)return data;
      }
    }
    throw Error('No se pudo comprimir la portada.');
  }finally{URL.revokeObjectURL(url);}
}
async function openArtworkSelector(track){
  const sheet=document.querySelector('#artworkSheet'),list=document.querySelector('#artworkChoices'),status=sheet.querySelector('[role=status]');
  if(sheet.open)return;
  const generation=++artworkDialogGeneration,focus=document.activeElement;
  const scope=sheet.querySelector('#artworkAllVersions'),file=sheet.querySelector('#artworkFile');
  list.replaceChildren();file.value='';file.disabled=true;scope.checked=false;scope.disabled=true;
  sheet.querySelector('#artworkTrack').textContent=track.artist+' · '+track.title;
  status.textContent='Buscando portadas de esta canción y su álbum…';sheet.showModal();
  let busy=false;
  const active=()=>sheet.open&&generation===artworkDialogGeneration;
  const save=async(choice)=>{
    if(busy||!active())return;busy=true;status.textContent='Guardando…';
    for(const b of list.querySelectorAll('button'))b.disabled=true;file.disabled=true;
    try{
      const response=await fetch('/api/tracks/'+encodeURIComponent(track.id)+'/artwork',{method:'POST',headers:{'Content-Type':'application/json','x-pi-music-action':'1'},body:JSON.stringify({...choice,scope:scope.checked?'versions':'track'}),signal:AbortSignal.timeout(15000)});
      const result=await response.json();if(!response.ok)throw Error(result.error||'No se pudo guardar');
      if(active())sheet.close();
      await loadLibrary();
      window.dispatchEvent(new CustomEvent('pi-artwork-changed'));
    }catch(e){if(active())status.textContent=e.message;}
    finally{busy=false;if(active()){file.disabled=false;for(const b of list.querySelectorAll('button'))b.disabled=false;}}
  };
  file.onchange=async()=>{try{if(file.files[0])await save({kind:'upload',data:await compressArtwork(file.files[0])});}catch(e){if(active())status.textContent=e.message;}finally{file.value='';}};
  sheet.addEventListener('close',()=>{artworkDialogGeneration++;focus?.focus({preventScroll:true});},{once:true});
  try{
    const response=await fetch('/api/tracks/'+encodeURIComponent(track.id)+'/artwork',{cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw Error('No se pudieron cargar las portadas.');
    const data=await response.json();if(!active())return;
    scope.disabled=data.versionCount<2;
    status.textContent=artworkStatusLabel(data.status);
    const add=(label,url,description,choice)=>{
      const b=document.createElement('button');b.type='button';b.className='artwork-choice';
      const img=document.createElement('img');img.src=url;img.alt='';img.loading='lazy';fallbackCover(img);
      const copy=document.createElement('span'),strong=document.createElement('strong'),small=document.createElement('small');strong.textContent=label;small.textContent=description;copy.append(strong,small);b.append(img,copy);b.addEventListener('click',()=>save(choice));list.append(b);
    };
    add('Automática',data.currentUrl,'Restaurar selección automática',{kind:'auto'});
    add('Original del archivo',data.originalUrl,artworkStatusLabel(data.originalStatus),{kind:'original'});
    for(const x of data.candidates.filter(x=>!x.original))add(x.album||x.title,x.url,x.artist+' · '+artworkStatusLabel(x.status),{kind:'source',sourceId:x.id});
    add('Sin carátula','/icon.svg','Ocultar una portada incorrecta sin modificar el MP3',{kind:'blank'});
    file.disabled=false;
  }catch(e){if(active()){status.textContent=e.message;file.disabled=true;}}
}
function updateCurrentRows() {
  const key=state.current?(songKey(state.current)||'id:'+state.current.id):null;
  elements.trackList.querySelectorAll('.track-row').forEach(row => row.classList.toggle('is-current', row.dataset.id === state.current?.id || Boolean(key && row.dataset.songIdentity===key)));
}

function emptyLibraryMessage() {
  if (state.offlineOnly && !state.offlineIds.size) {
    return navigator.onLine
      ? 'Aún no hay descargas. Desactiva Offline y elige «Guardar offline» en el menú de una canción.'
      : 'Sin conexión y sin descargas. Cuando recuperes la red, guarda canciones para escucharlas aquí.';
  }
  if (!state.tracks.length) {
    return 'Tu biblioteca está vacía. Copia tus archivos de audio en la carpeta music del servidor y pulsa ↻ para actualizar.';
  }
  if (elements.search.value.trim()) return 'No hay resultados. Prueba otro título, artista o álbum.';
  if (state.offlineOnly) return 'No hay descargas en esta selección.';
  return 'No hay canciones en esta selección.';
}

function renderCurrentView() {
  renderArtistAlbums();
  if (state.view === 'playlists') renderPlaylists();
  else if (directoryViews.includes(state.view)) renderCatalogDirectory();
  else renderTracks();
  if (!elements.emptyState.hidden) elements.emptyState.textContent = emptyLibraryMessage();
  document.querySelector('#playlistManageOpen').hidden=!['playlists','playlist'].includes(state.view);
  document.querySelector('#collectionActions').hidden = state.view === 'playlists' || directoryViews.includes(state.view);
  document.querySelector('#shuffleAllButton').hidden = directoryViews.includes(state.view);
}

function queueAfterCurrent() {
  if (!state.queue.length || state.queueIndex < 0) return [];
  return state.queue.slice(state.queueIndex + 1);
}

function renderQueue() {
  reconcileCrossfade();
  persistPlaybackSession();
  const nextTracks = queueAfterCurrent();
  elements.clearQueue.disabled = nextTracks.length === 0;
  elements.queueToggle.classList.toggle('has-items', nextTracks.length > 0);
  elements.queueToggle.setAttribute('aria-label', `Ver cola, ${nextTracks.length} siguientes`);
  document.querySelector('#queueSummary').textContent = `${nextTracks.length} canciones siguientes`;
  if (elements.queuePanel.hidden) return;
  elements.queueList.replaceChildren();
  const appendTrack = (track, index, current = false) => {
    const row = document.createElement('div');
    row.className = 'queue-row' + (current ? ' queue-current' : '');
    const cover = document.createElement('img');
    cover.src = track.coverUrl; cover.alt = ''; cover.loading = 'lazy'; cover.decoding = 'async'; fallbackCover(cover);
    const copy = document.createElement('div'); copy.className = 'queue-copy';
    const title = document.createElement('strong'); title.textContent = track.title;
    const artist = document.createElement('small'); artist.textContent = track.artist;
    copy.append(title, artist);
    row.append(cover, copy);
    if (current) {
      const badge = document.createElement('span'); badge.className = 'queue-current-label'; badge.textContent = 'Sonando';
      row.append(badge);
    } else {
      const controls = document.createElement('div'); controls.className = 'queue-controls';
      const up = queueButton('↑', 'Subir canción', () => moveQueuedTrack(index, -1));
      const down = queueButton('↓', 'Bajar canción', () => moveQueuedTrack(index, 1));
      up.disabled = index === state.queueIndex + 1;
      down.disabled = index === state.queue.length - 1;
      controls.append(up, down,
        queueButton('▶', 'Reproducir ' + track.title, () => playTrack(track, state.queue, { queueIndex: index })),
        queueButton('×', 'Quitar ' + track.title, () => removeFromQueue(index)));
      row.append(controls);
    }
    elements.queueList.append(row);
  };
  if (state.current) appendTrack(state.current, state.queueIndex, true);
  const label = document.createElement('p'); label.className = 'queue-section-label'; label.textContent = 'A continuación';
  elements.queueList.append(label);
  nextTracks.slice(0, 80).forEach((track, offset) => appendTrack(track, state.queueIndex + 1 + offset));
  if (nextTracks.length > 80) { const note = document.createElement('p'); note.textContent = `${nextTracks.length - 80} más en la cola; aparecerán al avanzar.`; elements.queueList.append(note); }
  if (!nextTracks.length) {
    const empty = document.createElement('p'); empty.className = 'queue-empty';
    empty.textContent = 'Añade canciones desde una playlist con el botón +.';
    elements.queueList.append(empty);
  }
}

function moveQueuedTrack(index, direction) {
  const target = index + direction;
  if (index <= state.queueIndex || target <= state.queueIndex || target >= state.queue.length) return;
  const [track] = state.queue.splice(index, 1);
  state.queue.splice(target, 0, track);
  renderQueue();
}

function setQueuePanel(open) {
  elements.queuePanel.hidden = !open;
  elements.queueBackdrop.hidden = !open;
  elements.queueToggle.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('has-queue-panel', open);
  if (open) renderQueue();
}

function queueButton(label, title, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', handler);
  return button;
}

async function toggleOfflineTrack(track) {
  if (window.PiMusicAndroid?.downloadTrack) {
    const remove = state.offlineIds.has(track.id);
    const ok = remove ? (await removeOfflineDownload(track), true)
      : window.PiMusicAndroid.downloadTrack(track.id, track.streamUrl, track.title);
    if (!ok) alert('No se pudo cambiar la descarga de esta canción.');
    await reconcileOfflineTracks();
    return;
  }
  if (!('caches' in window) || !window.isSecureContext) {
    if (track.downloadUrl) window.location.href = track.downloadUrl;
    else alert('Este navegador no permite guardar canciones offline aqui.');
    return;
  }
  if (state.offlineBusy.has(track.id)) return;

  state.offlineBusy.add(track.id);
  renderCurrentView();
  try {
    const cache = await caches.open('pi-music-media-v2');
    if (state.offlineIds.has(track.id)) {
      await cache.delete(track.streamUrl);
      state.offlineIds.delete(track.id);
      saveOfflineIds();
      return;
    }

    const response = await fetch(track.streamUrl, { cache: 'reload' });
    if (!response.ok) throw new Error('Descarga HTTP ' + response.status);
    await cache.put(track.streamUrl, response.clone());
    state.offlineIds.add(track.id);
    saveOfflineIds();
  } catch (error) {
    console.error('Offline download failed', error);
    alert('No se pudo guardar esta cancion offline.');
  } finally {
    state.offlineBusy.delete(track.id);
    renderCurrentView();
  }
}

async function reconcileOfflineTracks({ render = true } = {}) {
  const native = Boolean(window.PiMusicAndroid?.downloadedIds);
  const canCache = 'caches' in window && window.isSecureContext;
  if (!native && !canCache) return;
  const currentTracks = new Map(state.tracks.map(track => [track.id, track]));
  const validIds = new Set((native ? JSON.parse(window.PiMusicAndroid.downloadedIds()) : []).filter(id => !currentTracks.get(id)?.trimToken));
  // Preserve downloads made by previous web versions alongside native downloads.
  if (canCache) {
    const cache = await caches.open('pi-music-media-v2');
    const keys = await cache.keys();
    for (const request of keys) {
      const url = new URL(request.url);
      const id = url.pathname.match(/^\/api\/tracks\/([^/]+)\/stream$/)?.[1];
      const expected = currentTracks.get(id)?.streamUrl;
      if (id && expected && url.pathname + url.search === expected) validIds.add(id);
    }
  }
  const changed = validIds.size !== state.offlineIds.size || [...validIds].some(id => !state.offlineIds.has(id));
  state.offlineIds = validIds;
  if (changed) saveOfflineIds();
  if (render && changed) renderCurrentView();
}

async function loadLibrary() {
  const generation = ++libraryLoadGeneration;
  let data;
  try {
    const response = await fetch('/api/library', { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Biblioteca HTTP ' + response.status);
    data = await response.json();
  } catch (error) {
    const cached = window.PiMusicAndroid?.cachedLibrary?.() || localStorage.getItem('pi-music-library-cache-v1');
    if (!cached) throw error;
    data = JSON.parse(cached);
  }
  if (generation !== libraryLoadGeneration) return;
  if (!Array.isArray(data.tracks)) throw new Error('Biblioteca no válida');
  if (data.revision && data.revision === loadedLibraryRevision) { await reconcileOfflineTracks(); return; }
  try { localStorage.setItem('pi-music-library-cache-v1', JSON.stringify(data)); } catch { }
  loadedLibraryRevision = data.revision || null;
  const previousStream = state.current?.streamUrl;
  const previousPosition = originalTime(state.current, pendingSeek?.position ?? elements.audio.currentTime);
  state.tracks = data.tracks;
  state.playlistEdits=data.playlistEdits || {lists:[],order:[]};
  const updatedTracks=new Map(data.tracks.map(t=>[t.id,t]));
  for(const t of new Set([state.current,...state.queue,...state.shuffleHistory].filter(Boolean))){
    const updated=updatedTracks.get(t.id);if(!updated)continue;
    for(const field of ['title','artist','artists','album','albumArtist','genre','year','trackNumber','discNumber','coverUrl','artworkStatus','artworkMode','preferredVersionId','songIdentity','canonicalTrackId','duration','bitrate','codec','lossless','originalDuration','trimStart','trimEnd','trimToken','streamUrl','downloadUrl','audioRevision']){if(updated[field]===undefined)delete t[field];else t[field]=updated[field];}
  }
  if (state.current && previousStream && previousStream !== state.current.streamUrl) {
    requestPause(); activeCrossfade = null; prefetchedCrossfade = '';
    pendingSeek = { generation: ++playbackGeneration, position: Math.min(Math.max(0,state.current.duration-0.1),playbackTime(state.current,previousPosition)) };
    state.activeSoundUrl = state.soundProfile ? soundReadiness.select(soundUrl(state.current,state.soundProfile,navigator.onLine && !state.offlineOnly)) : null;
    elements.audio.src = state.activeSoundUrl || state.current.streamUrl; updateCrossfadeStatus();
  }
  rebuildLibraryIndices();
  if(state.current){fallbackCover(elements.playerCover);elements.playerCover.src=state.current.coverUrl;elements.playerTitle.textContent=state.current.title;elements.playerArtist.textContent=state.current.artist+' · '+state.current.album;updateNowPlayingDetails(state.current);updateMediaSession(state.current);renderQueue();}
  await reconcileOfflineTracks({ render: false });
  buildPlaylists();
  restorePlaybackSession();
  if (!navigator.onLine) setOfflineOnly(true);
  elements.summary.textContent = (data.uniqueTotal ?? countUniqueSongs(state.tracks)).toLocaleString('es-ES') + ' canciones únicas · ' + state.playlists.length + ' playlists';
  renderCurrentView();
}

async function removeOfflineDownload(track) {
  if (window.PiMusicAndroid?.removeDownload && !window.PiMusicAndroid.removeDownload(track.id)) {
    throw new Error('No se pudo eliminar la descarga');
  }
  if ('caches' in window && window.isSecureContext) {
    const cache = await caches.open('pi-music-media-v2');
    await cache.delete(track.streamUrl);
  }
  state.offlineIds.delete(track.id); saveOfflineIds();
}
window.addEventListener('offline', () => {
  reconcileOfflineTracks().then(() => setOfflineOnly(true)).catch(console.warn);
});
window.addEventListener('online', () => loadLibrary().catch(console.warn));

function persistPlaybackSession({ throttle = false } = {}) {
  if (!state.current || playbackPageLeaving) return;
  const now = Date.now();
  if (throttle && now - lastPlaybackCheckpoint < 5000) return;
  lastPlaybackCheckpoint = now;
  try {
    localStorage.setItem(playbackSessionKey, JSON.stringify({
      currentId: state.current.id, queueIds: state.queue.map(track => track.id),
      queueIndex: state.queueIndex, position: pendingSeek?.generation === playbackGeneration ? pendingSeek.position : (state.audioInterruption?.generation === playbackGeneration ? state.audioInterruption.position : elements.audio.currentTime || 0),
      originalPosition: originalTime(state.current, pendingSeek?.generation === playbackGeneration ? pendingSeek.position : (state.audioInterruption?.generation === playbackGeneration ? state.audioInterruption.position : elements.audio.currentTime)),
      wasPlaying: state.playbackWanted && !elements.audio.ended, nowPlayingOpen: state.nowPlayingOpen,
      view: state.view, playlist: state.selectedPlaylist, search: elements.search.value,
      scrollTop: elements.nowPlayingScroller.scrollTop, savedAt: now,
    }));
  } catch (error) { console.warn('Could not save playback session', error); }
}

function restorePlaybackSession() {
  if (playbackSessionRestored) return;
  playbackSessionRestored = true;
  const saved = initialPlaybackSession;
  if (!saved) return;
  const byId = new Map(state.tracks.map(track => [track.id, track]));
  const track = byId.get(saved.currentId);
  if (!track) return;
  const entries = saved.queueIds.map((id, index) => ({ track: byId.get(id), index })).filter(entry => entry.track);
  state.queue = entries.map(entry => entry.track);
  state.queueIndex = entries.findIndex(entry => entry.index === saved.queueIndex && entry.track.id === track.id);
  if (state.queueIndex < 0) state.queueIndex = state.queue.findIndex(item => item.id === track.id);
  if (state.queueIndex < 0) { state.queue = [track]; state.queueIndex = 0; }
  state.current = track;
  state.playbackWanted = Boolean(saved.wasPlaying && Date.now() - saved.savedAt < 60000);
  state.shuffleHistory = [track]; state.shuffleHistoryIndex = 0;
  elements.search.value = typeof saved.search === 'string' ? saved.search : '';
  setView(['playlists', 'playlist', 'songs', 'album', 'artists', 'artist', 'albums', 'artist-albums'].includes(saved.view) ? saved.view : 'playlists',
    typeof saved.playlist === 'string' ? saved.playlist : '', { restore: true });
  showPlayer();
  elements.playerTitle.textContent = track.title;
  elements.playerArtist.textContent = track.artist + ' · ' + track.album;
  fallbackCover(elements.playerCover); elements.playerCover.src = track.coverUrl;
  updateNowPlayingDetails(track); updateMediaSession(track); loadLyrics(track);
  const position = Math.min(Math.max(0, track.duration - 0.1), Number.isFinite(saved.originalPosition) ? playbackTime(track, saved.originalPosition) : (Number.isFinite(saved.position) ? Math.max(0, saved.position) : 0));
  elements.elapsed.textContent = formatTime(position);
  elements.duration.textContent = formatTime(track.duration || 0);
  const progress = track.duration > 0 ? Math.min(position / track.duration, 1) : 0;
  elements.seek.value = String(Math.round(progress * 1000));
  elements.miniProgress.style.transform = `scaleX(${progress})`;
  const restoredGeneration = ++playbackGeneration;
  pendingSeek = { generation: restoredGeneration, position };
  elements.audio.addEventListener('loadedmetadata', () => {
    if (state.current !== track || restoredGeneration !== playbackGeneration) return;
    if (Number.isFinite(elements.audio.duration)) elements.audio.currentTime = Math.min(position, Math.max(0, elements.audio.duration - 0.1));
    if (saved.wasPlaying && Date.now() - saved.savedAt < 60000 && !document.hidden && state.playbackWanted !== false) {
      requestPlayback();
    }
  }, { once: true });
  state.activeSoundUrl = state.soundProfile ? soundReadiness.select(soundUrl(track,state.soundProfile,navigator.onLine && !state.offlineOnly)) : null;
  elements.audio.src = state.activeSoundUrl || track.streamUrl;
  const open = Boolean(saved.nowPlayingOpen) && !document.body.classList.contains('has-management');
  const libraryHistory = { piMusicLibrary: state.view, playlist: state.selectedPlaylist, search: elements.search.value };
  if (open && history.state?.piMusicView !== 'now-playing') {
    history.replaceState(libraryHistory, '');
    history.pushState({ ...libraryHistory, piMusicView: 'now-playing' }, '');
  } else {
    history.replaceState({ ...libraryHistory, ...(open ? { piMusicView: 'now-playing' } : {}) }, '');
  }
  setNowPlayingVisible(open);
  requestAnimationFrame(() => { if (open) elements.nowPlayingScroller.scrollTop = Math.max(0, Number(saved.scrollTop) || 0); });
  renderQueue(); syncPlayButton();
}
window.addEventListener('pagehide', () => { persistPlaybackSession(); playbackPageLeaving = true; });
window.addEventListener('pageshow', () => { playbackPageLeaving = false; configureAudioSession(navigator); registerMusicControls(); if(state.current)updateMediaSession(state.current); refreshPlaybackUI(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { persistPlaybackSession(); refreshMediaState(); }
  else { playbackPageLeaving = false; configureAudioSession(navigator); registerMusicControls(); if(state.current)updateMediaSession(state.current); refreshPlaybackUI(); }
});

function shuffleTracks(tracks) {
  for (let index = tracks.length - 1; index > 0; index--) {
    const target = Math.floor(Math.random() * (index + 1));
    [tracks[index], tracks[target]] = [tracks[target], tracks[index]];
  }
  return tracks;
}

function recordShuffleTrack(track) {
  if (!state.shuffle) return;
  const current = state.shuffleHistory[state.shuffleHistoryIndex];
  if (current?.id === track.id) return;
  state.shuffleHistory.splice(state.shuffleHistoryIndex + 1);
  state.shuffleHistory.push(track);
  state.shuffleHistoryIndex = state.shuffleHistory.length - 1;
}

async function playTrack(track, queue = state.filtered, { openDetails = false, shuffleHistoryMode = 'record', queueIndex, startOffset = 0 } = {}) {
  if (!track) return;
  if (state.sleepTimer?.check()) return;
  if(state.lyricsEditorTrackId && state.lyricsEditorTrackId!==track.id)closeLyricsEditor();
  const generation = ++playbackGeneration;
  ++resumeAttempt;clearTimeout(resumeWatchdog);
  state.playbackWanted = true;
  state.audioInterruption = null;
  pendingNetworkRetry = null;
  pendingSeek = null;
  activeCrossfade = null;
  prefetchedCrossfade = '';
  showPlayer();
  if (queue !== state.queue) {
    state.shuffleHistory = [];
    state.shuffleHistoryIndex = -1;
    if (state.shuffle) {
      const selected = queue.findIndex(item => item.id === track.id);
      const remaining = queue.filter((_, index) => index !== selected);
      shuffleTracks(remaining);
      queue = [track, ...remaining];
      queueIndex = 0;
    }
  }
  state.queue = [...queue];
  state.current = track;
  state.queueIndex = Number.isInteger(queueIndex) && state.queue[queueIndex]?.id === track.id
    ? queueIndex
    : state.queue.findIndex((item) => item.id === track.id);
  if (shuffleHistoryMode === 'record') recordShuffleTrack(track);
  document.querySelector('#playbackNotice').hidden = true;
  configureAudioSession(navigator);
  state.activeSoundUrl = state.soundProfile ? soundReadiness.select(soundUrl(track,state.soundProfile,navigator.onLine && !state.offlineOnly)) : null;
  const plan = soundEnabled(state.soundProfile) ? null : planCrossfade(state.queue, state.queueIndex, state.repeat, crossfadeSeconds, navigator.onLine, state.offlineOnly);
  activeCrossfade = plan ? { ...plan, ready: false, wanted: true } : null;
  if (startOffset > 0) pendingSeek = { generation, position: startOffset };
  elements.audio.src = state.activeSoundUrl || plan?.url || track.streamUrl;
  updateCrossfadeStatus();
  updateMediaSession(track);
  // Ask WebKit to start the next source before expensive UI work.
  const playback = elements.audio.play().then(() => null, error => error);
  elements.elapsed.textContent = formatTime(0);
  elements.duration.textContent = formatTime(track.duration || 0);
  elements.seek.value = '0';
  elements.miniProgress.style.transform = 'scaleX(0)';
  elements.playerTitle.textContent = track.title;
  elements.playerArtist.textContent = track.artist + ' · ' + track.album;
  elements.playerCover.src = track.coverUrl;
  fallbackCover(elements.playerCover);
  updateNowPlayingDetails(track);
  localStorage.setItem('pi-music-current', track.id);
  loadLyrics(track);
  updateCurrentRows();
  renderQueue();
  if (openDetails) openNowPlaying();
  const error = await playback;
  if (error && generation === playbackGeneration && error.name !== 'AbortError') {
    if (state.activeSoundUrl && fallbackSound()) return;
    if (activeCrossfade && fallbackCrossfade(activeCrossfade.wanted)) return;
    console.warn('Playback failed', error);
    refreshMediaState();
    showPlaybackError('No se pudo reproducir esta canción. Pulsa reproducir para reintentar.');
  }
}

function addToQueue(track) {
  showPlayer();
  state.queue.push(track);
  if (!state.current) {
    state.queueIndex = 0;
    playTrack(track, state.queue);
    return;
  }
  renderQueue();
}

function addNext(track) {
  showPlayer();
  if (!state.current || state.queueIndex < 0) {
    playTrack(track, [track]);
    return;
  }
  state.queue.splice(state.queueIndex + 1, 0, track);
  renderQueue();
}

function removeFromQueue(index) {
  if (index <= state.queueIndex) return;
  state.queue.splice(index, 1);
  renderQueue();
}

function clearQueueAfterCurrent() {
  if (state.queueIndex < 0) {
    state.queue = [];
  } else {
    state.queue = state.queue.slice(0, state.queueIndex + 1);
  }
  renderQueue();
}

function refreshMediaState() {
  syncMediaState(navigator.mediaSession, elements.audio, Boolean(state.current));
  if (navigator.audioSession?.state === 'interrupted' && state.current) {
    try { navigator.mediaSession.playbackState = 'paused'; } catch {}
  }
}

function updateMediaSession(track) {
  // Keep the document identity stable; expose track metadata unless the user opts out.
  document.title='Pi Music';
  const signature=JSON.stringify([track?.id,track?.title,track?.artist,track?.album,track?.coverUrl,nativeLockScreen()]);
  // Avoid replacing the OS Now Playing identity on every pause/resume.
  if(signature!==lastMetadataSignature || (!nativeLockScreen()&&track&&!navigator.mediaSession?.metadata)){
    updateLockScreenMetadata(navigator.mediaSession,track,nativeLockScreen(),location.href);
    lastMetadataSignature=signature;
  }
  refreshMediaState();
}

function nextTrack(direction = 1, { automatic = false } = {}) {
  if (direction < 0 && elements.audio.currentTime > 3) {
    boundedSeek(elements.audio, 0);
    refreshMediaState();
    return true;
  }
  const index = nextQueueIndex(state.queue, state.queueIndex, direction, state.repeat,
    navigator.onLine, state.offlineIds);
  if (index < 0) return false;
  const startOffset = crossfadeStartOffset(activeCrossfade, state.current, state.queue[index], automatic);
  playTrack(state.queue[index], state.queue, { queueIndex: index, startOffset });
  return true;
}

function requestPlayback({ forceRecovery = false, explicit = false } = {}) {
  if (state.sleepTimer?.check()) return;
  if (!state.current) {
    const first = state.filtered[0];
    if (first) playTrack(first, state.filtered, { openDetails: true });
    return;
  }
  state.playbackWanted = true;
  const interruption = state.audioInterruption;
  const interrupted = interruption?.generation === playbackGeneration;
  // Automatic resume waits for the OS. An explicit Play action must still reach
  // WebKit, which is responsible for respecting actual exclusive audio sessions.
  if (navigator.audioSession?.state === 'interrupted' && !explicit) {
    state.audioInterruption = { generation: playbackGeneration, position: pendingSeek?.position ?? pendingNetworkRetry?.position ?? interruption?.position ?? elements.audio.currentTime ?? 0 };
    persistPlaybackSession();
    return;
  }
  const attemptId=++resumeAttempt;
  clearTimeout(resumeWatchdog);
  configureAudioSession(navigator);
  skipFailures.clear();
  const audio=elements.audio;
  const position = pendingNetworkRetry?.position ?? pendingSeek?.position ??
    (interrupted ? Math.max(interruption.position, audio.currentTime || 0) : audio.currentTime);
  state.audioInterruption = null;
  const current=state.current;
  const valid=()=>attemptId===resumeAttempt&&state.current===current&&state.playbackWanted;
  let reloaded=false;
  const reload = () => {
    reloaded=true;
    pendingNetworkRetry = null;
    // Processed URLs are ephemeral. Recover using the original/offline stream.
    if(state.activeSoundUrl)soundReadiness.forget(state.activeSoundUrl);
    state.activeSoundUrl=null;
    activeCrossfade=null;
    pendingSeek = { generation: ++playbackGeneration, position: Number.isFinite(position) ? Math.max(0, position) : 0 };
    audio.src = current.streamUrl;
    audio.load?.();
  };
  if(audio.error||pendingNetworkRetry||forceRecovery||interrupted||audio.networkState===3)reload();
  const attempt = () => {
    const generation = playbackGeneration;
    return boundedMediaPlay(audio).then(()=>{
      if(!valid()||generation!==playbackGeneration)return;
      const start=audio.currentTime;
      // Some WebKit releases resolve play() although the audio clock is frozen.
      resumeWatchdog=setTimeout(()=>{
        if(!valid()||generation!==playbackGeneration||audio.ended||audio.seeking||navigator.audioSession?.state==='interrupted')return;
        if(!audio.paused&&Math.abs(audio.currentTime-start)<0.05&&!reloaded){reload();attempt();}
      },8500);
    }).catch(error => {
      if (!valid()||generation !== playbackGeneration) return;
      if (navigator.audioSession?.state === 'interrupted') {
        state.audioInterruption = { generation, position: Number.isFinite(position) ? position : 0 };
        persistPlaybackSession();
        refreshMediaState();
        return;
      }
      if (!reloaded && error.name !== 'NotAllowedError') {
        reload();
        return attempt();
      }
      state.playbackWanted=false;
      refreshMediaState();
      showPlaybackError('Pulsa reproducir para continuar. Comprueba la conexión si persiste.');
    });
  };
  return attempt();
}

function requestPause() {
  ++resumeAttempt;
  clearTimeout(resumeWatchdog);
  state.playbackWanted = false;
  state.audioInterruption = null;
  if (activeCrossfade) activeCrossfade.wanted = false;
  pendingNetworkRetry = null;
  elements.audio.pause();
  refreshMediaState();
  persistPlaybackSession();
}

function fallbackSound() {
  if (!state.current || !state.activeSoundUrl) return false;
  const position=pendingSeek?.position ?? elements.audio.currentTime;
  soundReadiness.forget(state.activeSoundUrl);
  state.activeSoundUrl=null; pendingNetworkRetry=null;
  pendingSeek={generation:++playbackGeneration,position:Number.isFinite(position)?Math.max(0,position):0};
  elements.audio.src=state.current.streamUrl;
  if(state.playbackWanted)elements.audio.play().catch(()=>showPlaybackError('Pulsa reproducir para continuar.'));
  showTrackFeedback('Procesamiento no disponible; se reproduce el original');return true;
}

function updateCrossfadeStatus(message = '') {
  const summary = document.querySelector('#crossfadeSummary');
  const input = document.querySelector('#crossfadeSeconds');
  const status = document.querySelector('#crossfadeStatus');
  if (!summary || !input || !status) return;
  summary.textContent = 'Crossfade · ' + (crossfadeSeconds ? crossfadeSeconds + ' s' : 'Desactivado');
  input.value = String(crossfadeSeconds);
  status.textContent = message || (state.activeSoundUrl ? 'Audio procesado. Crossfade desactivado.' : soundEnabled(state.soundProfile) ? 'Inicio rápido con audio original; preparando las siguientes canciones.' : '') || (activeCrossfade
    ? (activeCrossfade.ready ? 'Mezcla lista para esta transición.' : 'Preparando mezcla…')
    : 'Se aplica al iniciar una canción compatible. Sin conexión se usa el audio original.');
}

function fallbackCrossfade(autoplay = false, message = 'Se continúa con el audio original.') {
  if (!activeCrossfade || !state.current) return false;
  const position = pendingSeek?.position ?? elements.audio.currentTime;
  activeCrossfade = null;
  pendingNetworkRetry = null;
  const generation = ++playbackGeneration;
  pendingSeek = { generation, position: Number.isFinite(position) ? Math.max(0, position) : 0 };
  elements.audio.src = state.current.streamUrl;
  updateCrossfadeStatus(message);
  if (autoplay) elements.audio.play().catch(error => {
    if (generation === playbackGeneration && error.name !== 'AbortError') {
      refreshMediaState();
      showPlaybackError('Pulsa reproducir para continuar.');
    }
  });
  return true;
}

function reconcileCrossfade() {
  if (!activeCrossfade) return;
  const candidate = crossfadeSeconds && planCrossfade(state.queue, state.queueIndex, state.repeat, activeCrossfade.seconds, true, state.offlineOnly);
  if (!candidate || candidate.url !== activeCrossfade.url) {
    const autoplay = activeCrossfade.wanted && !elements.audio.ended;
    fallbackCrossfade(autoplay, 'Cola o ajuste actualizado; mezcla en la siguiente canción.');
  }
}

function prefetchCrossfade() {
  if (soundEnabled(state.soundProfile) || !crossfadeSeconds || !navigator.onLine || state.offlineOnly || state.repeat === 'one') return;
  const index = nextQueueIndex(state.queue, state.queueIndex, 1, state.repeat, true, state.offlineIds);
  const plan = planCrossfade(state.queue, index, state.repeat, crossfadeSeconds, true, state.offlineOnly);
  if (!plan || prefetchedCrossfade === plan.url) return;
  prefetchedCrossfade = plan.url;
  fetch(plan.url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(30000) }).catch(() => {});
}

function syncPlayButton() {
  const playing = !elements.audio.paused && !elements.audio.ended;
  for (const button of [elements.play, elements.fullPlay, elements.lyricsFullscreenPlay]) {
    button.classList.toggle('is-playing', playing);
    button.setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
  }
}

function togglePlayback() {
  if (!state.current && state.filtered[0]) {
    playTrack(state.filtered[0], state.filtered, { openDetails: true });
    return;
  }
  if (elements.audio.paused || elements.audio.ended || state.audioInterruption || navigator.audioSession?.state==='interrupted') requestPlayback({explicit:true});
  else requestPause();
}

let searchTimer;
elements.search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.trackPage = 0; renderCurrentView(); }, 180); });
document.querySelector('#trackPager').addEventListener('click', event => { const direction = event.target.dataset.page; if (!direction) return; state.trackPage += direction === 'next' ? 1 : -1; renderCurrentView(); (directoryViews.includes(state.view) ? elements.playlistGrid : elements.trackList).scrollIntoView({ block: 'start' }); });
document.querySelector('#versionClose').addEventListener('click', () => document.querySelector('#versionSheet').close());
document.querySelector('#artworkClose').addEventListener('click',()=>document.querySelector('#artworkSheet').close());
document.querySelector('#lyricsMenuMetadataButton').addEventListener('click',()=>{if(state.current){setLyricsMenu(false);playlistEditor.open(state.current,'metadata');}});
document.querySelector('#lyricsMenuPlaylistButton').addEventListener('click',()=>{if(state.current){setLyricsMenu(false);playlistEditor.open(state.current,'membership');}});
document.querySelector('#lyricsMenuArtworkButton').addEventListener('click',()=>{if(state.current){setLyricsMenu(false);openArtworkSelector(state.current);}});
window.addEventListener('pi-choose-artwork',event=>{if(event.detail?.id)openArtworkSelector(event.detail);});
function navigateLibraryTab(view) {
  clearTimeout(searchTimer);
  setView(view, '', { resetSearch: true });
  window.scrollTo({top: 0, behavior: 'auto'});
}
elements.playlistsTab.addEventListener('click', () => navigateLibraryTab('playlists'));
elements.songsTab.addEventListener('click', () => navigateLibraryTab('songs'));
document.querySelector('#artistsTab').addEventListener('click', () => navigateLibraryTab('artists'));
document.querySelector('#albumsTab').addEventListener('click', () => navigateLibraryTab('albums'));
document.querySelector('#searchTab').addEventListener('click', () => {
  clearTimeout(searchTimer);
  setView('songs');
  window.scrollTo({top: 0, behavior: 'auto'});
  elements.search.focus({preventScroll: true});
});
document.querySelector('#artistAlbumAll').addEventListener('click',()=>openCatalogCollection('artist-albums',state.selectedPlaylist));
document.querySelector('#catalogSort').addEventListener('change',event=>{
  catalogSorts[state.view]=event.target.value;
  try {localStorage.setItem('pi-music-catalog-sorts',JSON.stringify(catalogSorts));} catch {}
  state.trackPage=0;renderCurrentView();
});
elements.back.addEventListener('click', () => window.piMusicBack());
elements.playlistSort.addEventListener('change', async () => {
  const sortOrder = elements.playlistSort.value === 'alphabetical' ? 'title' : elements.playlistSort.value;
  elements.playlistSort.disabled = true;
  try {
    const response = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-pi-music-action': '1' }, body: JSON.stringify({ sortOrder }), signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('No se pudo guardar el orden.');
    window.dispatchEvent(new CustomEvent('pi-settings-changed', { detail: await response.json() }));
  } catch (error) { elements.playlistSort.value = state.playlistSort; showPlaybackError(error.message); }
  finally { elements.playlistSort.disabled = false; }
});
elements.offlineOnly.addEventListener('click', () => setOfflineOnly(!state.offlineOnly));
elements.play.addEventListener('click', togglePlayback);
elements.fullPlay.addEventListener('click', togglePlayback);
elements.lyricsFullscreenPlay.addEventListener('click', togglePlayback);
elements.lyricsFullscreenPrevious.addEventListener('click', () => nextTrack(-1));
elements.lyricsFullscreenNext.addEventListener('click', () => nextTrack(1));
elements.miniPlayerOpen.addEventListener('click', openNowPlaying);
elements.miniNext.addEventListener('click', () => nextTrack(1));
elements.nowPlayingClose.addEventListener('click', closeNowPlaying);
elements.fullCover.addEventListener('load', updateLyricsPalette);
elements.lyricsMenuVersions.addEventListener('click', () => {
  if (!state.current) return;
  const versions = availableVersions(state.current);
  if (versions.length > 1) {
    setLyricsMenu(false);
    chooseVersion(state.current, versions);
  }
});
elements.lyricsFullscreen.addEventListener('click', () => setLyricsFullscreen(!state.lyricsFullscreen));
elements.lyricsMenuButton.addEventListener('click', () => setLyricsMenu(elements.lyricsMenu.hidden));
elements.lyricsBackgroundSwatches.forEach((button) => {
  button.addEventListener('click', () => setLyricsBackground(button.dataset.lyricsBackground));
});
elements.lyricsMenuEdit.addEventListener('click', openLyricsEditor);
elements.lyricsMenuTranslation.addEventListener('click', () => {
  setLyricsMenu(false);
  toggleLyricsTranslation();
});
elements.lyricsMenuFollow.addEventListener('click', centerCurrentLyric);
document.addEventListener('click', (event) => {
  if (
    !elements.lyricsMenu.hidden &&
    !elements.lyricsMenu.contains(event.target) &&
    !elements.lyricsMenuButton.contains(event.target)
  ) setLyricsMenu(false);
});
window.addEventListener('resize', () => {
  backGesture = null;
  state.lyricsSwipeStart = null;
  persistPlaybackSession();
  if (!elements.lyricsMenu.hidden) positionLyricsMenu();
});
elements.nowPlayingScroller.addEventListener('scroll', () => {
  if (!elements.lyricsMenu.hidden) positionLyricsMenu();
}, { passive: true });
elements.lyricsEditorClose.addEventListener('click', closeLyricsEditor);
elements.lyricsEditorCancel.addEventListener('click', closeLyricsEditor);
elements.lyricsEditorBackdrop.addEventListener('click', (event) => {
  if (event.target === elements.lyricsEditorBackdrop) closeLyricsEditor();
});
elements.lyricsTextTab.addEventListener('click', () => setLyricsEditorMode('text'));
elements.lyricsSyncTab.addEventListener('click', () => setLyricsEditorMode('sync'));
document.querySelector('#lyricsOffsetTab').addEventListener('click',()=>setLyricsEditorMode('offset'));
document.querySelector('#lyricsOffsetPanel').addEventListener('click',event=>{
  const button=event.target.closest('[data-offset-step]');
  if(button)applyLyricsOffset(state.lyricsOffsetSeconds+Number(button.dataset.offsetStep));
});
document.querySelector('#lyricsOffsetApply').addEventListener('click',()=>{const value=document.querySelector('#lyricsOffsetInput').value;if(value.trim()!=='')applyLyricsOffset(Number(value));});
document.querySelector('#lyricsOffsetReset').addEventListener('click',()=>applyLyricsOffset(0));
document.querySelector('#lyricsOffsetPlay').addEventListener('click',togglePlayback);
document.querySelector('#lyricsOffsetSeek').addEventListener('input',event=>{boundedSeek(elements.audio,playbackTime(state.current,Number(event.target.value)));renderOffsetPreview();});
elements.audio.addEventListener('seeked',()=>{if(!elements.lyricsEditorBackdrop.hidden&&state.lyricsEditorMode==='offset')renderOffsetPreview();});

elements.lyricsEditorPlay.addEventListener('click', togglePlayback);
elements.lyricsUndo.addEventListener('click', undoGuidedLyricMark);
elements.lyricsResetSync.addEventListener('click', resetGuidedSync);
elements.lyricsShiftBack.addEventListener('click', () => shiftLyricsTiming(-0.5));
elements.lyricsShiftForward.addEventListener('click', () => shiftLyricsTiming(0.5));
elements.lyricsMark.addEventListener('click', markNextLyricLine);
elements.lyricsEditorSave.addEventListener('click', () => saveEditedLyrics());
elements.lyricsAutomatic.addEventListener('click', restoreAutomaticLyrics);
elements.lyricsEditorText.addEventListener('input', () => {
  state.lyricsSyncSaved = false;
  state.lyricsEditorLineIndex = 0;
  if (state.lyricsEditorMode === 'sync') renderGuidedSync();
});
elements.fullAlbum.addEventListener('click', () => {if(state.current)openCatalogCollection('album',albumKey(state.current));});
elements.fullArtist.addEventListener('click', () => {if(state.current)openCatalogCollection('artist',artistKey(artistNames(state.current)[0]));});
history.replaceState({ ...(history.state || {}), piMusicLibrary: state.view, playlist: state.selectedPlaylist, search: elements.search.value }, '');
window.addEventListener('popstate', () => {
  setQueuePanel(false);
  closeLyricsEditor();
  setNowPlayingVisible(history.state?.piMusicView === 'now-playing');
  if (!state.nowPlayingOpen) {
    elements.search.value = history.state?.search || '';
    setView(history.state?.piMusicLibrary || 'playlists', history.state?.playlist || '', { restore: true });
  }
});
window.piMusicBack = () => {
  if (document.querySelector('#artworkSheet').open) document.querySelector('#artworkSheet').close();
  else if (document.querySelector('#playlistEditSheet').open) { if (!document.querySelector('#playlistEditClose').disabled) document.querySelector('#playlistEditSheet').close(); }
  else if (document.querySelector('#qualitySheet').open) { if (!document.querySelector('#qualityClose').disabled) document.querySelector('#qualitySheet').close(); }
  else if (document.querySelector('#soundSheet').open) document.querySelector('#soundSheet').close();
  else if (document.querySelector('#youtubeSheet').open) { if (!document.querySelector('#youtubeClose').disabled) document.querySelector('#youtubeSheet').close(); }
  else if (document.querySelector('#audioTrimSheet').open) { if (!document.querySelector('#trimClose').disabled) document.querySelector('#audioTrimSheet').close(); }
  else if (document.querySelector('#trackActionSheet').open) document.querySelector('#trackActionSheet').close();
  else if (document.querySelector('#versionSheet').open) document.querySelector('#versionSheet').close();
  else if (!elements.lyricsEditorBackdrop.hidden) closeLyricsEditor();
  else if (!elements.lyricsMenu.hidden) setLyricsMenu(false);
  else if (state.lyricsFullscreen) setLyricsFullscreen(false);
  else if (!elements.queuePanel.hidden) setQueuePanel(false);
  else if (state.nowPlayingOpen) closeNowPlaying();
  else if (document.body.classList.contains('has-management')) document.querySelector('#managementCloseButton').click();
  else if (state.view !== 'playlists') {
    if (history.state?.piMusicParent) history.back();
    else {
      const view = state.view === 'artist-albums' ? 'artist' : state.view === 'artist' ? 'artists' : state.view === 'album' ? 'albums' : 'playlists';
      const id = state.view === 'artist-albums' ? state.selectedPlaylist : '';
      elements.search.value='';
      history.replaceState({piMusicLibrary:view,playlist:id,search:''},'');
      setView(view,id,{restore:true});
    }
  }
  else return false;
  return true;
};
window.piMusicDownloadsChanged = () => reconcileOfflineTracks().catch(console.warn);
window.piMusicMediaAction = action => {
  if (action === 'next') nextTrack(1);
  else if (action === 'previous') nextTrack(-1);
  else if (action === 'pause') requestPause();
  else if (action === 'play') requestPlayback({explicit:true});
  else togglePlayback();
};
function syncNativeMedia() {
  if (state.current && window.PiMusicAndroid?.updateMedia) {
    window.PiMusicAndroid.updateMedia(state.current.title, state.current.artist,
      !elements.audio.paused, Math.round(elements.audio.currentTime * 1000),
      Math.round((Number.isFinite(elements.audio.duration) ? elements.audio.duration : 0) * 1000));
  }
}

elements.previous.addEventListener('click', () => nextTrack(-1));
elements.next.addEventListener('click', () => nextTrack(1));
elements.shuffleAll.addEventListener('click', () => {
  const tracks = state.view === 'playlists' ? state.tracks : visibleTracksForCurrentView();
  if (!tracks.length) return;
  state.shuffle = true;
  state.shuffleHistory = [];
  state.shuffleHistoryIndex = -1;
  localStorage.setItem('pi-music-shuffle', 'true');
  elements.shuffle.classList.add('is-active');
  playTrack(tracks[Math.floor(Math.random() * tracks.length)], tracks);
});
elements.shuffle.addEventListener('click', () => {
  state.shuffle = !state.shuffle;
  state.shuffleHistory = state.shuffle && state.current ? [state.current] : [];
  state.shuffleHistoryIndex = state.shuffleHistory.length - 1;
  if (state.shuffle && state.queueIndex >= 0) {
    const remaining = state.queue.splice(state.queueIndex + 1);
    state.queue.push(...shuffleTracks(remaining));
  }
  renderQueue();
  localStorage.setItem('pi-music-shuffle', String(state.shuffle));
  elements.shuffle.classList.toggle('is-active', state.shuffle);
});
elements.repeat.addEventListener('click', () => {
  state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
  reconcileCrossfade();
  localStorage.setItem('pi-music-repeat', state.repeat);
  elements.repeat.classList.toggle('is-active', state.repeat !== 'off');
  elements.repeat.classList.toggle('is-repeat-one', state.repeat === 'one');
});
elements.clearQueue.addEventListener('click', clearQueueAfterCurrent);
elements.queueToggle.addEventListener('click', () => setQueuePanel(elements.queuePanel.hidden));
elements.queueClose.addEventListener('click', () => setQueuePanel(false));
elements.queueBackdrop.addEventListener('click', () => setQueuePanel(false));
const pauseLyricsFollowing = () => {
  state.lyricsFollowPausedUntil = Date.now() + 8000;
  stopLyricsFollowAnimation();
};
// One track-swipe recognizer for the entire expanded player, including fullscreen lyrics.
const startPlayerSwipe = (event) => {
  state.lyricsSwipeStart = null;
  if (!event.isPrimary || event.button !== 0) return;
  state.lyricsSwipeTriggeredUntil = 0;
  if (!state.nowPlayingOpen || !state.current || !elements.queuePanel.hidden ||
      !elements.lyricsMenu.hidden || !elements.lyricsEditorBackdrop.hidden) return;
  // Leave native form controls, timeline seeking and the left-edge back gesture alone.
  if (event.target.closest('input, textarea, select, [contenteditable="true"]') ||
      (event.pointerType === 'touch' && event.clientX < 28)) return;
  if (elements.lyricsContent.contains(event.target)) pauseLyricsFollowing();
  state.lyricsSwipeStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
};
const finishPlayerSwipe = (event) => {
  const start = state.lyricsSwipeStart;
  if (!start || event.pointerId !== start.id) return;
  state.lyricsSwipeStart = null;
  if (!state.nowPlayingOpen || !elements.queuePanel.hidden || !elements.lyricsMenu.hidden ||
      !elements.lyricsEditorBackdrop.hidden) return;
  const horizontal = event.clientX - start.x;
  const vertical = event.clientY - start.y;
  if (Math.abs(horizontal) < 68 || Math.abs(horizontal) < Math.abs(vertical) * 1.35) return;
  state.lyricsSwipeTriggeredUntil = Date.now() + 350;
  nextTrack(horizontal < 0 ? 1 : -1);
};
elements.nowPlayingScroller.addEventListener('pointerdown', startPlayerSwipe, { passive: true });
window.addEventListener('pointerup', finishPlayerSwipe, { passive: true });
window.addEventListener('pointercancel', (event) => {
  if (state.lyricsSwipeStart?.id === event.pointerId) state.lyricsSwipeStart = null;
}, { passive: true });
// A swipe may synthesize a click on its initial button or lyric; do not activate it.
elements.nowPlayingScroller.addEventListener('click', (event) => {
  if (event.detail !== 0 && Date.now() < state.lyricsSwipeTriggeredUntil) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
elements.lyricsContent.addEventListener('touchstart', pauseLyricsFollowing, { passive: true });
elements.lyricsContent.addEventListener('wheel', pauseLyricsFollowing, { passive: true });
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (document.querySelector('#artworkSheet').open) document.querySelector('#artworkSheet').close();
  else if (document.querySelector('#playlistEditSheet').open) { if (!document.querySelector('#playlistEditClose').disabled) document.querySelector('#playlistEditSheet').close(); }
  else if (document.querySelector('#qualitySheet').open) { if (!document.querySelector('#qualityClose').disabled) document.querySelector('#qualitySheet').close(); }
  else if (document.querySelector('#soundSheet').open) document.querySelector('#soundSheet').close();
  else if (document.querySelector('#youtubeSheet').open) { if (!document.querySelector('#youtubeClose').disabled) document.querySelector('#youtubeSheet').close(); }
  else if (document.querySelector('#audioTrimSheet').open) { if (!document.querySelector('#trimClose').disabled) document.querySelector('#audioTrimSheet').close(); }
  else if (document.querySelector('#trackActionSheet').open) document.querySelector('#trackActionSheet').close();
  else if (document.querySelector('#versionSheet').open) document.querySelector('#versionSheet').close();
  else if (!elements.lyricsEditorBackdrop.hidden) closeLyricsEditor();
  else if (!elements.lyricsMenu.hidden) setLyricsMenu(false);
  else if (state.lyricsFullscreen) setLyricsFullscreen(false);
  else if (!elements.queuePanel.hidden) setQueuePanel(false);
  else if (state.nowPlayingOpen) closeNowPlaying();
});
elements.rescan.addEventListener('click', async () => {
  elements.rescan.classList.add('is-loading');
  try {
    await fetch('/api/library/rescan', { method: 'POST' });
    await loadLibrary();
  } finally {
    elements.rescan.classList.remove('is-loading');
  }
});
elements.seek.addEventListener('input', () => {
  if (Number.isFinite(elements.audio.duration)) {
    elements.audio.currentTime = (Number(elements.seek.value) / 1000) * elements.audio.duration;
  }
});

function showPlaybackError(message) {
  const notice = document.querySelector('#playbackNotice');
  notice.textContent = message; notice.hidden = false;
}
elements.audio.addEventListener('error', handleTrackError);
elements.audio.addEventListener('play', () => {
  state.playbackWanted = true;
  if (activeCrossfade && !elements.audio.paused) activeCrossfade.wanted = true;
  document.querySelector('#playbackNotice').hidden = true;
  refreshMediaState();
  syncPlayButton();
  syncNativeMedia();
  persistPlaybackSession();
  syncLyricsEditorPlayButton();
});
elements.audio.addEventListener('pause', () => {
  if(state.current&&state.playbackWanted&&!elements.audio.ended&&!pendingSeek)state.audioInterruption={generation:playbackGeneration,position:elements.audio.currentTime||0,manualResume:navigator.audioSession?.state!=='interrupted'};
  if (activeCrossfade?.ready && elements.audio.paused && !elements.audio.ended && !elements.audio.error && !state.playbackWanted) activeCrossfade.wanted = false;
  refreshMediaState();
  syncPlayButton();
  syncNativeMedia();
  persistPlaybackSession();
  syncLyricsEditorPlayButton();
});
elements.audio.addEventListener('loadedmetadata', () => {
  if (activeCrossfade) { activeCrossfade.ready = true; updateCrossfadeStatus(); }
  if (pendingSeek?.generation === playbackGeneration) {
    boundedSeek(elements.audio, pendingSeek.position);
    pendingSeek = null;
  }
  elements.duration.textContent = formatTime(elements.audio.duration);
  refreshMediaState();
});
for (const event of ['playing', 'durationchange', 'seeked', 'ratechange']) {
  elements.audio.addEventListener(event, refreshMediaState);
}
function refreshPlaybackUI() {
  if (!state.current) return;
  refreshMediaState();
  syncPlayButton();
  syncLyricsEditorPlayButton();
  elements.elapsed.textContent = formatTime(elements.audio.currentTime);
  elements.duration.textContent = formatTime(elements.audio.duration || state.current.duration || 0);
  const progress = Number.isFinite(elements.audio.duration) && elements.audio.duration > 0
    ? Math.min(1, elements.audio.currentTime / elements.audio.duration) : 0;
  elements.seek.value = String(Math.round(progress * 1000));
  elements.miniProgress.style.transform = 'scaleX(' + progress + ')';
  syncActiveLyric(true);
}
elements.audio.addEventListener('timeupdate', () => {
  if (state.sleepTimer?.check()) return;
  if (elements.audio.currentTime > 5) skipFailures.clear();
  persistPlaybackSession({ throttle: true });
  if (document.hidden && !window.PiMusicAndroid) {
    if (Date.now() - lastMediaUpdate >= 1000) { lastMediaUpdate = Date.now(); refreshMediaState(); }
    return;
  }
  elements.elapsed.textContent = formatTime(elements.audio.currentTime);
  updateLyricsSyncClock();
  syncNativeMedia();
  const progress = Number.isFinite(elements.audio.duration) && elements.audio.duration > 0
    ? elements.audio.currentTime / elements.audio.duration
    : 0;
  elements.seek.value = String(Math.round(progress * 1000));
  elements.miniProgress.style.transform = `scaleX(${progress})`;
  syncActiveLyric();
  if (Date.now() - lastMediaUpdate >= 1000) {
    lastMediaUpdate = Date.now();
    refreshMediaState();
  }
});
elements.audio.addEventListener('ended', () => {
  if (state.sleepTimer?.check(true)) return;
  if (state.repeat === 'one') {
    boundedSeek(elements.audio, 0);
    requestPlayback();
  } else if (!nextTrack(1, { automatic: true })) {
    state.playbackWanted = false;
    state.audioInterruption = null;
    refreshMediaState();
    syncPlayButton();
    persistPlaybackSession();
  }
});

configureAudioSession(navigator);
function registerMusicControls() {
  registerMediaActions(navigator.mediaSession, {
    // iOS prioritizes time skips over track navigation when both are registered.
    seekbackward: null,
    seekforward: null,
    play: () => requestPlayback({explicit:true}),
    pause: requestPause,
    stop: requestPause,
    previoustrack: () => nextTrack(-1),
    nexttrack: () => nextTrack(1),
    seekto: details => { boundedSeek(elements.audio, details.seekTime); refreshMediaState(); },
  });
}
registerMusicControls();
// Explicit Audio Session interruptions (calls, Siri, notifications, etc.).
// Only resume if playback was requested and no user pause or track change intervened.
try {
  navigator.audioSession?.addEventListener('statechange', () => {
    if (!state.current) return;
    if (navigator.audioSession.state === 'interrupted') {
      if (state.playbackWanted) {
        state.audioInterruption = { generation: playbackGeneration, position: pendingSeek?.position ?? pendingNetworkRetry?.position ?? elements.audio.currentTime ?? 0 };
        persistPlaybackSession();
        refreshMediaState();
      }
      return;
    }
    const interrupted = state.audioInterruption;
    if (['active', 'inactive'].includes(navigator.audioSession.state) && state.playbackWanted &&
        interrupted?.generation === playbackGeneration && !interrupted.manualResume && elements.audio.paused && !elements.audio.ended) {
      requestPlayback({ forceRecovery: true });
    }
  });
} catch {}
// Some WebKit versions establish the active media session only after playback.
elements.audio.addEventListener('playing',()=>{state.audioInterruption=null;registerMusicControls();});
elements.audio.addEventListener('playing',()=>{if(state.current)updateMediaSession(state.current);});
elements.audio.addEventListener('playing', prefetchCrossfade);
document.querySelector('#crossfadeSeconds').addEventListener('input', event => {
  crossfadeSeconds = normalizeCrossfade(event.target.value);
  try { localStorage.setItem('pi-music-crossfade', String(crossfadeSeconds)); } catch {}
  reconcileCrossfade();
  updateCrossfadeStatus();
});
updateCrossfadeStatus();
document.querySelector('#crossfadeSettings').addEventListener('toggle',()=>{if(!elements.lyricsMenu.hidden)positionLyricsMenu();});

elements.shuffle.classList.toggle('is-active', state.shuffle);
elements.repeat.classList.toggle('is-active', state.repeat !== 'off');
elements.repeat.classList.toggle('is-repeat-one', state.repeat === 'one');
elements.offlineOnly.classList.toggle('is-active', state.offlineOnly);
elements.offlineOnly.setAttribute('aria-pressed', String(state.offlineOnly));
setLyricsBackground(state.lyricsBackground, false);
setLyricsFullscreen(false);
syncLyricsEditorPlayButton();
hydrateLyricsCache();
let storedSound;try{storedSound=JSON.parse(localStorage.getItem('pi-music-sound-v1'));}catch{}
state.soundProfile=validSound(storedSound || {normalize:true});
state.sleepTimer=createSleepTimer({onStop:()=>{requestPause();showTrackFeedback('Temporizador finalizado');}});
function applySoundProfile(profile){
  state.soundProfile=profile;try{localStorage.setItem('pi-music-sound-v1',JSON.stringify(profile));}catch{}
  if(!state.current)return;
  const requested=soundUrl(state.current,profile,navigator.onLine&&!state.offlineOnly);
  const url=soundReadiness.select(requested);
  if(requested&&!url)soundReadiness.warm(requested);
  if(url===state.activeSoundUrl && !activeCrossfade)return;
  const playing=!elements.audio.paused && !elements.audio.ended || state.playbackWanted;
  const position=pendingSeek?.position ?? elements.audio.currentTime;
  activeCrossfade=null;prefetchedCrossfade='';state.activeSoundUrl=url;pendingNetworkRetry=null;state.audioInterruption=null;
  pendingSeek={generation:++playbackGeneration,position:Number.isFinite(position)?Math.max(0,position):0};
  elements.audio.src=url||state.current.streamUrl;updateCrossfadeStatus();
  if(playing)requestPlayback();else requestPause();
}
elements.audio.addEventListener('playing',()=>{
  if(!navigator.onLine||state.offlineOnly||!soundEnabled(state.soundProfile))return;
  const index=state.repeat==='one'?state.queueIndex:nextQueueIndex(state.queue,state.queueIndex,1,state.repeat,true,state.offlineIds);
  const next=state.queue[index];
  // Play the original instantly on cold cache; prepare the following track
  // without changing the source or position of the track already playing.
  soundReadiness.warm(soundUrl(next||state.current,state.soundProfile,true));
});
initSoundPanel({getProfile:()=>state.soundProfile,applyProfile:applySoundProfile,timer:state.sleepTimer,notify:showTrackFeedback,getLockMode:()=>lockScreenMode,setLockMode:mode=>{if(!['auto','native','rich'].includes(mode))return;lockScreenMode=mode;try{localStorage.setItem('pi-music-lockscreen-v1',mode);}catch{}if(state.current)updateMediaSession(state.current);registerMusicControls();}});
const qualityPanel=initQualityPanel({onTrack:id=>{const track=state.tracks.find(t=>t.id===id);if(!track)return;setView('songs');elements.search.value=track.title;renderCurrentView();}});
const playlistEditor=initPlaylistEditor({getPlaylists:()=>state.playlists,getView:()=>({view:state.view,name:state.selectedPlaylist}),refresh:loadLibrary,notify:showTrackFeedback,openPlaylist:name=>openCatalogCollection('playlist',name)});
initYoutubePanel({refresh:loadLibrary,notify:showTrackFeedback,initialQuery:()=>elements.search.value});
renderQueue();
loadLibrary().catch((error) => {
  elements.summary.textContent = 'No se pudo cargar la biblioteca';
  console.error(error);
});

if (
  'serviceWorker' in navigator &&
  (window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname))
) {
  // Check for a fresh shell on reopening. Never reload while a song is playing.
  let hasController=Boolean(navigator.serviceWorker.controller),pendingShellUpdate=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(hasController)pendingShellUpdate=true;
    hasController=true;
    if(pendingShellUpdate&&navigator.onLine&&!document.hidden&&elements.audio.paused&&!state.playbackWanted)location.reload();
  });
  navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).then(registration=>{
    registration.update().catch(()=>{});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden||!navigator.onLine)return;
      if(pendingShellUpdate&&elements.audio.paused&&!state.playbackWanted)location.reload();
      else registration.update().catch(()=>{});
    });
  }).catch(console.warn);
}

async function changeCollectionDownloads(remove) {
  if (state.bulkBusy) return;
  const tracks = [...state.filtered];
  if (!tracks.length) return;
  if (remove && !confirm(`¿Eliminar las descargas de estas ${tracks.length} canciones de este dispositivo?`)) return;
  const native = Boolean(window.PiMusicAndroid?.downloadTrack);
  if (!native && (!window.isSecureContext || !('caches' in window))) {
    alert('Para guardar una playlist completa, usa el APK actualizado o la conexión HTTPS.'); return;
  }
  state.bulkBusy = true;
  const status = document.querySelector('#collectionStatus');
  const buttons = document.querySelectorAll('#collectionActions button');
  buttons.forEach(button => button.disabled = true);
  let failed = 0;
  try {
    const cache = native ? null : await caches.open('pi-music-media-v2');
    for (const [index, track] of tracks.entries()) {
      status.textContent = `${remove ? 'Eliminando' : 'Guardando'} ${index + 1} / ${tracks.length}`;
      try {
        if (native) {
          const ok = remove ? (await removeOfflineDownload(track), true)
            : window.PiMusicAndroid.downloadTrack(track.id, track.streamUrl, track.title);
          if (!ok) throw new Error('Descarga no aceptada');
        } else if (remove) {
          await cache.delete(track.streamUrl); state.offlineIds.delete(track.id);
        } else if (!state.offlineIds.has(track.id)) {
          const response = await fetch(track.streamUrl);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          await cache.put(track.streamUrl, response); state.offlineIds.add(track.id);
        }
      } catch { failed++; }
    }
    saveOfflineIds();
    await reconcileOfflineTracks();
    status.textContent = failed ? `${failed} canciones no se pudieron procesar. Puedes reintentar.`
      : native && !remove ? 'Descargas en curso. Verás el progreso en las notificaciones.'
      : remove ? 'Descargas eliminadas de este dispositivo.' : 'Canciones guardadas en este dispositivo.';
  } finally {
    state.bulkBusy = false; buttons.forEach(button => button.disabled = false);
  }
}
document.querySelector('#playCollection').addEventListener('click',()=>{
  const tracks = visibleTracksForCurrentView();
  if(tracks.length)playTrack(tracks[0],tracks,{openDetails:true});
});
document.querySelector('#downloadCollection').addEventListener('click', () => changeCollectionDownloads(false).catch(console.warn));
document.querySelector('#removeCollection').addEventListener('click', () => changeCollectionDownloads(true).catch(console.warn));
let backGesture = null;
document.addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch' && event.clientX < 28) backGesture = { x: event.clientX, y: event.clientY };
}, { passive: true });
document.addEventListener('pointerup', event => {
  if (!backGesture) return;
  const dx = event.clientX - backGesture.x, dy = event.clientY - backGesture.y;
  backGesture = null;
  if (dx > 90 && Math.abs(dy) < 55) window.piMusicBack();
}, { passive: true });
document.addEventListener('pointercancel', () => backGesture = null, { passive: true });

const skipFailures = new Set();
let checkingTrackError = false;
async function handleTrackError() {
  if (!state.current) return;
  if (state.activeSoundUrl && fallbackSound()) return;
  if (activeCrossfade && fallbackCrossfade(activeCrossfade.wanted)) return;
  if (checkingTrackError) return;
  const track = state.current;
  const code = elements.audio.error?.code;
  const generation = playbackGeneration;
  refreshMediaState();
  if (code === 1) { showPlaybackError('Reproducción interrumpida. Pulsa reproducir para reintentar.'); return; }
  if (!navigator.onLine || code === 2) {
    pendingNetworkRetry = { generation, position: elements.audio.currentTime };
    showPlaybackError('Error de conexión. Cuando vuelva la red, pulsa reproducir para continuar desde la misma posición.'); return;
  }
  checkingTrackError = true;
  try {
    const response = await fetch(track.streamUrl, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    if (state.current !== track || generation !== playbackGeneration) return;
    if (response.status >= 500 || response.status === 429 || response.status === 401 || response.status === 403) {
      showPlaybackError('El servidor no está disponible. Reintenta más tarde.'); return;
    }
    if (!(response.ok || response.status === 404 || response.status === 410)) {
      showPlaybackError('No se pudo comprobar la canción. Reintenta.'); return;
    }
    skipFailures.add(track.id);
    const limit = state.settings.autoSkipLimit || 3;
    if (!state.settings.autoSkip || skipFailures.size >= limit) {
      showPlaybackError(`Canción no disponible${state.settings.autoSkip ? ' · límite de saltos alcanzado' : ''}. Elige otra o reintenta.`); return;
    }
    const nextIndex = state.queue.findIndex((item, index) => index > state.queueIndex && !skipFailures.has(item.id));
    if (nextIndex < 0) { showPlaybackError('No quedan canciones disponibles en la cola.'); return; }
    checkingTrackError = false;
    playTrack(state.queue[nextIndex], state.queue, { queueIndex: nextIndex });
  } catch { if (generation === playbackGeneration) showPlaybackError('Error de conexión. Reintenta cuando vuelva el servidor.'); }
  finally { checkingTrackError = false; }
}
function applySharedSettings(settings) {
  if (Object.entries(settings).every(([key, value]) => JSON.stringify(state.settings[key]) === JSON.stringify(value))) return;
  const groupingChanged = settings.hideDuplicates !== undefined && settings.hideDuplicates !== state.settings.hideDuplicates;
  const sortChanged = settings.sortOrder !== undefined && settings.sortOrder !== state.settings.sortOrder;
  state.settings = { ...state.settings, ...settings };
  window.piMusicSettings = state.settings;
  state.playlistSort = state.settings.sortOrder === 'title' ? 'alphabetical' : state.settings.sortOrder === 'artist' ? 'artist' : 'spotify';
  elements.playlistSort.value = state.playlistSort;
  document.documentElement.dataset.theme = state.settings.theme || 'dark';
  if (groupingChanged) { dedupeCache = new WeakMap(); buildPlaylists(); }
  if (groupingChanged || sortChanged) renderCurrentView();
}
window.addEventListener('pi-settings-changed', event => applySharedSettings(event.detail));
window.addEventListener('pi-library-changed', () => loadLibrary().catch(console.warn));
async function reloadSharedSettings() {
  try {
    const response = await fetch('/api/settings', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Ajustes no disponibles');
    const settings = await response.json();
    try { localStorage.setItem('pi-music-shared-settings-cache', JSON.stringify(settings)); } catch {}
    applySharedSettings(settings);
  } catch (error) {
    try { const cached = JSON.parse(localStorage.getItem('pi-music-shared-settings-cache')); if (cached) applySharedSettings(cached); } catch {}
    console.warn(error);
  }
}
reloadSharedSettings();
let lastSharedRefresh = Date.now();
async function refreshSharedState() {
  if (document.hidden || !navigator.onLine || Date.now() - lastSharedRefresh < 30000) return;
  lastSharedRefresh = Date.now();
  await Promise.allSettled([reloadSharedSettings(), (async () => {
    const response = await fetch('/api/library/revision', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) return;
    const { revision } = await response.json();
    if (revision !== loadedLibraryRevision) await loadLibrary();
  })()]);
}
document.addEventListener('visibilitychange', refreshSharedState);
window.addEventListener('focus', refreshSharedState);
setInterval(refreshSharedState, 60000);
