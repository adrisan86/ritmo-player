import { lyricsPayload, selectLyricsMatch } from './lyrics.js';

// LRCLIB and embedded-library adapters composed through narrow injected ports.
export function createLyricsLookup({ library, providerFetch, enableOnline = true }) {
  return async function lookupLyrics(track) {
    const local = await library.lyrics(track.id);
    if (local) return lyricsPayload(local);
    if (!enableOnline) return lyricsPayload({ source: "none" });

    const query = new URLSearchParams({
      track_name: track.title,
      artist_name: track.artist,
    });
    const upstream = await providerFetch('LRCLIB', `https://lrclib.net/api/search?${query}`, {
      headers: { 'User-Agent': 'PiMusicWeb/1.1 (local Raspberry Pi music player)' },
      timeoutMs: 25000,
    });
    if (!upstream.ok) throw new Error(`LRCLIB HTTP ${upstream.status}`);
    const data = selectLyricsMatch(await upstream.json(), track);
    return data
      ? lyricsPayload({ syncedLyrics: data.syncedLyrics, plainLyrics: data.plainLyrics, source: 'lrclib' })
      : lyricsPayload({ source: 'none' });
  };
}
