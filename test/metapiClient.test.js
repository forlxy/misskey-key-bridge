import assert from 'node:assert/strict';
import test from 'node:test';
import { importDownstreamKey } from '../src/metapiClient.js';

test('imports downstream key into Meta API', async () => {
  const calls = [];
  const result = await importDownstreamKey('sk-valid123', {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
    name: 'Imported',
    groupName: 'misskey',
    tags: ['auto'],
  }, async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ success: true, action: 'created', item: { id: 1 } }), { status: 200 });
  });

  assert.equal(result.action, 'created');
  assert.equal(calls[0].url, 'http://127.0.0.1:4000/api/downstream-keys/import');
  assert.equal(calls[0].init.headers.authorization, 'Bearer admin-token');
  assert.equal(calls[0].body.key, 'sk-valid123');
  assert.equal(Object.hasOwn(calls[0].body, 'enabled'), false);
  assert.equal(Object.hasOwn(calls[0].body, 'supportedModels'), false);
});

test('accepts idempotent Meta API update response', async () => {
  const result = await importDownstreamKey('sk-valid123', {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
  }, async () => new Response(JSON.stringify({
    success: true,
    action: 'updated',
    item: { id: 1 },
  }), { status: 200 }));

  assert.equal(result.action, 'updated');
});

test('does not send default metadata that would overwrite existing Meta API fields', async () => {
  const calls = [];
  await importDownstreamKey('sk-valid123', {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
  }, async (url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ success: true, action: 'updated', item: { id: 1 } }), { status: 200 });
  });

  assert.deepEqual(calls[0], { key: 'sk-valid123' });
});

test('passes timeout abort signal to Meta API import request', async () => {
  const calls = [];
  await importDownstreamKey('sk-valid123', {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
    timeoutMs: 1000,
  }, async (url, init) => {
    calls.push({ url: String(url), signal: init.signal });
    return new Response(JSON.stringify({ success: true, action: 'updated', item: { id: 1 } }), { status: 200 });
  });

  assert.equal(calls[0].signal instanceof AbortSignal, true);
});

test('retries transient Meta API import request failures', async () => {
  const calls = [];
  const result = await importDownstreamKey('sk-valid123', {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
    importRetries: 1,
    importRetryMs: 0,
  }, async (url) => {
    calls.push(String(url));
    if (calls.length === 1) {
      throw new Error('fetch failed', {
        cause: { code: 'ECONNREFUSED', address: '127.0.0.1', port: 4000 },
      });
    }
    return new Response(JSON.stringify({ success: true, action: 'updated', item: { id: 1 } }), { status: 200 });
  });

  assert.equal(result.action, 'updated');
  assert.equal(calls.length, 2);
});

test('reports Meta API import request failure causes', async () => {
  await assert.rejects(
    importDownstreamKey('sk-valid123', {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
    }, async () => {
      throw new Error('fetch failed', {
        cause: { code: 'ECONNREFUSED', address: '127.0.0.1', port: 4000 },
      });
    }),
    /Meta API import request failed: fetch failed \(ECONNREFUSED 127\.0\.0\.1:4000\)/,
  );
});

test('does not retry or wrap deterministic Meta API import payload errors', async () => {
  const calls = [];
  await assert.rejects(
    importDownstreamKey('sk-valid123', {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
      importRetries: 2,
      importRetryMs: 0,
    }, async () => {
      calls.push('import');
      return new Response(JSON.stringify({ success: false, message: 'key invalid' }), { status: 400 });
    }),
    /key invalid/,
  );
  assert.equal(calls.length, 1);
});
