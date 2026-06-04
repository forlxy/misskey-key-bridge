export function createAsyncQueue(options = {}) {
  const concurrency = Math.max(1, Math.trunc(Number(options.concurrency ?? 2)));
  const maxQueued = Math.max(0, Math.trunc(Number(options.maxQueued ?? 100)));
  const onDrop = options.onDrop || (() => {});
  const pending = [];
  let active = 0;
  let dropped = 0;

  function drain() {
    while (active < concurrency && pending.length > 0) {
      const entry = pending.shift();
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
      pending.push({ task, resolve, reject });
      drain();
    });
  }

  return {
    add,
    stats: () => ({ active, queued: pending.length, dropped, concurrency, maxQueued }),
  };
}
