// Application policy: injected cache, lookup and translation ports; no filesystem or HTTP.
export class LyricsService {
  #inFlight = new Map();
  #versions = new Map();

  constructor({ cache, lookup, translate, key }) {
    this.cache = cache;
    this.lookup = lookup;
    this.translate = translate;
    this.key = key;
  }

  read(track) { return this.cache.read(track); }

  async save(track, payload) {
    const key = this.key(track);
    this.#versions.set(key, (this.#versions.get(key) || 0) + 1);
    await this.cache.write(track, payload);
  }

  async remove(track) {
    const key = this.key(track);
    this.#versions.set(key, (this.#versions.get(key) || 0) + 1);
    this.#inFlight.delete(key);
    await this.cache.remove(track);
  }

  async resolve(track) {
    const key = this.key(track);
    const cached = await this.read(track);
    if (cached) return cached;
    if (this.#inFlight.has(key)) return this.#inFlight.get(key);
    const version = this.#versions.get(key) || 0;
    const pending = Promise.resolve().then(() => this.lookup(track)).then(async payload => {
      const current = await this.read(track);
      // A manual edit or deletion wins over an older upstream response.
      if ((this.#versions.get(key) || 0) !== version) return current || payload;
      if (current?.source === 'custom') return current;
      await this.cache.write(track, payload);
      return payload;
    }).finally(() => {
      if (this.#inFlight.get(key) === pending) this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, pending);
    return pending;
  }

  async resolveTranslation(track, payload) {
    if (!payload?.available) return { ...payload, translation: { available: false, target: 'es', lines: [] } };
    if (payload.translation?.target === 'es') return payload;
    const key = this.key(track);
    const version = this.#versions.get(key) || 0;
    const translation = await this.translate(payload);
    if ((this.#versions.get(key) || 0) !== version) return await this.read(track) || payload;
    const updated = { ...payload, translation };
    await this.cache.write(track, updated);
    return updated;
  }
}
