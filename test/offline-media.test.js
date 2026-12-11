import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runWorker } from '../test-support/shell.js';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
const track = 'https://player.test/api/tracks/sample/stream?v=8';
const cached = {
  async match(url) {
    assert.equal(url, track);
    return new Response('0123456789', { headers: { 'Content-Type': 'audio/wav' } });
  },
};
const worker = runWorker(source, cached);

for (const [range, bytes, part] of [
  ['bytes=0-1', '01', '0-1'],
  ['bytes=7-', '789', '7-9'],
  ['bytes=-3', '789', '7-9'],
  ['bytes=9-20', '9', '9-9'],
  ['bytes=10-', '', '*'],
]) {
  test('offline playback handles ' + range, async () => {
    let result;
    worker.fetch({
      request: new Request(track, { headers: { Range: range } }),
      respondWith(task) { result = task; },
    });
    const response = await result;
    assert.equal(response.status, bytes ? 206 : 416);
    assert.equal(response.headers.get('Content-Range'), 'bytes ' + part + '/10');
    if (bytes) {
      assert.equal(response.headers.get('Content-Length'), String(bytes.length));
      assert.equal(response.headers.get('Content-Type'), 'audio/wav');
    }
    assert.equal(await response.text(), bytes);
  });
}
