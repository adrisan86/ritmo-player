import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
export const frequencies = [60, 150, 400, 1000, 2400, 6000, 12000];
export function soundProfile(value) {
  if (typeof value !== 'string' || value.length > 50) throw Error('Ajustes de sonido inválidos');
  const parts = value.split(',');
  if (parts.length !== 8 || !/^[01]$/.test(parts[0]) || parts.slice(1).some(v => !/^-?\d{1,2}$/.test(v) || Math.abs(Number(v)) > 8)) throw Error('Ajustes de sonido inválidos');
  return { normalize: parts[0] === '1', bands: parts.slice(1).map(Number) };
}
export function soundFilters(profile, measurement) {
  const filters = profile.bands.flatMap((gain,i) => gain ? ['equalizer=f='+frequencies[i]+':t=q:w=1:g='+gain] : []);
  if (profile.normalize) {
    // Measured peak-safe fixed gain preserves dynamics and avoids the expensive
    // oversampled loudnorm analysis for an unchanged, untrimmed track with flat EQ.
    if (!filters.length && Number.isFinite(measurement?.lufs) && Number.isFinite(measurement?.truePeak)) {
      const gain=Math.min(12,-16-measurement.lufs,-2-measurement.truePeak);
      filters.push('volume='+gain.toFixed(2)+'dB');
    } else filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  }
  else if (filters.length) filters.push('alimiter=limit=0.84:level=false:latency=true');
  return filters.join(',');
}
export function createSoundCache({ execute = run, maxEntries = 8, maxBytes = 160*1024*1024 } = {}) {
  const entries = new Map(), pending = new Map();
  let dir, jobs = Promise.resolve(), bytes = 0;
  function cacheKey(track,value,filter) {
    return crypto.createHash('sha256').update(JSON.stringify([track.id,track.filePath,track.size,track.mtimeMs,value,filter])).digest('hex');
  }
  function peek(track,value,measurement) {
    const filter=soundFilters(soundProfile(value),measurement);
    if (!filter) return track;
    const key=cacheKey(track,value,filter),entry=entries.get(key);
    if(entry){entries.delete(key);entries.set(key,entry);}
    return entry||null;
  }
  async function get(track, value, measurement) {
    const profile = soundProfile(value), filter = soundFilters(profile,measurement);
    if (!filter) return track;
    if (!track?.filePath || !Number.isFinite(track.duration) || track.duration <= 0 || track.duration > 1200) throw Error('Pista no compatible');
    const key = cacheKey(track,value,filter);
    if (entries.has(key)) { const e=entries.get(key); entries.delete(key); entries.set(key,e); return e; }
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 2) throw Error('Procesador de audio ocupado');
    const task = jobs.catch(()=>{}).then(async () => {
      dir ||= await fs.mkdtemp(path.join(os.tmpdir(),'pi-music-sound-'));
      const output=path.join(dir,key+'.mp3');
      try {
        await execute('ffmpeg',['-nostdin','-v','error','-threads','1','-i',track.filePath,'-vn','-map','0:a:0','-filter_threads','1','-af',filter,'-ar','44100','-c:a','libmp3lame','-q:a','2','-threads','1','-y',output],{timeout:90000,maxBuffer:128*1024,killSignal:'SIGKILL'});
        const stat=await fs.stat(output);
        if (!stat.size || stat.size>maxBytes) throw Error('Audio procesado inválido');
        while (entries.size>=maxEntries || bytes+stat.size>maxBytes) {
          const oldest=entries.keys().next().value; if(oldest===undefined)break;
          const item=entries.get(oldest);entries.delete(oldest);bytes-=item.size;
          await fs.rm(item.filePath,{force:true});
        }
        const item={...track,filePath:output,size:stat.size,extension:'.mp3'};
        entries.set(key,item);bytes+=item.size;return item;
      } catch(error) { await fs.rm(output,{force:true}).catch(()=>{}); throw error; }
    }).finally(()=>pending.delete(key));
    jobs=task;pending.set(key,task);return task;
  }
  return {get,peek,async close(){await jobs.catch(()=>{});if(dir)await fs.rm(dir,{recursive:true,force:true});}};
}
