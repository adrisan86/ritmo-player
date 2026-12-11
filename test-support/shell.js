import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

// Inspect the worker's actual install event, including lazy settings and management.
// The cache uses full URLs, so a different ?v= would fail on a cold offline launch.
export async function checkOfflineShell(base, html) {
  const worker = await fetch(base + '/sw.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-type'), /javascript/);

  const precached = new Set();
  const handlers = {};
  const cache = { addAll(paths) { for (const path of paths) precached.add(path); } };
  runInNewContext(await worker.text(), {
    self: {
      addEventListener(name, handler) { handlers[name] = handler; },
      skipWaiting() {},
    },
    caches: { async open() { return cache; } },
  });
  let installing;
  handlers.install({ waitUntil(task) { installing = task; } });
  await installing;

  const sources = new Map();
  for (const path of precached) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    const type = response.headers.get('content-type');
    if (/\.js(\?|$)/.test(path)) {
      assert.match(type, /javascript/, path);
      sources.set(path, await response.text());
    } else {
      if (/\.css(\?|$)/.test(path)) assert.match(type, /text\/css/, path);
      await response.body.cancel();
    }
  }

  assert.ok(precached.has('/pi-music/'));
  sources.set('/pi-music/', html);
  for (const [file, source] of sources) {
    for (const [, asset] of source.matchAll(/['"]((?:\.\/|\/)[\w.-]+\.(?:js|css)(?:\?[^'"]+)?)['"]/g)) {
      const url = new URL(asset, base + file);
      if (url.pathname === '/sw.js') continue; // Updated by the browser outside the worker cache.
      assert.ok(precached.has(url.pathname + url.search), file + ' needs ' + asset);
    }
  }
}


export function runWorker(source, cache) {
  const handlers = {};
  runInNewContext(source, {
    URL, Response,
    self: {
      location: { origin: 'https://player.test' },
      addEventListener(name, handler) { handlers[name] = handler; },
      skipWaiting() {},
    },
    caches: { async open() { return cache; } },
  });
  return handlers;
}
