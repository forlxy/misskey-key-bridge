import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeyRegistry } from '../src/keyRegistry.js';

test('deduplicates completed key processing within ttl', async () => {
  const registry = createKeyRegistry({ ttlMs: 60_000 });
  let calls = 0;
  const first = await registry.process('sk-valid123', async () => {
    calls += 1;
    return { status: 'imported' };
  });
  const second = await registry.process('sk-valid123', async () => {
    calls += 1;
    return { status: 'imported' };
  });

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(calls, 1);
});

test('coalesces concurrent key processing', async () => {
  const registry = createKeyRegistry({ ttlMs: 60_000 });
  let calls = 0;
  const task = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { status: 'imported' };
  };

  const [first, second] = await Promise.all([
    registry.process('sk-valid123', task),
    registry.process('sk-valid123', task),
  ]);

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(calls, 1);
});

test('does not cache failed processing results by default', async () => {
  const registry = createKeyRegistry({ ttlMs: 60_000 });
  let calls = 0;

  const first = await registry.process('sk-valid123', async () => {
    calls += 1;
    return { status: 'invalid_key' };
  });
  const second = await registry.process('sk-valid123', async () => {
    calls += 1;
    return { status: 'imported' };
  });

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, false);
  assert.equal(second.result.status, 'imported');
  assert.equal(calls, 2);
});

test('can customize which processing results are cached', async () => {
  const registry = createKeyRegistry({
    ttlMs: 60_000,
    cacheResult: (result) => result?.status === 'invalid_key',
  });
  let calls = 0;

  await registry.process('sk-invalid123', async () => {
    calls += 1;
    return { status: 'invalid_key' };
  });
  const duplicate = await registry.process('sk-invalid123', async () => {
    calls += 1;
    return { status: 'imported' };
  });

  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.result.status, 'invalid_key');
  assert.equal(calls, 1);
});
