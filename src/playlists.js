import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {projectPlaylists,trackIdentity,orderedPlaylistNames} from '../public/playlist-model.js';
const safeName=v=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=100&&!/[\x00-\x1f]/.test(v);
const cleanName=v=>{if(!safeName(v))throw Error('Introduce un nombre de playlist válido (máximo 100 caracteres).');return v.trim().normalize('NFC');};
const empty=()=>({lists:[],order:[]});
const entryFor=(data,name)=>{let e=data.lists.find(x=>x.name===name);if(!e){e={name,local:false,added:[],removed:[],order:[]};data.lists.push(e);}return e;};
const validId=v=>typeof v==='string'&&/^[\w-]{1,128}$/.test(v);
export function changePlaylists(data,tracks,body) {
 const next=structuredClone(data), groups=projectPlaylists(tracks,next), byId=new Map(tracks.map(t=>[t.id,t]));
 const exists=n=>groups.has(n), known=n=>{if(!safeName(n)||!exists(n))throw Error('Playlist no disponible.');return n;};
 const newName=v=>{const n=cleanName(v);if([...groups.keys()].some(x=>x.toLocaleLowerCase('es')===n.toLocaleLowerCase('es')))throw Error('Ya existe una playlist con ese nombre.');return n;};
 const local=n=>{const e=next.lists.find(x=>x.name===known(n)&&x.local);if(!e)throw Error('Solo se puede renombrar o eliminar una playlist creada en Pi Music.');return e;};
 const add=(name,t)=>{const e=entryFor(next,name),items=groups.get(name)||[];if(items.some(x=>trackIdentity(x)===trackIdentity(t)))return;
  e.removed=e.removed.filter(id=>id!==t.id);if(t.playlist!==name&&!e.added.includes(t.id))e.added.push(t.id);
  if(e.order.length&&!e.order.includes(t.id))e.order.push(t.id);
 };
 const remove=(name,t)=>{const e=entryFor(next,name),ids=new Set((groups.get(name)||[]).filter(x=>trackIdentity(x)===trackIdentity(t)).map(x=>x.id));if(!ids.size)throw Error('La canción no pertenece a esa playlist.');
  e.added=e.added.filter(id=>!ids.has(id));e.order=e.order.filter(id=>!ids.has(id));for(const id of ids)if(byId.get(id)?.playlist===name&&!e.removed.includes(id))e.removed.push(id);
 };
 const action=body?.action;
 if(action==='create'){if(next.lists.length>=1000)throw Error('Límite de playlists alcanzado.');const name=newName(body.name);next.lists.push({name,local:true,added:[],removed:[],order:[]});}
 else if(action==='rename'){const e=local(body.name),name=newName(body.target);next.order=next.order.map(n=>n===e.name?name:n);e.name=name;}
 else if(action==='delete'){const e=local(body.name);next.lists=next.lists.filter(x=>x!==e);next.order=next.order.filter(n=>n!==e.name);}
 else if(action==='playlist-up'||action==='playlist-down'){const name=known(body.name),names=orderedPlaylistNames([...groups.keys()].sort((a,b)=>a.localeCompare(b,'es')),next),i=names.indexOf(name),j=i+(action==='playlist-up'?-1:1);if(j>=0&&j<names.length)[names[i],names[j]]=[names[j],names[i]];next.order=names;}
 else if(action==='reset-order'){next.order=[];}
 else {
  const t=byId.get(body?.id);if(!t)throw Error('Canción no disponible.');
  if(action==='add')add(known(body.target),t);
  else if(action==='remove')remove(known(body.source),t);
  else if(action==='move'){const source=known(body.source),target=known(body.target);if(source===target)throw Error('Selecciona dos playlists diferentes.');add(target,t);remove(source,t);}
  else if(action==='track-up'||action==='track-down'){
   const name=known(body.source),rows=groups.get(name)||[],key=trackIdentity(t);
   const byKey=new Map();for(const row of rows){const k=trackIdentity(row);if(!byKey.has(k))byKey.set(k,{key:k,ids:[]});byKey.get(k).ids.push(row.id);}const blocks=[...byKey.values()];
   const i=blocks.findIndex(b=>b.key===key);if(i<0)throw Error('La canción no pertenece a esa playlist.');const j=i+(action==='track-up'?-1:1);if(j>=0&&j<blocks.length)[blocks[i],blocks[j]]=[blocks[j],blocks[i]];entryFor(next,name).order=blocks.flatMap(b=>b.ids);
  } else throw Error('Acción no disponible.');
 }
 return next;
}
export class PlaylistStore {
 constructor(directory){this.file=path.join(directory,'local-playlists-v1.json');this.data=empty();this.revision='none';this.writes=Promise.resolve();}
 async load(){try{const d=JSON.parse(await fs.readFile(this.file,'utf8'));if(!Array.isArray(d.lists)||!Array.isArray(d.order))throw Error('Invalid playlist store');this.data={lists:d.lists.filter(e=>e&&safeName(e.name)&&typeof e.local==='boolean'&&['added','removed','order'].every(k=>Array.isArray(e[k])&&e[k].every(validId))),order:d.order.filter(safeName)};this.revision=crypto.createHash('sha256').update(JSON.stringify(this.data)).digest('hex').slice(0,20);}catch(e){if(e.code!=='ENOENT')throw e;}}
 change(tracks,body){const task=this.writes.then(async()=>{const next=changePlaylists(this.data,tracks(),body);await fs.mkdir(path.dirname(this.file),{recursive:true});await fs.writeFile(this.file+'.tmp',JSON.stringify(next),{mode:0o600});await fs.rename(this.file+'.tmp',this.file);this.data=next;this.revision=crypto.createHash('sha256').update(JSON.stringify(next)).digest('hex').slice(0,20);return next;});this.writes=task.catch(()=>{});return task;}
}
export function registerPlaylists(app,{store,tracks,requireManagementAction}){
 app.post('/api/playlists/action',requireManagementAction,async(req,res)=>{try{res.set('Cache-Control','no-store').json(await store.change(tracks,req.body));}catch(e){res.status(400).json({error:e.message});}});
}
