import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { waitForMetapi } from '../scripts/real-verify-with-metapi.mjs';

test('Meta API health polling tightens after listen hint', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const sleepCalls = [];
  let calls = 0;

  const health = await waitForMetapi(
    'http://127.0.0.1:49999',
    child,
    10000,
    Promise.resolve({ readySource: 'stdout-listen', elapsedMs: 1 }),
    {
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ ok: calls >= 3 }), { status: calls >= 3 ? 200 : 503 });
      },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    },
  );

  assert.equal(health.readySource, 'health-after-listen');
  assert.equal(health.attempts, 3);
  assert.equal(health.listenHintElapsedMs, 1);
  assert.equal(health.healthPollDelayMs, 100);
  assert.equal(typeof health.healthGapAfterListenMs, 'number');
  assert.deepEqual(sleepCalls, [100]);
});
