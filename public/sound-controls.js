export const soundPresets = {
  Plano:[0,0,0,0,0,0,0], Graves:[5,4,1,0,0,1,1], Vocal:[-2,-1,1,3,4,1,0],
  Rock:[4,2,-1,0,2,4,2], Suave:[0,1,2,0,-1,-3,-3], Coche:[3,2,0,1,2,1,0],
};
export function validSound(value) {
  return { normalize:value?.normalize===true, bands:Array.from({length:7},(_,i)=>Math.max(-8,Math.min(8,Math.round(Number(value?.bands?.[i])||0)))) };
}
export function soundEnabled(profile) { return Boolean(profile && (profile.normalize || profile.bands?.some(Boolean))); }
export function soundUrl(track, profile, online=true) {
  if(!online||!soundEnabled(profile)||!track?.id||track.duration>1200)return null;
  const p=validSound(profile);
  const query=new URLSearchParams({profile:[p.normalize?1:0,...p.bands].join(',')});
  if(track.trimToken)query.set('trim',track.trimToken);
  if(track.audioRevision)query.set('v',track.audioRevision);
  return '/api/tracks/'+encodeURIComponent(track.id)+'/sound?'+query;
}
// A cold cache never blocks the audio element. Ready entries are requested
// cache-only; eviction is handled by the existing original-stream fallback.
export function createSoundReadiness({prepare=url=>fetch(url,{method:'HEAD',cache:'no-store',signal:AbortSignal.timeout(100000)}),now=Date.now,maxReady=8}={}) {
  const ready=new Map();
  let pending=null;
  function select(url) {
    if(!url||!ready.has(url))return null;
    if(now()-ready.get(url)>120000){ready.delete(url);return null;}
    return url+'&cached=1';
  }
  function warm(url) {
    if(!url||select(url)||pending)return Promise.resolve(false);
    pending=url;
    return Promise.resolve().then(()=>prepare(url)).then(r=>{
      if(!r.ok)return false;
      ready.delete(url);ready.set(url,now());
      while(ready.size>maxReady)ready.delete(ready.keys().next().value);
      return true;
    }).catch(()=>false).finally(()=>{pending=null;});
  }
  function forget(url){if(url)ready.delete(url.replace(/&cached=1$/,''));}
  return {select,warm,forget};
}
export function createSleepTimer({now=Date.now,onStop=()=>{},onChange=()=>{}}={}) {
  let deadline=0, end=false;
  const snapshot=()=>({deadline,end,remaining:deadline?Math.max(0,deadline-now()):0});
  function clear(){deadline=0;end=false;onChange(snapshot());}
  function set(value){if(value==='end'){deadline=0;end=true;}else{const min=Number(value);deadline=Number.isFinite(min)&&min>0&&min<=180?now()+min*60000:0;end=false;}onChange(snapshot());}
  function check(ended=false){if((deadline&&now()>=deadline)||(end&&ended)){clear();onStop();return true;}return false;}
  return {set,clear,check,snapshot};
}
export function initSoundPanel({getProfile,applyProfile,timer,notify,getLockMode,setLockMode}) {
  const $=id=>document.getElementById(id);
  const sheet=$('soundSheet'), eq=$('eqBands'), normalization=$('soundNormalize'), preset=$('soundPreset');
  const status=$('sleepStatus');
  const sliders=[60,150,400,1000,2400,6000,12000].map((f,i)=>{
    const label=document.createElement('label'),name=document.createElement('span'),range=document.createElement('input'),out=document.createElement('output');
    name.textContent=f>=1000?(f/1000)+' kHz':f+' Hz';range.type='range';range.min='-8';range.max='8';range.step='1';range.setAttribute('aria-label',name.textContent);range.value='0';
    range.oninput=()=>{out.textContent=(Number(range.value)>0?'+':'')+range.value+' dB';preset.value='Personalizado';};
    out.textContent='0 dB';label.append(name,range,out);eq.append(label);return {range,out};
  });
  const fill=bands=>sliders.forEach(({range,out},i)=>{range.value=String(bands[i]);out.textContent=(bands[i]>0?'+':'')+bands[i]+' dB';});
  function refreshTimer(){const t=timer.snapshot();status.textContent=t.end?'Al finalizar la canción':t.deadline?'Restan '+Math.ceil(t.remaining/60000)+' min':'Desactivado';}
  function open(){if(sheet.open)return;$('iosLockMode').value=getLockMode();const p=validSound(getProfile());normalization.checked=p.normalize;fill(p.bands);preset.value=Object.keys(soundPresets).find(k=>soundPresets[k].every((v,i)=>v===p.bands[i]))||'Personalizado';refreshTimer();sheet.showModal();}
  $('soundOpen').onclick=open;$('soundMenuOpen').onclick=open;$('soundClose').onclick=()=>sheet.close();
  preset.onchange=()=>{if(soundPresets[preset.value])fill(soundPresets[preset.value]);};
  $('iosLockMode').onchange=()=>{setLockMode($('iosLockMode').value);notify('Preferencia de pantalla bloqueada guardada');};
  $('soundSave').onclick=()=>{const p=validSound({normalize:normalization.checked,bands:sliders.map(x=>Number(x.range.value))});sheet.close();applyProfile(p);notify('Ajustes de sonido guardados');};
  $('sleepSet').onclick=()=>{timer.set($('sleepDuration').value);refreshTimer();};
  $('sleepCancel').onclick=()=>{timer.clear();refreshTimer();};
  setInterval(()=>{timer.check();if(sheet.open)refreshTimer();},1000);
  document.addEventListener('visibilitychange',()=>timer.check());window.addEventListener('pageshow',()=>timer.check());
}
export function initYoutubePanel({refresh,notify,initialQuery}) {
  const $=id=>document.getElementById(id), sheet=$('youtubeSheet'), form=$('youtubeForm'), list=$('youtubeResults'),status=$('youtubeStatus');
  let busy=false, searchGeneration=0, selected=null, selectedButton=null;
  const editor=$('youtubeImportForm'), name=$('youtubeImportTitle'), artist=$('youtubeImportArtist'), confirm=$('youtubeConfirmImport');
  function clearSelection(){selected=null;selectedButton=null;editor.hidden=true;$('youtubeAuthorized').checked=false;}
  $('youtubeCancelImport').onclick=()=>{if(!busy){clearSelection();status.textContent='Selecciona otro resultado.';}};
  editor.onsubmit=async e=>{
    e.preventDefault();if(busy||!selected)return;
    if(!$('youtubeAuthorized').checked){status.textContent='Confirma que tienes permiso para descargar el audio.';return;}
    if(!name.value.trim()||!artist.value.trim()){status.textContent='Completa título y artista.';return;}
    busy=true;confirm.disabled=true;$('youtubeClose').disabled=true;$('youtubeSearch').disabled=true;$('youtubeCancelImport').disabled=true;
    status.textContent='Descargando y convirtiendo a MP3…';
    try{
      const r=await request('/api/youtube/import',{id:selected.id,title:name.value.trim(),artist:artist.value.trim(),authorized:true},210000);
      if(selectedButton){selectedButton.textContent='Importado';selectedButton.disabled=true;}
      clearSelection();
      try{await refresh();status.textContent=r.existing?'Ya estaba en la biblioteca.':r.refreshPending?'MP3 guardado. Actualiza la biblioteca para verlo.':'Guardado en la playlist YouTube.';}catch{status.textContent='MP3 guardado. Actualiza la biblioteca para verlo.';}
      notify('Importación disponible en YouTube');
    }catch(error){status.textContent=error.message;}
    finally{busy=false;confirm.disabled=false;$('youtubeClose').disabled=false;$('youtubeSearch').disabled=false;$('youtubeCancelImport').disabled=false;}
  };
  async function request(url,body,timeout) {
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','x-pi-music-action':'1'},body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
    const data=await r.json();if(!r.ok)throw Error(data.error||'No se pudo completar la operación.');return data;
  }
  function show(items) {
    list.replaceChildren();
    for(const item of items){
      const row=document.createElement('article'),title=document.createElement('strong'),meta=document.createElement('small'),link=document.createElement('a'),button=document.createElement('button');
      row.className='youtube-result';title.textContent=item.title;meta.textContent=item.artist+(item.duration?' · '+Math.floor(item.duration/60)+':'+String(Math.floor(item.duration%60)).padStart(2,'0'):'');
      link.textContent='Ver en YouTube';link.href='https://www.youtube.com/watch?v='+encodeURIComponent(item.id);link.target='_blank';link.rel='noopener noreferrer';
      button.type='button';button.textContent='Importar MP3';button.className='pill-button secondary';
      button.onclick=()=>{
        if(busy)return;
        selected=item;selectedButton=button;name.value=item.title;artist.value=item.artist;
        editor.hidden=false;status.textContent='Revisa el título y artista y confirma la importación.';
        editor.scrollIntoView({block:'nearest',behavior:'smooth'});
      };
      row.append(title,meta,link,button);list.append(row);
    }
  }
  $('youtubeOpen').onclick=()=>{if(!sheet.open){$('youtubeQuery').value=initialQuery()||'';clearSelection();list.replaceChildren();status.textContent='Busca una canción o pega su enlace de YouTube.';sheet.showModal();}};
  $('youtubeClose').onclick=()=>{if(!busy){searchGeneration++;sheet.close();}};
  sheet.oncancel=e=>{if(busy)e.preventDefault();else searchGeneration++;};
  form.onsubmit=async e=>{
    e.preventDefault();if(busy)return;const q=$('youtubeQuery').value.trim();if(q.length<2)return;
    const generation=++searchGeneration;clearSelection();list.replaceChildren();status.textContent='Buscando…';$('youtubeSearch').disabled=true;
    try{
      let id=null;
      try{const u=new URL(q);if(['youtube.com','www.youtube.com','m.youtube.com'].includes(u.hostname))id=u.searchParams.get('v');else if(u.hostname==='youtu.be')id=u.pathname.slice(1);}catch{}
      if(id&&/^[A-Za-z0-9_-]{11}$/.test(id)){show([{id,title:'Vídeo de YouTube',artist:'YouTube',duration:0}]);status.textContent='Edita el título y artista al importar.';return;}
      const r=await request('/api/youtube/search',{query:q},55000);if(generation!==searchGeneration)return;show(r.items);status.textContent=r.items.length?r.items.length+' resultados':'No se encontraron resultados.';
    }catch(error){if(generation===searchGeneration)status.textContent=error.message;}
    finally{$('youtubeSearch').disabled=false;}
  };
}
