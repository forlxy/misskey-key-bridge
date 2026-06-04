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
