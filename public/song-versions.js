// One identity per song, independent of playlist, release and explicit recording variants.
// Never collapse unknown artists or different collaborators.
const legacyNormalize=value=>String(value||'').normalize('NFKC').toLocaleLowerCase('es').replace(/[’']/g,"'").replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const legacyQualifier=String.raw`(?:live|en vivo|en directo|en concierto|directo|(?:\d{4}\s+)?remaster(?:ed|izado|izada)?|remix|mix|version|versi[oó]n|acoustic|ac[uú]stic[oa]|demo|karaoke|instrumental|radio edit|extended|edit|mono|stereo)`;
const legacySuffixPattern=new RegExp(String.raw`\s*(?:\((?:${legacyQualifier})\b[^)]*\)|\[(?:${legacyQualifier})\b[^\]]*\]|\s+[-–—]\s*(?:${legacyQualifier})\b.*)$`,'iu');
const normalize=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase('es').replace(/[’'‘]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const qualifier=String.raw`(?:(?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed|izado|izada|isation)?|(?:\d{4}\s+)?(?:live|en vivo|en directo|en concierto|ao vivo|directo|acoustic|ac[uú]stic[oa]|demo|karaoke|instrumental|radio edit|extended|edit|mono|stereo|remix|mix|version|versi[oó]n|single version|album version|original mix|original version|deluxe|bonus track|re-recorded|rerecorded|studio version|versi[oó]n de estudio))`;
const suffixPattern=new RegExp(String.raw`\s*(?:\((?:${qualifier})\b[^)]*\)|\[(?:${qualifier})\b[^\]]*\]|\s+[-–—]\s*(?:${qualifier})\b.*)$`,'iu');
// Explicit release/film credits are metadata, not part of the song identity.
const releaseSuffix=/(?:\s+[-–—]\s*|\s*\(\s*|\s*\[\s*)(?:from\s+(?:(?:the\s+)?(?:[\w]+\s+){0,4}(?:film|movie)\s*[, :]*|[^\n]{0,40}?[“"'‘])[^\n]*|from\s+[^\n]+(?:soundtrack|\/score)\b[^\n]*|soundtrack version\b[^\n]*|\d{1,2}["'’]+\s+(?:version|edit|mix)\b[^\n]*|(?:\d{4}\s+)?collection remaster\b[^\n]*|(?:\d{1,2}["'’]+\s+)?(?:single|extended|long|alternate|original club|radio)\s+(?:version|edit|mix|instrumental)\b[^\n]*|(?:[\p{L}\p{N}]+\s+){1,5}(?:remix|mix)\b[^\n]*|re-record\b[^\n]*|nueva versi[oó]n\b[^\n]*|slowed\s*\+\s*reverb\b[^\n]*|lofi\b[^\n]*|the tv theme\b[^\n]*)$/iu;
function canonicalBase(title){let base=String(title||'').trim(),previous;do{previous=base;base=strip(base,suffixPattern).replace(releaseSuffix,'').trim()}while(base&&previous!==base);return base;}
const featPattern=/\s*(?:\((?:feat\.?|ft\.?|featuring|con)\s+([^)]*)\)|\[(?:feat\.?|ft\.?|featuring)\s+([^\]]*)\]|\s+[-–—]\s*(?:feat\.?|ft\.?|featuring)\s+(.+))$/iu;
function strip(title,pattern){let s=String(title||'').trim(),prev;do{prev=s;s=s.replace(pattern,'').trim()}while(s&&s!==prev);return s;}
function titleParts(title){let base=canonicalBase(title),guests=[];let match;
 while((match=base.match(featPattern))){guests.unshift(match[1]||match[2]||match[3]);base=canonicalBase(base.slice(0,match.index));}
 return {base,guests};
}
export function legacySongKey(t){const artist=legacyNormalize(t.artist),title=legacyNormalize(strip(t.title,legacySuffixPattern));return artist&&artist!=='artista desconocido'&&title?artist+'\u0000'+title:'';}
export const versionTitleKey=title=>normalize(titleParts(title).base);
export function versionArtistKey(value){return normalize(String(value||'').replace(/\b(?:feat\.?|ft\.?|featuring)\s+/giu,' ').replace(/\s*&\s*/g,' ')).replace(/^ac\s*dc$/,'acdc');}
// Recover only unambiguous file-name metadata and the known AC/DC slash split.
export function normalizeTrackMetadata(t){
 const file=String(t.relativePath||'').split('/').pop()?.replace(/\.[^.]+$/,'')||'';
 const dash=file.indexOf(' - ');
 if(dash<1)return t;
 const artist=file.slice(0,dash).trim(),title=file.slice(dash+3).trim();
 if(!artist||!title)return t;
 const unknown=!t.artist||['artista desconocido','unknown artist'].includes(normalize(t.artist));
 const splitAc=normalize(t.artist)==='ac'&&/^AC[-/]DC(?:\s|$)/i.test(artist)&&Array.isArray(t.artists)&&t.artists.length>=2&&/^DC(?:\s|$)/i.test(t.artists[1]);
 if(unknown&&(normalize(t.title)===normalize(file)||normalize(t.title)===normalize(title))){
  return {...t,legacyIdentityKey:legacySongKey(t),artist,artists:[artist],title};
 }
 if(splitAc){const corrected=artist.replace(/^AC[-/]DC/i,'AC/DC');return {...t,legacyIdentityKey:legacySongKey(t),artist:corrected,artists:[corrected],albumArtist:normalize(t.albumArtist)==='ac'?corrected:t.albumArtist};}
 return t;
}
export function songKey(t){
 if(typeof t.songIdentity==='string'&&t.songIdentity.includes('\u0000'))return t.songIdentity;
 t=normalizeTrackMetadata(t);
 let artist=versionArtistKey(t.artist);let {base,guests}=titleParts(t.title);
 const solo=base.match(/\s+[-–—]\s*s[oó]lo\s+(.+)$/iu);if(solo&&normalize(solo[1])===artist.split(' ')[0])base=base.slice(0,solo.index).trim();
 const title=normalize(base);
 if(!artist||artist==='artista desconocido'||artist==='unknown artist'||!title)return '';
 for(const raw of guests){const guest=versionArtistKey(raw);if(guest&&!(' '+artist+' ').includes(' '+guest+' '))artist+=' '+guest;}
 return artist+'\u0000'+title;
}
export function countUniqueSongs(tracks){return new Set(tracks.map(t=>songKey(t)||'id:'+t.id)).size;}
export function groupUniqueTracks(tracks){
 const groups=new Map();
 for(const t of tracks){const key=songKey(t)||'id:'+t.id;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(t);}
 return [...groups.values()].map(group=>group.find(t=>t.id===group[0].canonicalTrackId)||preferredVersion(group)||group[0]);
}
export function versionKind(t){
 const title=String(t.title||''),album=String(t.album||'');
 const annotation=title.match(suffixPattern)?.[0]||title.match(releaseSuffix)?.[0]||'';
 const text=normalize(annotation+' '+(album===t.playlist?'':album));
 if(/\b(karaoke|instrumental)\b/.test(text))return 'instrumental';
 if(/\b(live|en vivo|en directo|en concierto|ao vivo|directo)\b/.test(text))return 'live';
 if(/\b(acoustic|acustico|acustica|acústico|acústica|demo|re record|nueva version|alternate version|lofi|slowed)\b/.test(text))return 'alternate';
 if(/\b(remix|mix|extended|radio edit|edit|long version)\b/.test(text))return 'edit';
 if(/\b(remaster|remastered|remasterizado|remasterizada)\b/.test(text))return 'remaster';
 return 'unmarked';
}
export function versionQuality(t){return ({unmarked:0,remaster:1,edit:3,alternate:4,live:5,instrumental:6})[versionKind(t)];}
export function preferredVersion(tracks){
 if(!tracks.length)return null;
 const picked=tracks.find(t=>tracks.some(x=>x.preferredVersionId===t.id));
 if(picked)return picked;
 const playable=tracks.filter(t=>Number.isFinite(t.duration)&&t.duration>0);
 const ranked=[...(playable.length?playable:tracks)].sort((a,b)=>versionQuality(a)-versionQuality(b));
 const best=ranked.filter(t=>versionQuality(t)===versionQuality(ranked[0]));
 if(!playable.length)return best.sort((a,b)=>(b.bitrate||0)-(a.bitrate||0)||(b.size||0)-(a.size||0)||String(a.id).localeCompare(String(b.id)))[0];
 const groups=[];
 for(const t of best.sort((a,b)=>a.duration-b.duration)){
  const g=groups.at(-1);if(g&&t.duration-g[0].duration<=3)g.push(t);else groups.push([t]);
 }
 const representative=groups.map(g=>g.sort((a,b)=>Number(['unflagged','corrected'].includes(b.artworkStatus))-Number(['unflagged','corrected'].includes(a.artworkStatus))||(b.bitrate||0)-(a.bitrate||0)||(b.size||0)-(a.size||0)||String(a.id).localeCompare(String(b.id)))[0]);
 // Prefer the more complete unmarked candidate only within the same quality.
 if(representative.length<=2)return representative.sort((a,b)=>b.duration-a.duration)[0];
 const mid=representative[Math.floor(representative.length/2)].duration;
 return representative.sort((a,b)=>Math.abs(a.duration-mid)-Math.abs(b.duration-mid)||b.duration-a.duration)[0];
}

export function projectSongIdentities(tracks) {
 const groups=new Map();
 for(const t of tracks){const key=songKey(t)||'id:'+t.id;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(t);}
 const representatives=new Map();
 for(const [key,group] of groups)representatives.set(key,preferredVersion(group)?.id||group[0].id);
 return tracks.map(t=>{const key=songKey(t);return {...t,songIdentity:key||null,canonicalTrackId:representatives.get(key||'id:'+t.id)};});
}
