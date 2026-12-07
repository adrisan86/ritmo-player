// Administrative navigation is loaded only when the gear is opened.
export function mountAdminCenter({fetchJson,showNotice}){
 const shell=document.querySelector('.management-shell');
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 const btn=(label,fn,cls='pill-button secondary')=>{const b=el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;};
 const section=(title)=>{const s=el('section','management-section admin-panel');s.append(el('h3','',title));return s;};
 const fmt=n=>Number(n||0).toLocaleString('es-ES');
 const size=n=>Number.isFinite(n)?(n/1073741824).toLocaleString('es-ES',{maximumFractionDigits:2})+' GiB':'—';
 const nav=el('nav','admin-tabs');nav.setAttribute('aria-label','Administración');
 const host=el('div','admin-pages');
 shell.querySelector('#managementNotice').after(nav,host);
 shell.classList.add('admin-desktop-layout');
 const pages=new Map(),buttons=new Map();
 const sections=[['overview','Resumen'],['songs','Canciones'],['downloads','Descargas'],['errors','Incidencias'],['playlists','Playlists'],['metadata','Metadatos'],['lyrics','Letras'],['storage','Almacenamiento'],['automation','Automatización'],['settings','Ajustes']];
 let active='overview',summary=null,status=null,generation=0,busy=false,selected=new Set(),currentItems=[];
 const query={q:'',filter:'all',sort:'title',dir:'asc',page:1,pageSize:30};
 for(const [id,title] of sections){
  const page=el('div','admin-page');page.hidden=true;page.dataset.adminPage=id;pages.set(id,page);host.append(page);
  const b=btn(title,()=>selectPage(id),'admin-tab');b.setAttribute('aria-pressed','false');buttons.set(id,b);nav.append(b);
 }
 function move(selector,id){const n=shell.querySelector(selector);if(n)pages.get(id).append(n);}
 move('.management-status-grid','overview');move('[aria-labelledby=downloadsTitle]','downloads');move('[aria-labelledby=failuresTitle]','errors');move('[aria-labelledby=playlistsManagementTitle]','playlists');move('[aria-labelledby=lyricsManagementTitle]','lyrics');move('#managementLogsDetails','automation');move('.pi-settings','settings');
 const overview=section('Biblioteca y actividad');const overviewStats=el('div','admin-metrics');const overviewMessage=el('p','management-help');overview.append(overviewStats,overviewMessage);pages.get('overview').append(overview);
 const jump=el('div','management-actions');for(const [id,label] of [['songs','Gestionar canciones'],['errors','Revisar incidencias'],['metadata','Revisar metadatos'],['downloads','Ver descargas']])jump.append(btn(label,()=>selectPage(id)));overview.append(jump);
 const downloads=section('Estado de la cola');const queueSummary=el('div','admin-metrics');const downloadInfo=el('p','management-help');const downloadHistory=el('div','admin-list');downloads.append(queueSummary,downloadInfo,el('h4','','Últimos errores registrados'),downloadHistory);pages.get('downloads').append(downloads);
 const automation=section('Tareas del servidor');const automationRows=el('div','admin-list');automation.append(automationRows);pages.get('automation').prepend(automation);
 const meta=section('Calidad de metadatos');const metaStats=el('div','admin-metrics');meta.append(metaStats,el('p','management-help','Los cambios se guardan en el servidor y se aplican al reproductor. No se sobrescriben los archivos de audio. Las coincidencias de artista y título son candidatos, no duplicados confirmados.'));
 const metaButtons=el('div','management-actions');for(const [filter,label] of [['missing-track','Sin número de pista'],['missing-year','Sin año'],['missing-artist','Sin artista'],['duplicates','Posibles duplicados'],['artwork-suspect','Carátulas sospechosas'],['artwork-missing','Sin carátula'],['artwork-corrected','Carátulas corregidas'],['edited','Editadas']])metaButtons.append(btn(label,()=>openFilter(filter)));meta.append(metaButtons);pages.get('metadata').append(meta);
 const storage=section('Almacenamiento y mantenimiento');const storageStats=el('div','admin-metrics');const storageText=el('p','management-help');const backup=el('a','pill-button secondary','Exportar copia de ajustes y metadatos');backup.href='/api/admin/export';backup.download='pi-music-management-backup.json';
 const scan=btn('Actualizar biblioteca',async()=>{scan.disabled=true;try{await fetchJson('/api/library/rescan',{method:'POST'});window.dispatchEvent(new CustomEvent('pi-library-changed'));await refreshSummary();showNotice('Biblioteca actualizada.');}catch(e){showNotice(e.message,'error',true);}finally{scan.disabled=false;}});
 storage.append(storageStats,storageText,backup,scan,el('p','management-help','La exclusión de canciones es reversible y no libera espacio. No se borran archivos automáticamente. La exportación contiene los ajustes, exclusiones y correcciones, no los MP3.'));
 pages.get('storage').append(storage);
 const songs=section('Gestor de canciones');const controls=el('div','admin-controls');
 const search=el('input');search.type='search';search.placeholder='Título, artista, álbum o playlist';search.setAttribute('aria-label','Buscar canciones');
 const filter=el('select');filter.setAttribute('aria-label','Filtrar canciones');
 for(const [value,label] of [['all','Todas'],['visible','Visibles'],['hidden','Ocultas'],['missing-track','Sin número de pista'],['missing-year','Sin año'],['missing-artist','Sin artista'],['duplicates','Posibles duplicados'],['artwork-suspect','Carátulas sospechosas'],['artwork-missing','Sin carátula'],['artwork-corrected','Carátulas corregidas'],['edited','Editadas'],['invalid','Sin duración']]){const o=el('option','',label);o.value=value;filter.append(o);}
 const sort=el('select');sort.setAttribute('aria-label','Orden');for(const [value,label] of [['title','Título'],['artist','Artista'],['album','Álbum'],['playlist','Playlist'],['size','Tamaño'],['duration','Duración'],['year','Año']]){const o=el('option','',label);o.value=value;sort.append(o);}
 const dir=btn('A–Z / asc.',()=>{query.dir=query.dir==='asc'?'desc':'asc';dir.textContent=query.dir==='asc'?'A–Z / asc.':'Z–A / desc.';changeQuery(false);});
 controls.append(search,filter,sort,dir);songs.append(controls);
 const toolbar=el('div','admin-bulk');const selectLabel=el('label');const pageSelect=el('input');pageSelect.type='checkbox';selectLabel.append(pageSelect,document.createTextNode(' Seleccionar página'));const selection=el('output');selection.setAttribute('aria-live','polite');
 const bulkExclude=btn('Ocultar',()=>action('exclude',[...selected]));const bulkRestore=btn('Restaurar',()=>action('restore',[...selected]));const bulkEdit=btn('Editar datos',()=>edit([...selected]));const reset=btn('Restaurar etiquetas',()=>action('reset-metadata',[...selected]));const verify=btn('Comprobar audio',()=>verifyTracks([...selected]));
 const clear=btn('Limpiar selección',()=>{selected.clear();renderSelection();});toolbar.append(selectLabel,selection,bulkExclude,bulkRestore,bulkEdit,reset,verify,clear);songs.append(toolbar);
 const resultList=el('div','admin-track-list');const listStatus=el('p','management-help');listStatus.setAttribute('role','status');const pager=el('div','track-pager');const prev=btn('Anterior',()=>{query.page--;loadCatalog();});const pageText=el('span');const next=btn('Siguiente',()=>{query.page++;loadCatalog();});pager.append(prev,pageText,next);songs.append(listStatus,resultList,pager);pages.get('songs').append(songs);
 const dialog=el('dialog','version-sheet admin-edit');const form=el('form');form.method='dialog';const dialogTitle=el('h3','','Editar metadatos');const formFields=el('div','admin-edit-fields');const formMessage=el('p','management-help');const save=el('button','pill-button','Guardar');save.type='submit';const cancel=btn('Cancelar',()=>dialog.close());form.append(dialogTitle,formMessage,formFields,save,cancel);dialog.append(form);shell.append(dialog);
 const preview=el('audio');preview.controls=true;preview.preload='none';preview.hidden=true;const stopPreview=btn('Cerrar escucha previa',()=>{preview.pause();preview.removeAttribute('src');preview.load();preview.hidden=true;stopPreview.hidden=true;});stopPreview.hidden=true;songs.insertBefore(preview,resultList);songs.insertBefore(stopPreview,resultList);
 function metrics(node,items){node.replaceChildren();for(const [label,value] of items){const card=el('div','admin-metric');card.append(el('small','',label),el('strong','',String(value)));node.append(card);}}
 function showSummary(){
  if(!summary)return;const c=summary.catalog||{},s=summary.storage||{},a=summary.artwork||{};
  metrics(overviewStats,[['Canciones únicas',fmt(c.uniqueTotal??c.visible)],['Copias y versiones adicionales',fmt(c.duplicateCopies)],['Archivos visibles',fmt(c.visible)],['Ocultas',fmt(c.hidden)],['Archivos de audio',size(c.bytes)],['Fallidas del motor',status?.downloads?fmt(status.downloads.statuses?.error):'—'],['Pendientes',status?.downloads?fmt(status.downloads.pending):'—'],['Espacio disponible',size(s.available)]]);
  overviewMessage.textContent='Último escaneo: '+(summary.updatedAt?new Date(summary.updatedAt).toLocaleString('es-ES'):'—')+(status?.spotify?.warning?' · Proveedor con limitación temporal.':'');
  metrics(metaStats,[['Sin número de pista',fmt(c.missingTrack)],['Sin año',fmt(c.missingYear)],['Sin artista',fmt(c.missingArtist)],['Grupos candidatos a duplicados',fmt(c.duplicateGroups)],['Canciones candidatas',fmt(c.duplicateCandidates)],['Metadatos editados',fmt(c.edited)],['Carátulas sospechosas',fmt(a.suspect)],['Sin carátula',fmt(a.missing)],['Carátulas corregidas',fmt(a.corrected)]]);
  metrics(storageStats,[['Música local',size(c.bytes)],['Volumen total',size(s.total)],['Ocupado',size(s.used)],['Disponible',size(s.available)]]);
  storageText.textContent='Formatos visibles: '+Object.entries(c.formats||{}).map(([k,v])=>k+' '+fmt(v)).join(' · ');
 }
 async function refreshSummary(){try{summary=await fetchJson('/api/admin/summary');showSummary();}catch(e){overviewMessage.textContent='Resumen no disponible: '+e.message;}}
 function renderStatus(value){
  status=value;showSummary();const d=value.downloads||{},a=value.automation||{},speed=d.speed||{},stats=d.statuses||{};
  const eta=Number.isFinite(speed.etaMinutes)&&d.pending>0?fmt(Math.ceil(speed.etaMinutes))+' min':'—';
  metrics(queueSummary,[['En cola',fmt(stats.queued)],['Buscando',fmt(stats.searching)],['Descargando',fmt(stats.downloading)],['Completadas',fmt(stats.completed)],['Fallidas',fmt(stats.error)],['Tiempo restante',eta]]);
  downloadInfo.textContent='Límite del motor: '+(speed.limitPerMinute??'—')+' por minuto · '+(speed.ratePerHour?fmt(speed.ratePerHour)+' completadas/h':'Sin actividad reciente')+'. Pausa y prioridad manual no disponibles en la API actual.';
  downloadHistory.replaceChildren();
  for(const item of (d.recentErrors||[]).slice(0,25)){const row=el('article','admin-event');row.append(el('strong','',item.name||item.title||'Error de descarga'),el('small','',[item.artist,item.error||item.message||item.reason].filter(Boolean).join(' · ')));downloadHistory.append(row);}
  if(!downloadHistory.childElementCount)downloadHistory.append(el('p','management-help','Sin errores recientes disponibles.'));
  automationRows.replaceChildren();
  const date=v=>v?new Date(v).toLocaleString('es-ES'):'—';
  for(const [title,detail] of [['Sincronización Spotify',(a.enabled===false?'Manual':'Cada '+(a.syncIntervalMinutes||15)+' min')+' · Último éxito: '+date(a.lastSyncSuccessAt)+' · Próximo: '+date(a.nextSyncAt)],['Recuperación de pendientes',a.recoveryRunning?'En ejecución':'Sin tarea activa'],['Letras',fmt(value.lyrics?.completed)+' / '+fmt(value.lyrics?.total)+(value.lyrics?.running?' · En ejecución':'')],['Traducciones',fmt(value.translations?.completed)+' / '+fmt(value.translations?.total)+(value.translations?.running?' · En ejecución':'')]]){
    const row=el('article','admin-event');row.append(el('strong','',title),el('small','',detail));automationRows.append(row);
  }
 }
 function selectPage(id){
  if(!pages.has(id))return;active=id;for(const [key,page] of pages){page.hidden=key!==id;buttons.get(key).setAttribute('aria-pressed',String(key===id));}
  if(id==='songs')loadCatalog();if(['overview','metadata','storage'].includes(id))refreshSummary();
  if(id!=='songs'){preview.pause();preview.removeAttribute('src');preview.load();preview.hidden=true;stopPreview.hidden=true;}
 }
 window.addEventListener('pi-artwork-changed',()=>{if(active==='songs')loadCatalog();refreshSummary();});
 function openFilter(value){query.filter=value;filter.value=value;query.page=1;selected.clear();selectPage('songs');}
 function changeQuery(clearSelection=true){query.page=1;if(clearSelection)selected.clear();loadCatalog();}
 let timer;search.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>{query.q=search.value;changeQuery();},250);});filter.addEventListener('change',()=>{query.filter=filter.value;changeQuery();});sort.addEventListener('change',()=>{query.sort=sort.value;changeQuery(false);});
 function renderSelection(){selection.textContent=fmt(selected.size)+' seleccionadas';for(const b of [bulkExclude,bulkRestore,bulkEdit,reset,verify,clear])b.disabled=busy||!selected.size;verify.disabled=busy||!selected.size||selected.size>5;pageSelect.checked=currentItems.length>0&&currentItems.every(x=>selected.has(x.id));pageSelect.indeterminate=!pageSelect.checked&&currentItems.some(x=>selected.has(x.id));for(const i of resultList.querySelectorAll('[data-admin-id]'))i.checked=selected.has(i.dataset.adminId);const all=resultList.querySelector('.admin-table-select');if(all){all.checked=pageSelect.checked;all.indeterminate=pageSelect.indeterminate;}}
 function trackCheckbox(t){
  const check=el('input');check.type='checkbox';check.dataset.adminId=t.id;check.setAttribute('aria-label','Seleccionar '+t.title);check.addEventListener('change',()=>{addSelection(t.id,check.checked);renderSelection();});return check;
 }
 function trackCover(t){
  const cover=el('img');cover.src=t.coverUrl||'/icon.svg';cover.alt='';cover.loading='lazy';cover.addEventListener('error',()=>{if(!cover.src.endsWith('/icon.svg'))cover.src='/icon.svg';});return cover;
 }
 function trackDuration(t){
  const n=Math.max(0,Math.round(Number(t.duration)||0));return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
 }
 function trackSize(t){return (Number(t.size||0)/1048576).toFixed(1)+' MiB';}
 function trackActions(t,desktop=false){
  const actions=el('div','admin-track-actions');
  const artworkButton=btn('Carátula',()=>window.dispatchEvent(new CustomEvent('pi-choose-artwork',{detail:t})));
  const editButton=btn('Editar',()=>edit([t.id],t));
  const hideButton=btn(t.excluded?'Restaurar':'Ocultar',()=>action(t.excluded?'restore':'exclude',[t.id]));
  const listenButton=btn('Escuchar',()=>{preview.src=t.streamUrl;preview.hidden=false;stopPreview.hidden=false;preview.play().catch(e=>showNotice(e.message,'error'));});
  const download=el('a','pill-button secondary','Archivo');download.href=t.downloadUrl;
  actions.append(editButton);
  if(desktop){
   const more=el('details','admin-row-more');const toggle=el('summary','','Más');toggle.setAttribute('aria-label','Más acciones de '+t.title);
   const menu=el('div','admin-row-menu');menu.append(artworkButton,hideButton,listenButton,download);more.append(toggle,menu);actions.append(more);
  }else actions.append(artworkButton,hideButton,listenButton,download);
  return actions;
 }
 function renderDesktopTable(items){
  const wrap=el('div','admin-desktop-only admin-table-scroll');wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','Tabla de canciones, desplazamiento horizontal si es necesario');
  const table=el('table','admin-song-table');table.setAttribute('aria-label','Gestor de canciones');
  const thead=el('thead'),head=el('tr'),body=el('tbody');
  for(const [label,key,cls] of [['Selección',null,'admin-col-check'],['Título','title','admin-col-title'],['Artista','artist','admin-col-artist'],['Álbum','album','admin-col-album'],['Duración','duration','admin-col-duration'],['Tamaño','size','admin-col-size'],['Estado',null,'admin-col-state'],['Acciones',null,'admin-col-actions']]){
   const th=el('th',cls);th.scope='col';
   if(key){
    if(query.sort===key)th.setAttribute('aria-sort',query.dir==='asc'?'ascending':'descending');
    const sortButton=btn(label+(query.sort===key?(query.dir==='asc'?' ↑':' ↓'):''),()=>{query.dir=query.sort===key&&query.dir==='asc'?'desc':'asc';query.sort=key;sort.value=key;dir.textContent=query.dir==='asc'?'A–Z / asc.':'Z–A / desc.';changeQuery(false);},'admin-column-sort');
    th.append(sortButton);
   }else if(cls==='admin-col-check'){
    const all=el('input');all.type='checkbox';all.className='admin-table-select';all.setAttribute('aria-label','Seleccionar página');all.checked=pageSelect.checked;all.indeterminate=pageSelect.indeterminate;
    all.addEventListener('change',()=>{for(const t of currentItems)addSelection(t.id,all.checked);renderSelection();});th.append(all);
   }else th.textContent=label;
   head.append(th);
  }
  thead.append(head);
  for(const t of items){
   const tr=el('tr','admin-table-row');tr.dataset.trackId=t.id;
   const check=el('td','admin-col-check');check.append(trackCheckbox(t));
   const title=el('td','admin-col-title'),titleInner=el('div','admin-table-title'),titleText=el('div','admin-table-title-copy');titleText.append(el('strong','',t.title||'Sin título'),el('small','',t.playlist||''));titleInner.append(trackCover(t),titleText);title.append(titleInner);title.title=t.title||'';
   const artist=el('td','admin-col-artist',t.artist||'—');artist.title=t.artist||'';
   const album=el('td','admin-col-album',t.album||'—');album.title=t.album||'';
   const duration=el('td','admin-col-duration',trackDuration(t)),bytes=el('td','admin-col-size',trackSize(t));
   const state=el('td','admin-col-state'),status=el('div','admin-table-status');status.append(el('span',t.excluded?'admin-state-hidden':'admin-state-visible',t.excluded?'Oculta':'Visible'));if(t.edited)status.append(el('span','admin-state-info','Editada'));if(t.duplicate)status.append(el('span','admin-state-warning','Posible duplicado'));if(t.artworkStatus==='suspect'||t.artworkStatus==='missing')status.append(el('span','admin-state-warning',t.artworkStatus==='suspect'?'Revisar portada':'Sin portada'));state.append(status);
   const actions=el('td','admin-col-actions');actions.append(trackActions(t,true));
   tr.append(check,title,artist,album,duration,bytes,state,actions);body.append(tr);
  }
  table.append(thead,body);wrap.append(table);return wrap;
 }
 function addSelection(id,checked){if(checked&&selected.size>=200){showNotice('Máximo 200 canciones por acción.','warning');return;}if(checked)selected.add(id);else selected.delete(id);}
 pageSelect.addEventListener('change',()=>{for(const x of currentItems)addSelection(x.id,pageSelect.checked);renderSelection();});
 async function loadCatalog(){
  const g=++generation;listStatus.textContent='Cargando…';prev.disabled=next.disabled=true;
  try{const data=await fetchJson('/api/admin/catalog?'+new URLSearchParams(query));if(g!==generation)return;query.page=data.page;currentItems=data.items||[];resultList.replaceChildren();
   listStatus.textContent=fmt(data.total)+' archivos encontrados';pageText.textContent=data.page+' / '+data.pages;prev.disabled=data.page<=1;next.disabled=data.page>=data.pages;
   for(const t of currentItems){
    const row=el('article','admin-track');const check=trackCheckbox(t);
    const cover=trackCover(t);
    const copy=el('div','admin-track-copy');copy.append(el('strong','',t.title),el('small','',[t.artist,t.album,t.playlist].filter(Boolean).join(' · ')),el('small','',[Math.floor(t.duration/60)+':'+String(Math.round(t.duration%60)).padStart(2,'0'),(Number(t.size||0)/1048576).toFixed(1)+' MiB',t.year,t.excluded?'Oculta':'',t.edited?'Editada':'',t.duplicate?'Posible duplicado':'',t.artworkStatus==='suspect'?'Revisar portada':t.artworkStatus==='missing'?'Sin portada':''].filter(Boolean).join(' · ')));
    row.append(check,cover,copy,trackActions(t));resultList.append(row);
   }
   if(currentItems.length)resultList.append(renderDesktopTable(currentItems));
   else resultList.append(el('p','management-help','No hay canciones con estos filtros.'));renderSelection();
  }catch(e){if(g===generation){listStatus.textContent='No se pudo cargar: '+e.message;currentItems=[];resultList.replaceChildren();renderSelection();}}
 }
 async function action(name,ids,values){
  if(busy||!ids.length)return false;
  if(name==='exclude'&&!confirm('¿Ocultar '+ids.length+' canciones? Se pueden restaurar.'))return false;
  if(name==='reset-metadata'&&!confirm('¿Restaurar las etiquetas originales de '+ids.length+' canciones?'))return false;
  busy=true;renderSelection();
  try{const result=await fetchJson('/api/admin/catalog/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:name,ids,values})});selected.clear();showNotice(fmt(result.updated)+' canciones actualizadas.');window.dispatchEvent(new CustomEvent('pi-library-changed'));await Promise.all([loadCatalog(),refreshSummary()]);return true;}
  catch(e){showNotice(e.message,'error',true);return false;}finally{busy=false;renderSelection();}
 }
 let editIds=[],initial={};function edit(ids,track){
  if(!ids.length||busy)return;editIds=ids;initial=track||{};formFields.replaceChildren();dialogTitle.textContent='Editar '+ids.length+' canciones';formMessage.textContent='Completa solo los campos que quieras cambiar. En edición masiva, los campos vacíos se conservan.';
  for(const [key,label,type,min,max] of [['title','Título','text'],['artist','Artista','text'],['album','Álbum','text'],['albumArtist','Artista del álbum','text'],['genre','Género','text'],['year','Año','number',1,2100],['trackNumber','Pista','number',1,999],['discNumber','Disco','number',1,99]]){
   if(ids.length>1&&key==='title')continue;
   const l=el('label','',label);const input=el('input');input.name=key;input.type=type;input.value=initial[key]??'';if(type==='number'){input.min=min;input.max=max;}else input.maxLength=300;l.append(input);formFields.append(l);
  }dialog.showModal();
 }
 form.addEventListener('submit',async e=>{e.preventDefault();const values={};for(const [key,value] of new FormData(form)){if(String(value).trim()!==''&&String(initial[key]??'')!==String(value))values[key]=['year','trackNumber','discNumber'].includes(key)?Number(value):value;}if(!Object.keys(values).length){formMessage.textContent='No hay cambios que guardar.';return;}save.disabled=true;try{if(await action('metadata',editIds,values))dialog.close();}finally{save.disabled=false;}});
 async function verifyTracks(ids){if(busy||!ids.length||ids.length>5)return;busy=true;renderSelection();listStatus.textContent='Comprobando cabeceras y flujo de audio…';try{const result=await fetchJson('/api/admin/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ids}),signal:AbortSignal.timeout(65000)});listStatus.textContent=result.items.map(t=>t.title+': '+(t.ok?'Audio legible ('+t.codec+')':'Error')).join(' · ');showNotice('Comprobación terminada: '+result.items.filter(t=>t.ok).length+'/'+result.items.length+' legibles.');}catch(e){showNotice(e.message,'error',true);}finally{busy=false;renderSelection();}}
 selectPage('overview');
 return {renderStatus,open:()=>{selectPage(active);},refresh:()=>{refreshSummary();if(active==='songs')loadCatalog();},close:()=>{preview.pause();preview.removeAttribute('src');preview.load();if(dialog.open)dialog.close();}};
}
