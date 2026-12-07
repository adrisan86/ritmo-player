import {compileSearch,groupSearchRecord} from './smart-search.js?v=1';
// Local catalog: identity and sorting are independent of playlists and search.
const compare = (a,b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base', numeric: true });
const clean = value => String(value || '').trim().normalize('NFC').replace(/\s+/g, ' ');
const key = value => clean(value).toLocaleLowerCase('es');
export const searchKey = value => clean(value).normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');
export const artistNames = track => {
  const names = (Array.isArray(track.artists) ? track.artists : []).map(clean).filter(Boolean);
  return [...new Map((names.length ? names : [clean(track.artist) || 'Artista desconocido']).map(name => [key(name),name])).values()];
};
export const artistKey = name => key(name);
export const albumKey = track => JSON.stringify([key(track.albumArtist || track.artist || 'Artista desconocido'), key(track.album || 'Álbum desconocido')]);

export function buildCatalog(tracks) {
  const artists = new Map(), albums = new Map();
  for (const track of tracks) {
    const id = albumKey(track);
    const artist = clean(track.albumArtist || track.artist) || 'Artista desconocido';
    const name = clean(track.album) || 'Álbum desconocido';
    if (!albums.has(id)) albums.set(id,{ id,name,artist,tracks:[],coverUrl:track.coverUrl || '/icon.svg',year:null });
    const album = albums.get(id);
    album.tracks.push(track);
    if (Number.isInteger(track.year) && track.year > 0) album.year = Math.min(album.year ?? track.year, track.year);
    for (const name of artistNames(track)) {
      const id = artistKey(name);
      if (!artists.has(id)) artists.set(id,{id,name,tracks:[],albumIds:new Set(),coverUrl:track.coverUrl || '/icon.svg'});
      const entry = artists.get(id);
      entry.tracks.push(track);
      entry.albumIds.add(album.id);
    }
  }
  return {artists,albums};
}

export function catalogMatches(group, query) {
  return compileSearch(query).score(groupSearchRecord(group))>=0;
}

export function sortGroups(groups, order) {
  return [...groups].sort((a,b) => {
    if (order === 'za') return compare(b.name,a.name) || compare(a.artist,b.artist);
    if (order === 'count') return b.count-a.count || compare(a.name,b.name);
    if (order === 'artist') return compare(a.artist,b.artist) || compare(a.name,b.name);
    if (order === 'year') return (b.year || 0)-(a.year || 0) || compare(a.name,b.name);
    return compare(a.name,b.name) || compare(a.artist,b.artist);
  });
}

export function sortCatalogTracks(tracks, order) {
  const number = n => Number.isInteger(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER;
  const albumOrder = (a,b) => number(a.discNumber || 1)-number(b.discNumber || 1) ||
    number(a.trackNumber)-number(b.trackNumber) || compare(a.title,b.title);
  const title = (a,b) => compare(a.title,b.title) || compare(a.artist,b.artist);
  if (order === 'default') return tracks;
  return [...tracks].sort((a,b) => {
    if (order === 'artist') return compare(a.artist,b.artist) || compare(a.album,b.album) || albumOrder(a,b);
    if (order === 'album') return compare(a.album,b.album) || compare(a.albumArtist || a.artist,b.albumArtist || b.artist) || albumOrder(a,b);
    if (order === 'track') return albumOrder(a,b);
    if (order === 'year') return (b.year || 0)-(a.year || 0) || compare(a.album,b.album) || albumOrder(a,b);
    return title(a,b);
  });
}

export function resolveCatalogGroup(map, id) {
  if (map.has(id)) return map.get(id);
  // Legacy saved album views used the name alone; never combine ambiguous albums.
  const matches = [...map.values()].filter(group => group.name === id);
  return matches.length === 1 ? matches[0] : undefined;
}
