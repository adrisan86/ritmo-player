const TIMESTAMP = /\[(-?)(\d{1,3}):(\d{2}(?:[.:]\d{1,3})?)\]/g;
const METADATA = /^\[(?:ar|al|ti|au|by|offset|re|ve|length):.*\]$/i;

function secondsFor(minutes, seconds) {
  return Number(minutes) * 60 + Number(String(seconds).replace(':', '.'));
}

export function parseSyncedLyrics(value) {
  if (typeof value !== 'string') return [];
  const lines = [];

  for (const rawLine of value.replace(/\r/g, '').split('\n')) {
    const matches = [...rawLine.matchAll(TIMESTAMP)];
    if (!matches.length) continue;
    const text = rawLine.replace(TIMESTAMP, '').trim();
    if (!text) continue;
    for (const match of matches) {
      lines.push({ time: (match[1] === '-' ? -1 : 1) * secondsFor(match[2], match[3]), text });
    }
  }

  return lines
    .filter((line) => Number.isFinite(line.time))
    .sort((left, right) => left.time - right.time);
}

export function parsePlainLyrics(value) {
  if (typeof value !== 'string') return [];
  return value
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(TIMESTAMP, '').trim())
    .filter((line) => line && !METADATA.test(line))
    .slice(0, 2000);
}

export function lyricsPayload({ syncedLyrics, plainLyrics, source }) {
  const synced = parseSyncedLyrics(syncedLyrics);
  const plain = parsePlainLyrics(plainLyrics || syncedLyrics);
  return {
    available: synced.length > 0 || plain.length > 0,
    synced: synced.length > 0,
    lines: synced.length > 0 ? synced : plain.map((text) => ({ time: null, text })),
    source,
  };
}

function comparable(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

export function selectLyricsMatch(records, track) {
  if (!Array.isArray(records) || records.length === 0) return null;
  const wantedTitle = comparable(track.title);
  const wantedArtist = comparable(track.artist);
  const wantedAlbum = comparable(track.album);

  const ranked = records.map((record) => {
    const title = comparable(record.trackName || record.name);
    const artist = comparable(record.artistName);
    const album = comparable(record.albumName);
    let score = 0;
    if (title === wantedTitle) score += 20;
    else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 8;
    if (artist === wantedArtist) score += 14;
    else if (artist.includes(wantedArtist) || wantedArtist.includes(artist)) score += 6;
    if (album && album === wantedAlbum) score += 4;
    if (record.syncedLyrics) score += 2;

    const difference = Math.abs(Number(record.duration) - Number(track.duration));
    if (Number.isFinite(difference)) {
      if (difference <= 2) score += 20;
      else if (difference <= 8) score += 7;
      else if (difference > 30) score -= 8;
    }
    return { record, score };
  }).sort((left, right) => right.score - left.score);

  return ranked[0].score >= 20 ? ranked[0].record : null;
}
