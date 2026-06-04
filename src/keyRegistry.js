export function createKeyRegistry(options = {}) {
  const ttlMs = Math.max(0, Number(options.ttlMs ?? 60 * 60 * 1000));
  const maxEntries = Math.max(1, Math.trunc(Number(options.maxEntries ?? 500)));
  const cacheResult = typeof options.cacheResult === 'function'
    ? options.cacheResult
    : (result) => result?.status === 'imported';
  const completed = new Map();
  const pending = new Map();

  function now() {
    return Date.now();
  }

  function purgeExpired() {
    const current = now();
    for (const [key, entry] of completed) {
      if (entry.expiresAt <= current) completed.delete(key);
    }
    while (completed.size > maxEntries) {
      completed.delete(completed.keys().next().value);
    }
  }

  async function process(key, task) {
    purgeExpired();
    const existing = completed.get(key);
    if (existing) {
      return { duplicate: true, result: existing.result };
    }

    const inFlight = pending.get(key);
    if (inFlight) {
      return { duplicate: true, result: await inFlight };
    }

    const promise = Promise.resolve()
      .then(task)
      .then((result) => {
        if (ttlMs > 0 && cacheResult(result)) {
          completed.set(key, { result, expiresAt: now() + ttlMs });
          purgeExpired();
        }
        return result;
      })
      .finally(() => {
        pending.delete(key);
      });
    pending.set(key, promise);
    return { duplicate: false, result: await promise };
  }

  return {
    process,
    size: () => completed.size,
    pendingSize: () => pending.size,
  };
}
