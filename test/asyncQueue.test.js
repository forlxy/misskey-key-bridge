import assert from 'node:assert/strict';
import test from 'node:test';
import { createAsyncQueue } from '../src/asyncQueue.js';

test('limits concurrent queue work', async () => {
  const queue = createAsyncQueue({ concurrency: 2, maxQueued: 10 });
  let active = 0;
  let maxActive = 0;
  const tasks = Array.from({ length: 5 }, (_, index) => queue.add(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return index;
  }));

  assert.deepEqual(await Promise.all(tasks), [0, 1, 2, 3, 4]);
  assert.equal(maxActive, 2);
});

test('rejects when queue is full', async () => {
  const drops = [];
  const queue = createAsyncQueue({
    concurrency: 1,
    maxQueued: 1,
    onDrop: (error) => drops.push(error.message),
  });
  const release = {};
  const first = queue.add(() => new Promise((resolve) => {
    release.resolve = resolve;
  }));
  const second = queue.add(async () => 'second');
  await assert.rejects(queue.add(async () => 'third'), /event queue is full/);
  release.resolve('first');
  assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
  assert.deepEqual(drops, ['event queue is full']);
  assert.equal(queue.stats().dropped, 1);
});

test('rejects work that waits in the queue too long', async () => {
  const drops = [];
  const queue = createAsyncQueue({
    concurrency: 1,
    maxQueued: 10,
    waitTimeoutMs: 5,
    unrefTimers: false,
    onDrop: (error) => drops.push(error.message),
  });
  const release = {};
  const first = queue.add(() => new Promise((resolve) => {
    release.resolve = resolve;
  }));
  const second = queue.add(async () => 'second');

  await assert.rejects(second, /event queue wait timed out after 5ms/);
  assert.equal(queue.stats().queued, 0);
  assert.equal(queue.stats().dropped, 1);
  assert.deepEqual(drops, ['event queue wait timed out after 5ms']);

  release.resolve('first');
  assert.equal(await first, 'first');
});

test('does not keep the process alive for queue wait timers when unref is available', () => {
  const timers = [];
  const queue = createAsyncQueue({
    concurrency: 1,
    maxQueued: 10,
    waitTimeoutMs: 1000,
    setTimeout: (handler, ms) => {
      const timer = {
        handler,
        ms,
        unrefCalled: false,
        unref() {
          this.unrefCalled = true;
        },
      };
      timers.push(timer);
      return timer;
    },
    clearTimeout: () => {},
  });
  queue.add(() => new Promise(() => {}));
  queue.add(async () => 'queued').catch(() => {});

  assert.equal(timers.length >= 1, true);
  assert.equal(timers.every((timer) => timer.unrefCalled), true);
});
