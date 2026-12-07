import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {songKey,versionKind,legacySongKey} from '../public/song-versions.js';
const idOk=id=>typeof id==='string'&&/^[\w-]{1,128}$/.test(id);
const hashOk=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const norm=x=>String(x||'').normalize('NFKC').trim().toLocaleLowerCase('es');
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const blank='/icon.svg';
const realAlbum=t=>norm(t.album)&&norm(t.album)!==norm(t.playlist)?norm(t.album):'';
const albumGroup=t=>realAlbum(t)&&norm(t.albumArtist||t.artist)?norm(t.albumArtist||t.artist)+'\u0000'+realAlbum(t):'';

export function prepareArtwork(tracks,audit,choices={covers:{},versions:{}}){
 const byId=new Map(tracks.map(t=>[t.id,t])),songs=new Map(),albums=new Map(),rows=audit?.rows||{};
 const row=t=>{const r=rows[t.id];return r?.url===t.coverUrl?r:null};
 for(const t of tracks){
  for(const [key,map] of [[songKey(t),songs],[albumGroup(t),albums]]){
   if(!key)continue;if(!map.has(key))map.set(key,[]);map.get(key).push(t);
  }
 }
 const originalStatus=t=>{const r=row(t);return !r?'unknown':!r.hash?'missing':r.suspect?'suspect':'unflagged'};
 const reliable=t=>originalStatus(t)==='unflagged';
 const automatic=t=>{
  if(!['missing','suspect'].includes(originalStatus(t)))return null;
  const key=songKey(t);if(!key||!(t.duration>0))return null;
  const known=realAlbum(t);
  const candidates=(songs.get(key)||[]).filter(x=>x.id!==t.id&&reliable(x)&&Math.abs(x.duration-t.duration)<=3&&versionKind(x)===versionKind(t)&&(!known||realAlbum(x)===known));
  const hashes=new Set(candidates.map(x=>row(x).hash));
  return hashes.size===1?candidates[0]:null;
 };
 function project(t){
  const choice=choices.covers[t.id],status=originalStatus(t),auto=automatic(t);
  const preferred=choices.versions[songKey(t)]||(songs.get(songKey(t))||[]).map(x=>choices.versions[x.legacyIdentityKey||legacySongKey(x)]).find(id=>id&&(songs.get(songKey(t))||[]).some(x=>x.id===id));
  const validPreferred=preferred&&(songs.get(songKey(t))||[]).some(x=>x.id===preferred)?preferred:null;
  let coverUrl=t.coverUrl,artworkStatus=status,artworkMode='auto';
  if(choice?.kind==='original'){artworkMode='original';}
  else if(choice?.kind==='blank'){coverUrl=blank;artworkStatus='corrected';artworkMode='blank';}
  else if(choice?.kind==='asset'&&hashOk(choice.hash)){coverUrl='/api/artwork/assets/'+choice.hash;artworkStatus='corrected';artworkMode='asset';}
  else if(choice?.kind==='source'&&byId.has(choice.sourceId)){coverUrl=byId.get(choice.sourceId).coverUrl;artworkStatus='corrected';artworkMode='source';}
  else if(auto){coverUrl=auto.coverUrl;artworkStatus='corrected';}
  return {...t,coverUrl,artworkStatus,artworkMode,...(validPreferred?{preferredVersionId:validPreferred}:{})};
 }
 function candidates(t){
  const list=[t,...(songs.get(songKey(t))||[]),...(albums.get(albumGroup(t))||[])];
  const seen=new Set(),out=[];
  for(const x of list){
   const r=row(x),status=originalStatus(x);if(status==='missing')continue;
   const key=r?.hash||x.id;if(seen.has(key))continue;seen.add(key);
   out.push({id:x.id,title:x.title,artist:x.artist,album:x.album,playlist:x.playlist,url:x.coverUrl,status,original:x.id===t.id});
  }
  return out.sort((a,b)=>Number(b.original)-Number(a.original)||Number(b.status==='unflagged')-Number(a.status==='unflagged')).slice(0,60);
 }
 return {project,candidates,byId,songs,originalStatus,automatic};
}
export class ArtworkStore{
 constructor(directory){this.dir=directory;this.file=path.join(directory,'artwork-overrides.json');this.assets=path.join(directory,'artwork-assets');this.audit=null;this.choices={covers:Object.create(null),versions:Object.create(null)};this.writes=Promise.resolve();this.revision='none';this.cached=null;}
 refreshRevision(){this.revision=digest(JSON.stringify([this.choices,this.audit?.scannedAt||null])).slice(0,20);this.cached=null;}
 async load(){
  try{const a=JSON.parse(await fs.readFile(path.join(this.dir,'artwork-audit.json'),'utf8'));if(a.version===1&&a.rows&&typeof a.rows==='object')this.audit=a;}catch(e){if(e.code!=='ENOENT')console.warn('Artwork audit unavailable',e.message);}
  try{
   const raw=JSON.parse(await fs.readFile(this.file,'utf8'));
   for(const [id,c] of Object.entries(raw.covers||{}))if(idOk(id)&&c&&(['original','blank'].includes(c.kind)||c.kind==='source'&&idOk(c.sourceId)||c.kind==='asset'&&hashOk(c.hash)))this.choices.covers[id]=c;
   for(const [key,id] of Object.entries(raw.versions||{}))if(key.length<=1000&&key.includes('\u0000')&&idOk(id))this.choices.versions[key]=id;
  }catch(e){if(e.code!=='ENOENT')throw e;}
  this.refreshRevision();
 }
 context(library,metadata){
  const source=library.tracks,rev=metadata.revision;
  if(this.cached?.source===source&&this.cached.rev===rev)return this.cached.value;
  const tracks=source.map(t=>({...t,...(metadata.edits[t.id]||{})}));
  const value=prepareArtwork(tracks,this.audit,this.choices);
  this.cached={source,rev,value};return value;
 }
 mutate(fn){
  const next=this.writes.then(async()=>{
   const copy={covers:Object.assign(Object.create(null),this.choices.covers),versions:Object.assign(Object.create(null),this.choices.versions)};
   await fn(copy);
   await fs.mkdir(this.dir,{recursive:true});await fs.writeFile(this.file+'.tmp',JSON.stringify(copy),{mode:0o600});await fs.rename(this.file+'.tmp',this.file);
   this.choices=copy;this.refreshRevision();
  });this.writes=next.catch(()=>{});return next;
 }
 async upload(data){
  if(typeof data!=='string'||data.length>123000||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error('Imagen no válida o demasiado grande.');
  const bytes=Buffer.from(data,'base64');
  if(bytes.length<16||bytes.length>90000||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||bytes.at(-2)!==255||bytes.at(-1)!==217)throw Error('La imagen debe ser JPEG válida de hasta 90 KB.');
  const hash=digest(bytes);await fs.mkdir(this.assets,{recursive:true});await fs.writeFile(path.join(this.assets,hash+'.jpg'),bytes,{mode:0o600,flag:'wx'}).catch(e=>{if(e.code!=='EEXIST')throw e;});return hash;
 }
 summary(ctx){
  const out={scannedAt:this.audit?.scannedAt||null,total:ctx.byId.size,suspect:0,missing:0,corrected:0,automatic:0,unflagged:0,unknown:0};
  for(const t of ctx.byId.values()){
   const p=ctx.project(t);if(Object.hasOwn(out,p.artworkStatus))out[p.artworkStatus]++;
   if(p.artworkStatus==='corrected'&&p.artworkMode==='auto')out.automatic++;
  }return out;
 }
}
export function registerArtwork(app,{library,metadata,artwork,requireManagementAction}){
 const get=id=>{const ctx=artwork.context(library,metadata),track=ctx.byId.get(id);if(!track)throw Error('Canción no disponible.');return {ctx,track};};
 const respond=(res,e)=>res.status(400).json({error:e.message});
 app.get('/api/artwork/assets/:hash',async(req,res)=>{
  if(!hashOk(req.params.hash))return res.sendStatus(404);
  try{const data=await fs.readFile(path.join(artwork.assets,req.params.hash+'.jpg'));res.set({'Content-Type':'image/jpeg','Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'}).send(data);}catch(e){if(e.code==='ENOENT')return res.sendStatus(404);res.sendStatus(500);}
 });
 app.get('/api/tracks/:id/artwork',(req,res)=>{
  try{const {ctx,track}=get(req.params.id);const p=ctx.project(track);res.set('Cache-Control','no-store').json({id:track.id,title:track.title,artist:track.artist,album:track.album,currentUrl:p.coverUrl,status:p.artworkStatus,mode:p.artworkMode,originalUrl:track.coverUrl,originalStatus:ctx.originalStatus(track),candidates:ctx.candidates(track),versionCount:(ctx.songs.get(songKey(track))||[track]).length});}catch(e){respond(res,e);}
 });
 app.post('/api/tracks/:id/artwork',requireManagementAction,async(req,res)=>{
  try{
   const {ctx,track}=get(req.params.id),body=req.body||{};let choice;
   if(body.kind==='auto')choice=null;
   else if(['original','blank'].includes(body.kind))choice={kind:body.kind};
   else if(body.kind==='source'){
    if(!ctx.candidates(track).some(x=>x.id===body.sourceId))throw Error('Carátula no asociada a esta canción o álbum.');
    if(!await library.cover(body.sourceId))throw Error('La carátula de origen no está disponible.');
    choice={kind:'source',sourceId:body.sourceId};
   }else if(body.kind==='upload')choice={kind:'asset',hash:await artwork.upload(body.data)};
   else throw Error('Tipo de carátula no válido.');
   const ids=body.scope==='versions'?(ctx.songs.get(songKey(track))||[track]).map(t=>t.id):[track.id];
   if(ids.length>200)throw Error('Demasiadas versiones.');
   await artwork.mutate(copy=>{for(const id of ids){if(choice)copy.covers[id]=choice;else delete copy.covers[id];}});
   res.set('Cache-Control','no-store').json({updated:ids.length});
  }catch(e){respond(res,e);}
 });
 app.post('/api/tracks/:id/preferred-version',requireManagementAction,async(req,res)=>{
  try{const {ctx,track}=get(req.params.id),key=songKey(track),id=req.body?.preferredId;
   if(!key||!idOk(id)||!(ctx.songs.get(key)||[]).some(t=>t.id===id))throw Error('Versión no asociada a esta canción.');
   await artwork.mutate(copy=>{copy.versions[key]=id;});res.set('Cache-Control','no-store').json({preferredId:id});
  }catch(e){respond(res,e);}
 });
 app.get('/api/artwork/summary',(_req,res)=>res.set('Cache-Control','no-store').json(artwork.summary(artwork.context(library,metadata))));
}
