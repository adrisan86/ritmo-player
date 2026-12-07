import {songKey} from './song-versions.js?v=5';
export const trackIdentity=t=>songKey(t)||'id:'+t.id;
export function projectPlaylists(tracks, edits={}) {
 const groups=new Map(), byId=new Map(tracks.map(t=>[t.id,t]));
 for(const t of tracks){if(!groups.has(t.playlist))groups.set(t.playlist,[]);groups.get(t.playlist).push(t);}
 for(const rows of groups.values())rows.sort((a,b)=>(a.spotifyPosition??Number.MAX_SAFE_INTEGER)-(b.spotifyPosition??Number.MAX_SAFE_INTEGER)||String(a.title).localeCompare(String(b.title),'es'));
 for(const entry of edits.lists||[]){
  const removed=new Set(entry.removed||[]), existing=groups.get(entry.name)||[];
  const items=existing.filter(t=>!removed.has(t.id)), ids=new Set(items.map(t=>t.id)), keys=new Set(items.map(trackIdentity));
  for(const id of entry.added||[]){const t=byId.get(id);if(t&&!ids.has(id)&&!keys.has(trackIdentity(t))){items.push(t);ids.add(id);keys.add(trackIdentity(t));}}
  if(entry.order?.length){const ranks=new Map(entry.order.map((id,i)=>[id,i]));items.sort((a,b)=>(ranks.get(a.id)??Number.MAX_SAFE_INTEGER)-(ranks.get(b.id)??Number.MAX_SAFE_INTEGER));}
  if(entry.local||groups.has(entry.name)||items.length)groups.set(entry.name,items);
 }
 return groups;
}
export function orderedPlaylistNames(names, edits={}) {
 const rank=new Map((edits.order||[]).map((name,i)=>[name,i]));
 return [...names].sort((a,b)=>(rank.get(a)??Number.MAX_SAFE_INTEGER)-(rank.get(b)??Number.MAX_SAFE_INTEGER));
}
