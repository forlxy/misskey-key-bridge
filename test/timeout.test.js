import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimeoutSignal } from '../src/timeout.js';

test('does not keep the process alive for request timeout timers when unref is available', () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (handler, ms) => {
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
  };
  globalThis.clearTimeout = () => {};

  try {
    const timeout = createTimeoutSignal(1000, 'probe');
    assert.equal(timeout.signal instanceof AbortSignal, true);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].unrefCalled, true);
    timeout.clear();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});
