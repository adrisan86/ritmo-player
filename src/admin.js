import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {compileSearch,searchRecord} from '../public/smart-search.js';
import {songKey,normalizeTrackMetadata} from '../public/song-versions.js';
const run = promisify(execFile);
const clean = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('es').trim();
const collator = new Intl.Collator('es',{sensitivity:'base',numeric:true});
const textFields = ['title','artist','album','albumArtist','genre'];
const numberFields = {year:[1,2100],trackNumber:[1,999],discNumber:[1,99]};
export function validateMetadata(input) {
  if(!input || typeof input!=='object' || Array.isArray(input) || !Object.keys(input).length) throw Error('Metadatos no válidos.');
  const result={};
  for(const [key,value] of Object.entries(input)){
    if(textFields.includes(key)){
      if(typeof value!=='string'||value.trim().length>300||(!value.trim()&&['title','artist','album'].includes(key)))throw Error('Valor no válido: '+key);
      result[key]=value.trim();
    }else if(Object.hasOwn(numberFields,key)){
      const [min,max]=numberFields[key];
      if(value!==null&&(!Number.isInteger(value)||value<min||value>max))throw Error('Valor no válido: '+key);
      result[key]=value;
    }else throw Error('Campo desconocido: '+key);
  }
  if(Object.hasOwn(result,'artist')) result.artists=[result.artist];
  return result;
}
export function applyMetadata(track, edits){return {...normalizeTrackMetadata(track),...(edits[track.id]||{})};}
export function duplicateKey(t){return songKey(t)||'id:'+t.id;}
export function catalogAudit(tracks, excluded = new Set(), edits = {}){
  const groups=new Map(), formats={}, totals={tracks:tracks.length,visible:0,hidden:0,bytes:0,missingTrack:0,missingYear:0,missingArtist:0,missingDuration:0,edited:0,duplicateGroups:0,duplicateCandidates:0};
  for(const source of tracks){
    const t=applyMetadata(source,edits); totals.bytes+=Number(t.size)||0;
    if(excluded.has(t.id)) {totals.hidden++;continue;}
    totals.visible++;if(!t.trackNumber)totals.missingTrack++;if(!t.year)totals.missingYear++;if(!t.artist||t.artist==='Artista desconocido')totals.missingArtist++;if(!t.duration)totals.missingDuration++;if(edits[t.id])totals.edited++;
    formats[t.extension||'?']=(formats[t.extension||'?']||0)+1;
    const key=duplicateKey(t);groups.set(key,(groups.get(key)||0)+1);
  }
  for(const count of groups.values())if(count>1){totals.duplicateGroups++;totals.duplicateCandidates+=count;}
  return {...totals,uniqueTotal:groups.size,duplicateCopies:totals.visible-groups.size,formats};
}
export function paginateCatalog(tracks,excluded,edits,query={},project=t=>t){
  const hidden=new Set(excluded), groups=new Map();
  const all=tracks.map(t=>project(applyMetadata(t,edits)));
  for(const t of all)if(!hidden.has(t.id))groups.set(duplicateKey(t),(groups.get(duplicateKey(t))||0)+1);
  const filter=String(query.filter||'all'),search=compileSearch(query.q);
  const rows=all.filter(t=>{
    const h=hidden.has(t.id);
    if(filter==='visible'&&h||filter==='hidden'&&!h||filter==='missing-track'&&(h||t.trackNumber)||filter==='missing-year'&&(h||t.year)||filter==='missing-artist'&&(h||(t.artist&&t.artist!=='Artista desconocido'))||filter==='duplicates'&&(h||(groups.get(duplicateKey(t))||0)<2)||filter==='edited'&&!edits[t.id]||filter==='invalid'&&(h||t.duration>0)||filter==='artwork-suspect'&&(h||t.artworkStatus!=='suspect')||filter==='artwork-missing'&&(h||t.artworkStatus!=='missing')||filter==='artwork-corrected'&&(h||t.artworkStatus!=='corrected'))return false;
    return search.score(searchRecord(t))>=0;
  });
  const sort=['title','artist','album','playlist','size','duration','year'].includes(query.sort)?query.sort:'title';
  const sign=query.dir==='desc'?-1:1;
  rows.sort((a,b)=>sign*(['size','duration','year'].includes(sort)?(Number(a[sort])||0)-(Number(b[sort])||0):collator.compare(a[sort]||'',b[sort]||''))||collator.compare(a.id,b.id));
  const pageSize=Math.max(1,Math.min(100,parseInt(query.pageSize,10)||30)),pages=Math.max(1,Math.ceil(rows.length/pageSize)),page=Math.max(1,Math.min(pages,parseInt(query.page,10)||1));
  return {total:rows.length,page,pages,pageSize,items:rows.slice((page-1)*pageSize,page*pageSize).map(t=>({id:t.id,title:t.title,artist:t.artist,album:t.album,albumArtist:t.albumArtist,genre:t.genre,year:t.year,trackNumber:t.trackNumber,discNumber:t.discNumber,playlist:t.playlist,size:t.size,duration:t.duration,extension:t.extension,coverUrl:t.coverUrl,artworkStatus:t.artworkStatus,streamUrl:t.streamUrl,downloadUrl:t.downloadUrl,excluded:hidden.has(t.id),edited:!!edits[t.id],duplicate:(groups.get(duplicateKey(t))||0)>1}))};
}
export class MetadataStore {
  constructor(directory){this.file=path.join(directory,'metadata-overrides.json');this.edits=Object.create(null);this.revision='none';this.writes=Promise.resolve();}
  async load(){try{const raw=JSON.parse(await fs.readFile(this.file,'utf8'));for(const [id,values] of Object.entries(raw)){if(/^[\w-]{1,128}$/.test(id)){const {artists,...fields}=values;this.edits[id]=validateMetadata(fields);}}this.revision=crypto.createHash('sha256').update(JSON.stringify(this.edits)).digest('hex').slice(0,20);}catch(e){if(e.code!=='ENOENT')throw e;}}
  change(ids,values){
    const next=this.writes.then(async()=>{const copy=Object.assign(Object.create(null),this.edits);for(const id of ids){if(values===null)delete copy[id];else copy[id]={...(copy[id]||{}),...values};}
      await fs.mkdir(path.dirname(this.file),{recursive:true});await fs.writeFile(this.file+'.tmp',JSON.stringify(copy),{mode:0o600});await fs.rename(this.file+'.tmp',this.file);this.edits=copy;this.revision=crypto.createHash('sha256').update(JSON.stringify(this.edits)).digest('hex').slice(0,20);return {updated:ids.length};});
    this.writes=next.catch(()=>{});return next;
  }
}
export function registerAdmin(app,{library,preferences,metadata,artwork,requireManagementAction,musicDirectory,managementDataDirectory,playlistStore}){
  const getIds=body=>{
    if(!Array.isArray(body?.ids)||!body.ids.length||body.ids.length>200||body.ids.some(id=>typeof id!=='string'||!library.get(id)))throw Error('Selecciona entre 1 y 200 canciones locales válidas.');
    return [...new Set(body.ids)];
  };
  const fail=(res,e)=>res.status(400).json({error:e.message});
  app.get('/api/admin/catalog',(req,res)=>res.set('Cache-Control','no-store').json(paginateCatalog(library.tracks,preferences.snapshot().exclusions,metadata.edits,req.query,artwork?.context(library,metadata).project)));
  app.get('/api/admin/summary',async(req,res,next)=>{
    try{
      const prefs=preferences.snapshot();const stat=await fs.statfs(musicDirectory).catch(()=>null);
      res.set('Cache-Control','no-store').json({catalog:catalogAudit(library.tracks,new Set(prefs.exclusions),metadata.edits),artwork:artwork?artwork.summary(artwork.context(library,metadata)):null,storage:stat?{total:stat.blocks*stat.bsize,available:stat.bavail*stat.bsize,used:(stat.blocks-stat.bfree)*stat.bsize}:null,updatedAt:library.updatedAt,capabilities:{metadataOverrides:true,physicalDelete:false,pauseQueue:false,queuePriority:false}});
    }catch(e){next(e);}
  });
  app.post('/api/admin/catalog/action',requireManagementAction,async(req,res)=>{
    try{
      const ids=getIds(req.body),action=req.body.action;
      if(action==='exclude'||action==='restore'){await preferences.exclude(ids,action==='exclude');return res.json({updated:ids.length});}
      if(action==='metadata'||action==='reset-metadata')return res.json(await metadata.change(ids,action==='metadata'?validateMetadata(req.body.values):null));
      throw Error('Acción no disponible.');
    }catch(e){fail(res,e);}
  });
  let verifying=false;
  app.post('/api/admin/verify',requireManagementAction,async(req,res)=>{
    if(verifying)return res.status(409).json({error:'Ya hay una comprobación activa.'});
    let ids;try{ids=getIds(req.body);if(ids.length>5)throw Error('Máximo 5 archivos por comprobación.');}catch(e){return fail(res,e);}
    verifying=true;
    try{
      const items=[];
      for(const id of ids){const t=library.get(id);try{
        const {stdout}=await run('ffprobe',['-v','error','-select_streams','a:0','-show_entries','stream=codec_name:format=duration','-of','json',t.filePath],{timeout:10000,maxBuffer:65536});
        const info=JSON.parse(stdout);items.push({id,title:t.title,ok:!!info.streams?.length,codec:info.streams?.[0]?.codec_name,duration:Number(info.format?.duration)||null});
      }catch{items.push({id,title:t.title,ok:false,error:'No se pudo leer el audio.'});}}
      res.json({items});
    }finally{verifying=false;}
  });
  app.get('/api/admin/export',(req,res)=>res.set({'Cache-Control':'no-store','Content-Disposition':'attachment; filename="pi-music-management-backup.json"'}).json({version:1,exportedAt:new Date().toISOString(),preferences:preferences.snapshot(),metadata:metadata.edits,artwork:artwork?.choices||null,playlistEdits:playlistStore?.data||null}));
}
