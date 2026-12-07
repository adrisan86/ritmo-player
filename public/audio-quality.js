const names={'silencio-inicio':'Silencio largo al inicio','silencio-final':'Silencio largo al final','volumen-bajo':'Volumen bajo','volumen-alto':'Volumen alto','picos-altos':'Picos iguales o superiores a 0 dBTP','metadata-invalida':'Metadatos o duración inválidos','error-decodificacion':'Error de audio al decodificar','caratula-invalida':'Carátula JPEG inválida','analisis-incompleto':'Análisis interrumpido','duracion-no-analizada':'Pista larga no analizada','sin-medicion':'Sin medición de volumen','bitrate-bajo':'Menos de 128 kbps'};
const bands={low:'<128 kbps',acceptable:'128–191 kbps',good:'192–255 kbps',veryGood:'256–319 kbps',high:'≥320 kbps',lossless:'Sin pérdida',unknown:'Desconocida'};
export function initQualityPanel({onTrack}) {
  const $=id=>document.getElementById(id),sheet=$('qualitySheet'),status=$('qualityStatus'),list=$('qualityResults'),scan=$('qualityScan'),close=$('qualityClose'),all=$('qualityAll'),filter=$('qualityFilter'),prev=$('qualityPrev'),next=$('qualityNext'),summary=$('qualitySummary');
  let busy=false,continuous=false,offset=0,last=null;
  function show(report,selected){
    last=report;
    status.textContent=report.total.toLocaleString('es-ES')+' archivos · '+report.scanned+' comprobados acústicamente · '+report.integrity+' con avisos de integridad · '+report.matching+' resultados';
    summary.replaceChildren();
    for(const [key,label] of Object.entries(bands)){const box=document.createElement('button');box.type='button';box.className='management-status-card';const text=document.createElement('span'),count=document.createElement('strong');text.textContent=label;count.textContent=(report.bands[key]||0).toLocaleString('es-ES');box.append(text,count);box.onclick=()=>{filter.value=key;offset=0;refresh();};summary.append(box);}
    const avg=document.createElement('small');avg.textContent=report.averageBitrate===null?'Sin bitrate disponible':'Bitrate medio: '+report.averageBitrate.toLocaleString('es-ES')+' kbps (metadatos, sin formatos lossless)';summary.append(avg);
    list.replaceChildren();const items=selected?[...selected,...report.items.filter(t=>!selected.some(s=>s.id===t.id))]:report.items;
    if(!items.length){const p=document.createElement('p');p.className='trim-hint';p.textContent='No hay resultados para este filtro.';list.append(p);}
    for(const item of items){const row=document.createElement('article'),title=document.createElement('strong'),meta=document.createElement('small'),flags=document.createElement('p'),button=document.createElement('button');row.className='quality-result';title.textContent=item.title+' · '+item.artist;
      meta.textContent=[item.bitrate!=null?item.bitrate.toLocaleString('es-ES')+' kbps':null,item.codec||null,item.playlist,item.lufs!=null?item.lufs+' LUFS':null,item.truePeak!=null?'Pico '+item.truePeak+' dBTP':null,item.startSilence?'Inicio '+item.startSilence+' s':null,item.endSilence?'Final '+item.endSilence+' s':null].filter(Boolean).join(' · ');
      flags.textContent=item.flags.length?item.flags.map(x=>names[x]||x).join(' · '):item.checkedAt?'Sin avisos en este análisis':'Pendiente de análisis acústico';
      button.type='button';button.className='pill-button secondary';button.textContent='Ver canción / elegir versión';button.onclick=()=>{continuous=false;sheet.close();onTrack(item.id);};row.append(title,meta,flags,button);list.append(row);}
    scan.disabled=report.pending===0||busy;prev.disabled=offset===0||busy;next.disabled=offset+100>=report.matching||busy;
  }
  async function get(){const q=new URLSearchParams({filter:filter.value,offset:String(offset),limit:'100'});const r=await fetch('/api/audio-quality?'+q,{cache:'no-store',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('No se pudo cargar la auditoría.');return r.json();}
  async function refresh(id,run=false){if(busy)return;busy=true;scan.disabled=true;close.disabled=true;prev.disabled=true;next.disabled=true;status.textContent=run?'Analizando audio original…':'Cargando auditoría…';
    try{let selected=null;if(run){const response=await fetch('/api/audio-quality/scan',{method:'POST',headers:{'Content-Type':'application/json','x-pi-music-action':'1'},body:JSON.stringify(id?{id}:{limit:3}),signal:AbortSignal.timeout(145000)});const data=await response.json();if(!response.ok)throw Error(data.error||'No se pudo analizar.');selected=id?data.results:null;}
      const data=await get();busy=false;show(data,selected);
    }catch(error){status.textContent=error.message;continuous=false;scan.disabled=false;}
    finally{busy=false;close.disabled=false;}
  }
  function open(id){if(!sheet.open){list.replaceChildren();sheet.showModal();}offset=0;refresh(id,Boolean(id));}
  $('qualityOpen').onclick=()=>open();$('qualityAdminOpen').onclick=()=>open();scan.onclick=()=>refresh(undefined,true);filter.onchange=()=>{offset=0;refresh();};prev.onclick=()=>{offset=Math.max(0,offset-100);refresh();};next.onclick=()=>{offset+=100;refresh();};
  all.onclick=async()=>{if(continuous){continuous=false;all.textContent='Analizar toda la biblioteca';return;}if(busy)return;continuous=true;all.textContent='Detener después del lote';try{if(!last)await refresh();while(continuous&&sheet.open&&last?.pending>0){const before=last.pending;await refresh(undefined,true);if(last.pending>=before)break;}}finally{continuous=false;all.textContent='Analizar toda la biblioteca';}};
  close.onclick=()=>{continuous=false;if(!busy)sheet.close();};sheet.oncancel=event=>{continuous=false;if(busy)event.preventDefault();};
  return {open};
}
