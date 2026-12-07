import fs from 'node:fs/promises';
import path from 'node:path';

export class ProviderDeferredError extends Error {
  constructor(provider, retryAt, status = 429) {
    super(`${provider} HTTP ${status}; reintento pendiente`);
    this.name = 'ProviderDeferredError';
    this.provider = provider;
    this.retryAt = retryAt;
  }
}

export const waitForProvider = (milliseconds) => new Promise((resolve) => {
  const timer = setTimeout(resolve, Math.max(1, milliseconds));
  timer.unref?.();
});

// One shared queue per provider: chunked translations and background workers
// must obey the same spacing and cooldown, including after a process restart.
export function createProviderFetch(stateFile) {
  const queues = new Map();
  let states = {};
  let writes = Promise.resolve();
  const loaded = fs.readFile(stateFile, 'utf8').then((raw) => {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) states = value;
  }).catch((error) => {
    if (error.code !== 'ENOENT') console.warn(`Provider state: ${error.message}`);
  });

  function persist() {
    const raw = JSON.stringify(states);
    writes = writes.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(stateFile), { recursive: true });
      const temporary = `${stateFile}.${process.pid}.tmp`;
      await fs.writeFile(temporary, raw);
      await fs.rename(temporary, stateFile);
    });
    return writes;
  }

  async function request(provider, url, options) {
    await loaded;
    const state = states[provider] ||= { retryAt: 0, failures: 0, lastRequestAt: 0 };
    const spacing = provider === 'Translation' ? 3000 : 500;
    if (state.retryAt > Date.now()) throw new ProviderDeferredError(provider, state.retryAt);
    await waitForProvider(state.lastRequestAt + spacing - Date.now());
    const { timeoutMs = 30000, ...fetchOptions } = options;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      state.lastRequestAt = Date.now();
      let response;
      try {
        response = await fetch(url, { ...fetchOptions, signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        if (attempt === 2) throw error;
        await waitForProvider(2000 * (2 ** attempt));
        continue;
      }
      if (response.status === 429) {
        const header = response.headers.get('retry-after');
        const seconds = Number(header);
        const explicit = header && Number.isFinite(seconds)
          ? Date.now() + Math.max(0, seconds) * 1000
          : Date.parse(header || '') || 0;
        state.failures = Math.min(8, (Number(state.failures) || 0) + 1);
        const base = provider === 'Translation' ? 30 * 60_000 : 60_000;
        state.retryAt = Math.max(explicit, Date.now() + Math.min(24 * 60 * 60_000, base * (2 ** (state.failures - 1))));
        await response.body?.cancel().catch(() => {});
        await persist();
        throw new ProviderDeferredError(provider, state.retryAt);
      }
      if (response.status >= 500 && attempt < 2) {
        await response.body?.cancel().catch(() => {});
        await waitForProvider(2000 * (2 ** attempt));
        continue;
      }
      if (!response.ok) throw new Error(`${provider} HTTP ${response.status}`);
      if (state.failures || state.retryAt) {
        state.failures = 0;
        state.retryAt = 0;
        await persist();
      }
      return response;
    }
  }

  return (provider, url, options = {}) => {
    const next = (queues.get(provider) || Promise.resolve()).catch(() => {}).then(() => request(provider, url, options));
    queues.set(provider, next);
    return next;
  };
}
