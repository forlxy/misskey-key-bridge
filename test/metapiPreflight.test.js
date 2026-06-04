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
      preflightFailureCacheMs: 100,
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
  assert.deepEqual(preflight.stats(), {
    checks: 2,
    cacheHits: 1,
    inFlightHits: 0,
    cached: true,
    inFlight: false,
    cacheTtlMs: 100,
    failureCacheTtlMs: 100,
  });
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

test('uses a shorter cache ttl for failed Meta API preflights by default', async () => {
  let clock = 1000;
  let calls = 0;
  const reports = [
    { ok: false, message: 'down' },
    { ok: true },
  ];
  const preflight = createMetapiPreflight({
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'token',
      preflightCacheMs: 30000,
    },
  }, {
    now: () => clock,
    probeMetapi: async () => reports[calls++] || { ok: true },
  });

  const first = await preflight();
  clock += 4999;
  const cachedFailure = await preflight();
  clock += 2;
  const recovered = await preflight();

  assert.equal(first.ok, false);
  assert.equal(first.cacheTtlMs, 5000);
  assert.equal(cachedFailure.cached, true);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.cacheTtlMs, 30000);
  assert.equal(calls, 2);
});

test('coalesces concurrent Meta API preflight checks', async () => {
  let calls = 0;
  let releaseProbe;
  const probeStarted = new Promise((resolve) => {
    releaseProbe = resolve;
  });
  const preflight = createMetapiPreflight({
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'token',
      preflightCacheMs: 1000,
    },
  }, {
    probeMetapi: async () => {
      calls += 1;
      await probeStarted;
      return { ok: false, message: 'down' };
    },
  });

  const first = preflight();
  const second = preflight();
  releaseProbe();
  const results = await Promise.all([first, second]);

  assert.equal(calls, 1);
  assert.equal(results[0].coalesced, false);
  assert.equal(results[1].coalesced, true);
  assert.equal(results[1].message, 'down');
  assert.equal(preflight.stats().inFlightHits, 1);
});
