import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run=promisify(execFile);
const fingerprint=t=>String(t.size)+':'+String(t.mtimeMs);
export function bitrateBand(track) {
  if (!track.duration || !Number.isFinite(track.duration)) return 'unknown';
  if (track.lossless) return 'lossless';
  if (!Number.isFinite(track.bitrate) || track.bitrate <= 0) return 'unknown';
  return track.bitrate < 128 ? 'low' : track.bitrate < 192 ? 'acceptable' : track.bitrate < 256 ? 'good' : track.bitrate < 320 ? 'veryGood' : 'high';
}
const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null;};
export function parseAudioReport(log,duration) {
  const text=String(log);
  const integrated=[...text.matchAll(/^\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/gm)].at(-1);
  const peak=[...text.matchAll(/^\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/gm)].at(-1);
  const events=[...text.matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g)].map(m=>({type:m[1],t:Number(m[2])}));
  let start=0,end=0,open=null;
  for(const e of events){if(e.type==='start')open=e.t;else if(open!==null){if(open<=0.1)start=Math.max(0,e.t);if(e.t>=duration-0.8)end=Math.max(0,duration-open);open=null;}}
  if(open!==null)end=Math.max(0,duration-open);
  const lufs=integrated?num(integrated[1]):null,truePeak=peak?num(peak[1]):null;
  const flags=[];
  if(start>=2)flags.push('silencio-inicio');if(end>=3)flags.push('silencio-final');
  if(lufs!==null&&lufs<-24)flags.push('volumen-bajo');if(lufs!==null&&lufs>-10)flags.push('volumen-alto');
  if(truePeak!==null&&truePeak>=0)flags.push('picos-altos');
  if(lufs===null)flags.push('sin-medicion');
  return {lufs,truePeak,startSilence:Math.round(start*10)/10,endSilence:Math.round(end*10)/10,flags};
}
// FFmpeg may report embedded JPEG decoder warnings while decoding the audio successfully.
export function classifyAudioLog(log) {
  const lines=String(log||'').split(/\r?\n/);
  const image=line=>/\[mjpeg\s+@/i.test(line);
  return {
    coverInvalid:lines.some(image),
    audioError:lines.some(line=>!image(line)&&/invalid new backstep|Header missing|Error (?:while )?decoding|Invalid data found/i.test(line)),
  };
}
export function createQualityAudit({directory,library,execute=run,clock=()=>new Date().toISOString()}) {
  const file=path.join(directory,'audio-quality-v1.json');
  let entries=Object.create(null),busy=false;
  async function load(){try{const data=JSON.parse(await fs.readFile(file,'utf8'));for(const [id,e] of Object.entries(data.entries||{}))if(e&&typeof e.fingerprint==='string'&&Array.isArray(e.flags))entries[id]=e;}catch(e){if(e.code!=='ENOENT')console.warn('Quality audit index:',e.message);}}
  const tracks=()=>library.tracks||[];
  const valid=t=>entries[t.id]?.fingerprint===fingerprint(t);
  const measurement=t=>valid(t)&&Number.isFinite(entries[t.id].lufs)&&Number.isFinite(entries[t.id].truePeak)&&!entries[t.id].flags.includes('error-decodificacion')?{lufs:entries[t.id].lufs,truePeak:entries[t.id].truePeak}:null;
  const visible=(t,e={})=>{const band=bitrateBand(t);const flags=new Set(e.flags||[]);if(band==='low')flags.add('bitrate-bajo');if(band==='unknown')flags.add('metadata-invalida');return {id:t.id,title:t.title,artist:t.artist,playlist:t.playlist,duration:t.duration,bitrate:t.bitrate??null,codec:t.codec??null,band,...e,flags:[...flags],fingerprint:undefined};};
  function summary({filter='issues',offset=0,limit=100}={}){const current=tracks(), scanned=current.filter(valid);const bands={low:0,acceptable:0,good:0,veryGood:0,high:0,lossless:0,unknown:0};let sum=0,count=0;
    const rows=current.map(t=>{const row=visible(t,valid(t)?entries[t.id]:{});bands[row.band]++;if(row.band!=='unknown'&&row.band!=='lossless'){sum+=row.bitrate;count++;}return row;});
    const issues=rows.filter(t=>t.flags.length);const integrity=rows.filter(t=>t.flags.some(f=>['metadata-invalida','error-decodificacion','analisis-incompleto','duracion-anomala'].includes(f)));const matches=filter==='all'?rows:filter==='integrity'?integrity:filter==='issues'?issues:rows.filter(t=>t.band===filter);
    const sorted=matches.sort((a,b)=>(a.bitrate??-1)-(b.bitrate??-1)||String(a.title).localeCompare(String(b.title),'es'));offset=Math.max(0,Math.floor(Number(offset)||0));limit=Math.min(100,Math.max(1,Math.floor(Number(limit)||100)));
    return {total:current.length,scanned:scanned.length,pending:current.length-scanned.length,issues:issues.length,integrity:integrity.length,bands,averageBitrate:count?Math.round(sum/count*100)/100:null,busy,filter,offset,matching:sorted.length,items:sorted.slice(offset,offset+limit)};}
  async function save(){await fs.mkdir(directory,{recursive:true});const active=new Set(tracks().map(t=>t.id));const copy=Object.fromEntries(Object.entries(entries).filter(([id])=>active.has(id)));const temp=file+'.tmp';await fs.writeFile(temp,JSON.stringify({entries:copy}),{mode:0o600});await fs.rename(temp,file);}
  async function analyze(t) {
    let report;
    if(!Number.isFinite(t.duration)||t.duration<=0||!t.size)report={lufs:null,truePeak:null,startSilence:null,endSilence:null,flags:['metadata-invalida']};
    else if(t.duration>1200)report={lufs:null,truePeak:null,startSilence:null,endSilence:null,flags:['duracion-no-analizada']};
    else {
      try {const {stderr}=await execute('ffmpeg',['-nostdin','-hide_banner','-v','info','-xerror','-threads','1','-i',t.filePath,'-vn','-sn','-dn','-map','0:a:0','-filter_threads','1','-af','ebur128=framelog=verbose:peak=true,silencedetect=noise=-45dB:d=0.5','-f','null','-'],{timeout:45000,maxBuffer:2*1024*1024,killSignal:'SIGKILL'});
        report=parseAudioReport(stderr,t.duration);const errors=classifyAudioLog(stderr);if(errors.coverInvalid)report.flags.push('caratula-invalida');if(errors.audioError)report.flags.push('error-decodificacion');
      } catch(e){report={lufs:null,truePeak:null,startSilence:null,endSilence:null,flags:[e.killed?'analisis-incompleto':'error-decodificacion']};}
    }
    const e={...report,fingerprint:fingerprint(t),checkedAt:clock()};entries[t.id]=e;return visible(t,e);
  }
  async function batch({id,limit=3}={}) {
    if(busy){const e=Error('Ya hay un análisis en curso.');e.status=409;throw e;}
    if(id!==undefined&&typeof id!=='string')throw Error('Pista inválida');
    const count=Math.max(1,Math.min(3,Number.isInteger(limit)?limit:3));
    const selected=id?[library.get(id)].filter(Boolean):tracks().filter(t=>!valid(t)).sort((a,b)=>Number(['low','unknown'].includes(bitrateBand(b)))-Number(['low','unknown'].includes(bitrateBand(a)))).slice(0,count);
    if(id&&!selected.length){const e=Error('Pista no disponible');e.status=404;throw e;}
    busy=true;
    try{const results=[];for(const t of selected){results.push(await analyze(t));await save();}return {results,...summary(),busy:false};}
    finally{busy=false;}
  }
  return {load,summary,batch,measurement};
}
export function registerQualityAudit(app,{qualityAudit,requireManagementAction}){
  app.get('/api/audio-quality',(req,res)=>res.set('Cache-Control','no-store').json(qualityAudit.summary({filter:String(req.query.filter||'issues'),offset:req.query.offset,limit:req.query.limit})));
  app.post('/api/audio-quality/scan',requireManagementAction,async(req,res)=>{
    res.set('Cache-Control','no-store');try{res.json(await qualityAudit.batch(req.body||{}));}
    catch(e){res.status(e.status||400).json({error:e.message||'No se pudo analizar el audio'});}
  });
}
