import fs from 'node:fs/promises';
import path from 'node:path';

export const defaultSettings = Object.freeze({ theme: 'system', sortOrder: 'spotify', hideDuplicates: true, autoSkip: true, autoSkipLimit: 5, syncEnabled: true, syncIntervalMinutes: 15, selectedPlaylistIds: [] });
export function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Ajustes no válidos.');
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(defaultSettings, key)) throw new Error(`Ajuste desconocido: ${key}`);
    const valid = key === 'theme' ? ['dark', 'light', 'system'].includes(value)
      : key === 'sortOrder' ? ['spotify', 'title', 'artist'].includes(value)
      : key === 'autoSkipLimit' ? Number.isInteger(value) && value >= 1 && value <= 20
      : key === 'syncIntervalMinutes' ? Number.isInteger(value) && value >= 5 && value <= 1440
      : key === 'selectedPlaylistIds' ? Array.isArray(value) && value.length <= 200 && value.every(id => typeof id === 'string' && /^[\w:-]{1,128}$/.test(id))
      : typeof value === 'boolean';
    if (!valid) throw new Error(`Valor no válido: ${key}`);
  }
  return input;
}
export class Preferences {
  constructor(directory) { this.file = path.join(directory, 'shared-preferences.json'); this.state = { settings: structuredClone(defaultSettings), exclusions: [] }; this.writes = Promise.resolve(); }
  async load() {
    try { const saved = JSON.parse(await fs.readFile(this.file, 'utf8')); this.state = { settings: { ...defaultSettings, ...validateSettings(saved.settings) }, exclusions: Array.isArray(saved.exclusions) ? saved.exclusions.map(String) : [] }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return this.snapshot();
  }
  snapshot() { return structuredClone(this.state); }
  update(input) { validateSettings(input); return this.mutate(state => { state.settings = { ...state.settings, ...input }; }); }
  exclude(ids, excluded) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => !/^[\w:-]{1,128}$/.test(String(id))) || typeof excluded !== 'boolean') throw new Error('Selección no válida.');
    return this.mutate(state => { const set = new Set(state.exclusions); ids.map(String).forEach(id => excluded ? set.add(id) : set.delete(id)); state.exclusions = [...set]; });
  }
  mutate(change) {
    const write = this.writes.then(async () => { const state = this.snapshot(); change(state); await fs.mkdir(path.dirname(this.file), { recursive: true }); const temp = `${this.file}.tmp`; await fs.writeFile(temp, JSON.stringify(state)); await fs.rename(temp, this.file); this.state = state; return this.snapshot(); });
    this.writes = write.catch(() => {}); return write;
  }
}
export function paginateFailures(items, exclusions, query = {}) {
  const visibility = ['all', 'visible', 'excluded'].includes(query.visibility) ? query.visibility : 'visible';
  const q = String(query.q || '').toLocaleLowerCase('es').slice(0, 200);
  const page = Math.max(1, Math.min(100000, Number.parseInt(query.page, 10) || 1));
  const pageSize = Math.max(1, Math.min(200, Number.parseInt(query.pageSize, 10) || 50));
  const excluded = new Set(exclusions);
  const filtered = items.map(item => ({ ...item, excluded: excluded.has(String(item.id)) })).filter(item => (visibility === 'all' || item.excluded === (visibility === 'excluded')) && `${item.artist} ${item.name} ${item.playlist} ${item.error}`.toLocaleLowerCase('es').includes(q));
  return { items: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, excludedIds: exclusions };
}
