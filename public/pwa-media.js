// Browser media integration. Unsupported WebKit features must not break playback.
export function configureAudioSession(nav) {
  try { if (nav.audioSession && nav.audioSession.type !== 'playback') nav.audioSession.type = 'playback'; } catch {}
}

export function registerMediaActions(session, actions) {
  if (!session) return;
  for (const [action, handler] of Object.entries(actions)) {
    try { session.setActionHandler(action, handler); } catch {}
  }
}

export function syncMediaState(session, audio, hasTrack) {
  if (!session) return;
  try { session.playbackState = !hasTrack ? 'none' : audio.paused || audio.ended ? 'paused' : 'playing'; } catch {}
  try {
    if (!hasTrack || !Number.isFinite(audio.duration) || audio.duration <= 0) {
      session.setPositionState();
      return;
    }
    session.setPositionState({
      duration: audio.duration,
      position: Math.min(audio.duration, Math.max(0, Number.isFinite(audio.currentTime) ? audio.currentTime : 0)),
      playbackRate: Number.isFinite(audio.playbackRate) && audio.playbackRate > 0 ? audio.playbackRate : 1,
    });
  } catch {}
}

export function nextQueueIndex(queue, current, direction, repeat, online, offlineIds) {
  if (!queue.length || current < 0 || current >= queue.length || ![-1, 1].includes(direction)) return -1;
  let index = current;
  for (let count = 0; count < queue.length; count++) {
    index += direction;
    if (index < 0 || index >= queue.length) {
      if (repeat !== 'all') return -1;
      index = (index + queue.length) % queue.length;
    }
    if (online || offlineIds.has(queue[index].id)) return index;
  }
  return -1;
}

export function boundedSeek(audio, seconds) {
  if (!Number.isFinite(seconds) || !Number.isFinite(audio.duration) || audio.duration <= 0) return false;
  audio.currentTime = Math.min(audio.duration, Math.max(0, seconds));
  return true;
}

export function normalizeCrossfade(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, Math.min(12, Math.round(seconds))) : 0;
}

export function planCrossfade(queue, index, repeat, seconds, online = true, offlineOnly = false) {
  seconds = normalizeCrossfade(seconds);
  if (!seconds || !online || offlineOnly || repeat === 'one') return null;
  const current = queue[index];
  const nextIndex = nextQueueIndex(queue, index, 1, repeat, true, new Set());
  const following = queue[nextIndex];
  if (!current || !following || current.trimToken || following.trimToken || current.id === following.id ||
      !Number.isFinite(current.duration) || !Number.isFinite(following.duration) ||
      current.duration < 2 * seconds + 2 || current.duration > 600 ||
      following.duration < seconds + 2) return null;
  return {
    currentId: current.id, nextId: following.id, seconds,
    url: '/api/crossfade/' + encodeURIComponent(current.id) + '/' +
      encodeURIComponent(following.id) + '/' + seconds,
  };
}

export function crossfadeStartOffset(plan, current, next, automatic) {
  return automatic && plan?.ready && plan.currentId === current?.id && plan.nextId === next?.id
    ? plan.seconds : 0;
}


export function useNativeLockScreen(nav,standalone=false,mode='auto') {
  // Preserve title, artist and artwork by default on every platform.
  // Native identity is an explicit opt-in workaround, not a proven routing fix.
  return mode==='native';
}
export function updateLockScreenMetadata(session,track,nativeMode,baseUrl,makeMetadata=value=>new MediaMetadata(value)){
  if(!session)return;
  try {
    if(nativeMode||!track) {session.metadata=null;return;}
    session.metadata=makeMetadata({title:track.title||'',artist:track.artist||'',album:track.album||'',
      artwork:[{src:new URL(track.coverUrl||'/icon.svg',baseUrl).href}]});
  }catch(error){console.warn('Media metadata unavailable',error);}
}

// A browser may leave play() pending indefinitely after an interruption.
export function boundedMediaPlay(audio,{timeout=8000,setTimer=setTimeout,clearTimer=clearTimeout}={}){
 let timer;
 const attempt=new Promise((resolve,reject)=>{
  try{Promise.resolve(audio.play()).then(resolve,reject);}catch(error){reject(error);}
 });
 const deadline=new Promise((_,reject)=>{timer=setTimer(()=>reject(Object.assign(new Error('Audio start timed out'),{name:'MediaStartTimeout'})),timeout);});
 return Promise.race([attempt,deadline]).finally(()=>clearTimer(timer));
}
