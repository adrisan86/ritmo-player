const translationEndpoint = 'https://translate.googleapis.com/translate_a/single';
const maxChunkLength = 2400;

function chunks(lines) {
  const result = [];
  let current = [];
  let currentLength = 0;

  for (const line of lines) {
    const text = String(line || '').trim();
    if (!text) {
      if (current.length) {
        result.push(current);
        current = [];
        currentLength = 0;
      }
      result.push(['']);
      continue;
    }
    if (current.length && currentLength + text.length + 1 > maxChunkLength) {
      result.push(current);
      current = [];
      currentLength = 0;
    }
    current.push(text);
    currentLength += text.length + 1;
  }
  if (current.length) result.push(current);
  return result;
}

export function translationLines(payload) {
  return (payload?.lines || []).map((line) => String(line?.text || '').trim());
}

export async function translateLyrics(payload, target = 'es', providerFetch = null) {
  const sourceLines = translationLines(payload);
  if (!sourceLines.length) return { available: false, target, lines: [] };

  const translated = [];
  let detectedLanguage = '';
  for (const group of chunks(sourceLines)) {
    if (group.length === 1 && !group[0]) {
      translated.push('');
      continue;
    }
    const query = new URLSearchParams({
      client: 'gtx',
      sl: 'auto',
      tl: target,
      dt: 't',
      q: group.join('\n'),
    });
    const url = `${translationEndpoint}?${query}`;
    const headers = { 'User-Agent': 'PiMusicWeb/1.2 (personal local music player)' };
    const response = providerFetch
      ? await providerFetch('Translation', url, { timeoutMs: 30000, headers })
      : await fetch(url, { signal: AbortSignal.timeout(30000), headers });
    if (!response.ok) throw new Error(`Translation HTTP ${response.status}`);
    const data = await response.json();
    const text = Array.isArray(data?.[0]) ? data[0].map((part) => part?.[0] || '').join('') : '';
    const lines = text.replace(/\r/g, '').split('\n');
    // Google normally preserves line breaks. Keeping the original beside a whole
    // translated block is safer than attaching a wrong sentence to a lyric line.
    if (lines.length !== group.length) {
      translated.push(...group.map((_line, index) => index === 0 ? text.trim() : ''));
    } else {
      translated.push(...lines.map((line) => line.trim()));
    }
    detectedLanguage ||= String(data?.[2] || '').toLowerCase();
  }

  if (detectedLanguage === target || detectedLanguage.startsWith(`${target}-`)) {
    return { available: false, skipped: true, target, sourceLanguage: detectedLanguage, lines: [] };
  }
  return {
    available: translated.some(Boolean),
    target,
    sourceLanguage: detectedLanguage || 'unknown',
    lines: translated,
  };
}
