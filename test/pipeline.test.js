import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMisskeyEvent } from '../src/pipeline.js';

const config = {
  misskey: { eventTypes: ['messagingMessage'] },
  match: { usernames: ['alice'], prefix: '/key', roomIds: ['room-1'] },
  output: { path: 'unused', mode: 'overwrite' },
  key: { extractRegex: '(sk-[A-Za-z0-9_\\-]{6,})' },
  validation: { baseUrl: 'https://api.example.test' },
  metapi: { baseUrl: 'http://127.0.0.1:4000', token: 'token' },
  codexAuth: { path: 'unused', enabled: true },
};

test('runs save, validate, and import for matched message', async () => {
  const events = [];
  const result = await handleMisskeyEvent({
    type: 'messagingMessage',
    body: {
      text: '/key sk-valid123',
      roomId: 'room-1',
      user: { id: 'u1', username: 'alice' },
    },
  }, config, {
    saveMatchedContent: async (content) => events.push(['save', content]),
    validateKey: async (key) => {
      events.push(['validate', key]);
      return { ok: true, status: 200 };
    },
    importKey: async (key) => {
      events.push(['import', key]);
      return { success: true, action: 'created' };
    },
    updateCodexAuthKey: async (key) => {
      events.push(['codexAuth', key]);
      return { path: 'unused' };
    },
  });

  assert.equal(result.status, 'imported');
  assert.deepEqual(events, [
    ['save', '/key sk-valid123'],
    ['validate', 'sk-valid123'],
    ['import', 'sk-valid123'],
    ['codexAuth', 'sk-valid123'],
  ]);
});

test('skips validation when Meta API preflight is unavailable', async () => {
  const events = [];
  const result = await handleMisskeyEvent({
    type: 'messagingMessage',
    body: {
      text: '/key sk-valid123',
      roomId: 'room-1',
      user: { id: 'u1', username: 'alice' },
    },
  }, config, {
    saveMatchedContent: async (content) => events.push(['save', content]),
    metapiPreflight: async () => {
      events.push(['metapiPreflight']);
      return { ok: false, message: 'fetch failed (ECONNREFUSED 127.0.0.1:4000)' };
    },
    validateKey: async (key) => {
      events.push(['validate', key]);
      return { ok: true, status: 200 };
    },
    importKey: async (key) => {
      events.push(['import', key]);
      return { success: true };
    },
  });

  assert.equal(result.status, 'metapi_unavailable');
  assert.equal(result.keyMasked, 'sk-v****d123');
  assert.match(result.metapi.message, /ECONNREFUSED/);
  assert.deepEqual(events, [
    ['save', '/key sk-valid123'],
    ['metapiPreflight'],
  ]);
});

test('can skip runtime Meta API preflight for compatibility', async () => {
  const events = [];
  const result = await handleMisskeyEvent({
    type: 'messagingMessage',
    body: {
      text: '/key sk-valid123',
      roomId: 'room-1',
      user: { id: 'u1', username: 'alice' },
    },
  }, {
    ...config,
    metapi: {
      ...config.metapi,
      preflightBeforeImport: false,
    },
  }, {
    saveMatchedContent: async (content) => events.push(['save', content]),
    metapiPreflight: async () => {
      events.push(['metapiPreflight']);
      return { ok: false };
    },
    validateKey: async (key) => {
      events.push(['validate', key]);
      return { ok: true, status: 200 };
    },
    importKey: async (key) => {
      events.push(['import', key]);
      return { success: true };
    },
    updateCodexAuthKey: async (key) => {
      events.push(['codexAuth', key]);
      return { path: 'unused' };
    },
  });

  assert.equal(result.status, 'imported');
  assert.deepEqual(events, [
    ['save', '/key sk-valid123'],
    ['validate', 'sk-valid123'],
    ['import', 'sk-valid123'],
    ['codexAuth', 'sk-valid123'],
  ]);
});

test('can resolve an extracted public verification probe to a local key', async () => {
  const events = [];
  const result = await handleMisskeyEvent({
    type: 'messagingMessage',
    body: {
      text: '/key sk-brv-safe',
      roomId: 'room-1',
      user: { id: 'u1', username: 'alice' },
    },
  }, config, {
    saveMatchedContent: async (content) => events.push(['save', content]),
    resolveExtractedKey: async (key) => {
      events.push(['resolve', key]);
      return key === 'sk-brv-safe' ? 'sk-valid123' : key;
    },
    validateKey: async (key) => {
      events.push(['validate', key]);
      return { ok: true, status: 200 };
    },
    importKey: async (key) => {
      events.push(['import', key]);
      return { success: true, action: 'created' };
    },
    updateCodexAuthKey: async (key) => {
      events.push(['codexAuth', key]);
      return { path: 'unused' };
    },
  });

  assert.equal(result.status, 'imported');
  assert.deepEqual(events, [
    ['save', '/key sk-brv-safe'],
    ['resolve', 'sk-brv-safe'],
    ['validate', 'sk-valid123'],
    ['import', 'sk-valid123'],
    ['codexAuth', 'sk-valid123'],
  ]);
});

test('ignores matching sender from another room', async () => {
  const result = await handleMisskeyEvent({
    type: 'messagingMessage',
    body: {
      text: '/key sk-valid123',
      roomId: 'other-room',
      user: { id: 'u1', username: 'alice' },
    },
  }, config);
  assert.equal(result.status, 'unmatched');
});

test('deduplicates repeated key external updates after saving content', async () => {
  const events = [];
  const keyRegistry = {
    calls: 0,
    async process(key, task) {
      this.calls += 1;
      if (this.calls > 1) {
        return { duplicate: true, result: { status: 'imported', keyMasked: 'sk-v****d123' } };
      }
      return { duplicate: false, result: await task() };
    },
  };

  for (let i = 0; i < 2; i += 1) {
    await handleMisskeyEvent({
      type: 'messagingMessage',
      body: {
        text: '/key sk-valid123',
        roomId: 'room-1',
        user: { id: 'u1', username: 'alice' },
      },
    }, config, {
      keyRegistry,
      saveMatchedContent: async (content) => events.push(['save', content]),
      validateKey: async (key) => {
        events.push(['validate', key]);
        return { ok: true, status: 200 };
      },
      importKey: async (key) => {
        events.push(['import', key]);
        return { success: true };
      },
      updateCodexAuthKey: async (key) => {
        events.push(['codexAuth', key]);
        return { path: 'unused' };
      },
    });
  }

  assert.deepEqual(events, [
    ['save', '/key sk-valid123'],
    ['validate', 'sk-valid123'],
    ['import', 'sk-valid123'],
    ['codexAuth', 'sk-valid123'],
    ['save', '/key sk-valid123'],
  ]);
});

test('ignores unrelated event type', async () => {
  const result = await handleMisskeyEvent({ type: 'other', body: {} }, config);
  assert.equal(result.status, 'ignored_event_type');
});
