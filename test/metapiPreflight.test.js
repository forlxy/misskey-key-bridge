import assert from 'node:assert/strict';
import test from 'node:test';
import { createMetapiPreflight } from '../src/metapiPreflight.js';

test('caches Meta API preflight results for the configured ttl', async () => {
  let clock = 1000;
  let calls = 0;
  const preflight = createMetapiPreflight({
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'token',
      preflightCacheMs: 100,
    },
  }, {
    now: () => clock,
    probeMetapi: async () => {
      calls += 1;
      return { ok: false, message: `down-${calls}` };
    },
  });

  const first = await preflight();
  clock += 50;
  const second = await preflight();
  clock += 51;
  const third = await preflight();

  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.message, 'down-1');
  assert.equal(third.cached, false);
  assert.equal(third.message, 'down-2');
  assert.equal(calls, 2);
});

test('can disable Meta API preflight caching with zero ttl', async () => {
  let calls = 0;
  const preflight = createMetapiPreflight({
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'token',
      preflightCacheMs: 0,
    },
  }, {
    probeMetapi: async () => {
      calls += 1;
      return { ok: true };
    },
  });

  await preflight();
  await preflight();

  assert.equal(calls, 2);
});
