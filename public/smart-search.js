// Local, deterministic search: no network requests or external AI.
export const normalizeSearch = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase('es').replace(/[’'‘]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const tokens = value => normalizeSearch(value).split(/\s+/).filter(Boolean);
const field = (value,weight) => {const text=normalizeSearch(value),words=[...new Set(text.split(' ').filter(Boolean))];return {text,words,compact:text.replace(/ /g,''),weight};};
export const searchRecord = track => ({
 fields:[field(track.title,3.8),field([track.artist,...(track.artists||[]),track.albumArtist].filter(Boolean).join(' '),3.2),field(track.album,1.5),field(track.playlist,0.65),field(track.genre,0.45)],
 title:field(track.title,1),artist:field(track.artist,1)
});
export const groupSearchRecord = group => searchRecord({title:group.name,artist:group.artist,album:group.year});
function distance(a,b,max) {
 if(Math.abs(a.length-b.length)>max)return max+1;
 let prevprev=null,prev=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){
  const row=[i];let min=i;
  for(let j=1;j<=b.length;j++){
   let n=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
   if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])n=Math.min(n,prevprev[j-2]+1);
   row[j]=n;min=Math.min(min,n);
  }
  if(min>max)return max+1;
  prevprev=prev;prev=row;
 }
 return prev[b.length];
}
export function compileSearch(query){
 const normalized=normalizeSearch(query).slice(0,200), terms=[...new Set(tokens(normalized))].slice(0,16),memo=new Map();
 if(!terms.length)return {active:false,score:()=>0};
 function wordScore(term,word,fuzzy){
  if(term===word)return 10;
  if(word.startsWith(term))return 7;
  if(term.length>=3&&word.includes(term))return 4;
  if(!fuzzy||term.length<4||word.length<3||term.length>40||word.length>40)return 0;
  let m=memo.get(term);if(!m){m=new Map();memo.set(term,m);}
  if(m.has(word))return m.get(word);
  const max=term.length>=7?2:1, d=distance(term,word,max),v=d<=max?(d===1?2.5:1.25):0;
  if(m.size<20000)m.set(word,v);
  return v;
 }
 function score(record,fuzzy=true){
  if(!record)return -1;
  let total=0;
  for(const term of terms){
   let best=0;
   for(const f of record.fields){
    if(!f.text)continue;
    let match=0;
    for(const word of f.words)match=Math.max(match,wordScore(term,word,fuzzy));
    // "acdc" matches AC/DC, but not arbitrary fragments across many words.
    if(term.length>=3&&f.compact===term)match=Math.max(match,9);
    if(term.length>=4&&match<7){for(let i=0;i<f.words.length-1;i++){if(f.words[i]+f.words[i+1]===term){match=Math.max(match,8);break;}}}
    best=Math.max(best,match*f.weight);
   }
   if(!best)return -1;
   total+=best;
  }
  if(record.title.words.length&&record.title.words.every(word=>terms.includes(word)))total+=30;
  if(record.title.text===normalized)total+=120;
  else if(record.title.text.startsWith(normalized))total+=45;
  else if(record.title.text.includes(normalized))total+=25;
  if(record.artist.text===normalized)total+=70;
  else if(record.artist.text.includes(normalized))total+=18;
  return total;
 }
 return {active:true,score};
}
export function rankedSearch(source,index,query){
 const search=compileSearch(query);
 if(!search.active)return source;
 const rank=fuzzy=>source.map((track,i)=>({track,i,score:search.score(index.get(track.id)||searchRecord(track),fuzzy)})).filter(x=>x.score>=0).sort((a,b)=>b.score-a.score||a.i-b.i).map(x=>x.track);
 const strict=rank(false);return strict.length?strict:rank(true);
}
