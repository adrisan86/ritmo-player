import { checkOfflineShell } from '../test-support/shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('starts with an isolated user library, serves UI and streams audio ranges', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'ritmo-smoke-'));
  const sock = createServer().listen(0, '127.0.0.1');
  await once(sock, 'listening');
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const audio = Buffer.alloc(1644);
  audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8); audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22); audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
  audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
  await mkdir(join(temp,'music')); await writeFile(join(temp,'music','Test Track.wav'),audio);
  const server = spawn(process.execPath,['server.js'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',MUSIC_DIR:join(temp,'music'),MANAGEMENT_DATA_DIR:join(temp,'data'),LYRICS_CACHE_DIR:join(temp,'lyrics'),ENABLE_ONLINE_LYRICS:'false'},stdio:'pipe'});
  let log=''; server.stderr.on('data', data => log+=data);
  const base='http://127.0.0.1:'+port;
  try {
    let health;
    for(let i=0;i<60;i++) {
      try { health=await fetch(base+'/api/health'); if(health.ok) break; } catch {}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(health?.ok, log);
    const ui=await fetch(base+'/pi-music/');
    const html = await ui.text();
    assert.ok(html.includes("<title>Pi Music</title>"));
    await checkOfflineShell(base, html);
    const manifest=await fetch(base+"/pi-music/manifest.webmanifest");
    assert.ok(manifest.ok);
    assert.equal((await manifest.json()).start_url,"/pi-music/");
    assert.ok((await fetch(base+"/pi-music/sw.js")).ok);
    const emptyOrPopulated=await fetch(base+'/api/library');
    assert.ok(emptyOrPopulated.ok);
    const lib=await emptyOrPopulated.json();
    const tracks=lib.tracks;
    assert.equal(tracks.length,1);
    const media=await fetch(base+'/api/tracks/'+tracks[0].id+'/stream',{headers:{Range:'bytes=0-31'}});
    assert.equal(media.status,206);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()),audio.subarray(0,32));
    const lyrics=await fetch(base+'/api/tracks/'+tracks[0].id+'/lyrics');
    assert.equal(lyrics.status,200);
    assert.equal((await lyrics.json()).available,false);
  } finally {
    if(server.exitCode===null){server.kill();await once(server,'exit');}
    await rm(temp,{recursive:true,force:true});
  }
});
