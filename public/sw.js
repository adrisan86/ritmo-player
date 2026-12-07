const CACHE = 'pi-music-shell-v75-ritmo-icon';
const LIBRARY_CACHE = 'pi-music-library-v1';
const MEDIA_CACHE = 'pi-music-media-v2';
const SHELL = [
  '/',
  '/?app=pi-music',
  '/pi-music/',
  '/styles.css?v=20261203-ritmo-icon',
  '/app.js?v=20261201-live-eq-offline',
  '/pwa-media.js?v=7',
  '/audio-trim.js?v=1',
  '/sound-controls.js?v=5',
  '/audio-quality.js?v=3',
  '/catalog.js?v=2',
  '/smart-search.js?v=1',
  '/song-versions.js?v=5',
  '/playlist-model.js?v=4',
  '/playlist-editor.js?v=2',
  '/management-loader.js?v=20261201-smart-search',
  '/icon.svg',
  '/icon.svg?v=ritmo-20261203',
  '/favicon.ico?v=ritmo-20261203',
  '/apple-touch-icon.png',
  '/apple-touch-icon.png?v=ritmo-20261203',
  '/pi-music-ritmo-192.png',
  '/pi-music-ritmo-512.png',
  '/manifest.webmanifest',
  '/pi-music/manifest.webmanifest',
];
// Fetch the complete lazy module graph for offline use, without evaluating it.
const LAZY_SHELL = [
  '/management.js?v=20261201-smart-search',
  '/admin-center.js?v=4',
  '/settings.js?v=20261201-identity',
  '/settings.css?v=20261020-perf-1',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    await cache.addAll(SHELL);
    await cache.addAll(LAZY_SHELL);
  }));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const previous = keys.filter(key => key.startsWith('pi-music-shell-') && key !== CACHE);
    const library = await caches.open(LIBRARY_CACHE);
    if (!await library.match('/api/library')) {
      for (const key of previous.slice().reverse()) {
        const response = await caches.match('/api/library', { cacheName: key });
        if (!response) continue;
        await library.put('/api/library', response);
        break;
      }
    }
    await Promise.all(previous.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function cachedMediaResponse(request) {
  const url = new URL(request.url);
  const cache = await caches.open(MEDIA_CACHE);
  const cached = await cache.match(url.href) || (!url.search ? await cache.match(url.pathname) : null);
  if (!cached) return null;

  const range = request.headers.get('range');
  if (!range) return cached;

  const match = range.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return cached;

  const blob = await cached.blob();
  const size = blob.size;
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if ((!match[1] && (!match[2] || Number(match[2]) <= 0)) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${size}` },
    });
  }

  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Type': cached.headers.get('Content-Type') || 'audio/mpeg',
    },
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/tracks/') && url.pathname.endsWith('/stream')) {
    event.respondWith(cachedMediaResponse(event.request).then((cached) => cached || fetch(event.request)));
    return;
  }

  if (url.pathname === '/api/library') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          if (response.ok) event.waitUntil(caches.open(LIBRARY_CACHE).then(cache => cache.put(event.request, copy)));
          return response;
        })
        .catch(() => caches.open(LIBRARY_CACHE).then(cache => cache.match(event.request))),
    );
    return;
  }

  if (/^\/api\/tracks\/[^/]+\/cover$/.test(url.pathname)) {
    event.respondWith((async () => {
      // Versioned URLs change with the file, so a hit is fresh without a request.
      const cached = await caches.match(event.request);
      if (url.searchParams.has('v') && cached) return cached;
      try {
        let response = await fetch(event.request);
        if (response.status === 404) response = await caches.match('/icon.svg') || response;
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then(cache => cache.put(event.request, copy)));
        }
        return response;
      } catch { return cached || await caches.match('/icon.svg'); }
    })());
    return;
  }
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        if (response.ok) event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)));
        return response;
      })
      .catch(() => caches.match(event.request)),
  );
});
