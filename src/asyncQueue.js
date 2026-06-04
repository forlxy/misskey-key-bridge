export function createAsyncQueue(options = {}) {
  const concurrency = Math.max(1, Math.trunc(Number(options.concurrency ?? 2)));
  const maxQueued = Math.max(0, Math.trunc(Number(options.maxQueued ?? 100)));
  const waitTimeoutMs = Math.max(0, Math.trunc(Number(options.waitTimeoutMs ?? 0)));
  const onDrop = options.onDrop || (() => {});
  const setTimer = options.setTimeout || globalThis.setTimeout;
  const clearTimer = options.clearTimeout || globalThis.clearTimeout;
  const unrefTimers = options.unrefTimers !== false;
  const pending = [];
  let active = 0;
  let dropped = 0;

  function unrefTimer(timer) {
    if (unrefTimers && typeof timer?.unref === 'function') timer.unref();
    return timer;
  }

  function removePending(entry) {
    const index = pending.indexOf(entry);
    if (index >= 0) pending.splice(index, 1);
  }

  function drain() {
    while (active < concurrency && pending.length > 0) {
      const entry = pending.shift();
      if (entry.timer) clearTimer(entry.timer);
      active += 1;
      Promise.resolve()
        .then(entry.task)
        .then(entry.resolve, entry.reject)
        .finally(() => {
          active -= 1;
          drain();
        });
    }
  }

  function add(task) {
    if (typeof task !== 'function') throw new Error('queue task must be a function');
    if (pending.length >= maxQueued && active >= concurrency) {
      dropped += 1;
      const error = new Error('event queue is full');
      onDrop(error);
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const entry = { task, resolve, reject, timer: null };
      if (waitTimeoutMs > 0) {
        entry.timer = unrefTimer(setTimer(() => {
          removePending(entry);
          dropped += 1;
          const error = new Error(`event queue wait timed out after ${waitTimeoutMs}ms`);
          onDrop(error);
          reject(error);
        }, waitTimeoutMs));
      }
      pending.push(entry);
      drain();
    });
  }

  return {
    add,
    stats: () => ({ active, queued: pending.length, dropped, concurrency, maxQueued, waitTimeoutMs }),
  };
}
