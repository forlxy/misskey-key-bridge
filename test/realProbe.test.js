import assert from 'node:assert/strict';
import test from 'node:test';
import { probeMisskey, runRealProbe } from '../src/realProbe.js';

class OpenWebSocket {
  constructor(url) {
    this.url = String(url);
    this.listeners = new Map();
    this.sent = [];
    OpenWebSocket.instances.push(this);
    queueMicrotask(() => this.listeners.get('open')?.({}));
  }

  static instances = [];

  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }

  send(message) {
    this.sent.push(message);
  }

  close() {}
}

test('runs real probe checks with injected transport', async () => {
  OpenWebSocket.instances = [];
  const calls = [];
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
      channels: [{ id: 'main', name: 'main', params: { roomId: 'room-1' } }],
    },
    match: {
      roomIds: ['room-1'],
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      endpoint: 'responses',
      model: 'gpt-5.5',
      testKey: 'sk-valid123',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
    },
    codexAuth: {
      path: process.cwd(),
    },
  }, {
    WebSocketImpl: OpenWebSocket,
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/api/i')) {
        assert.equal(init.signal instanceof AbortSignal, true);
        return new Response(JSON.stringify({ id: 'u1', username: 'alice' }), { status: 200 });
      }
      if (String(url).endsWith('/api/chat/rooms/show')) {
        return new Response(JSON.stringify({ id: 'room-1', name: 'room', isJoined: true }), { status: 200 });
      }
      if (String(url).endsWith('/api/chat/messages/room-timeline')) {
        return new Response(JSON.stringify([{
          id: 'm1',
          text: 'sk-valid123',
          toRoomId: 'room-1',
          fromUser: { id: 'u1', username: 'alice' },
        }]), { status: 200 });
      }
      if (String(url).endsWith('/v1/responses')) {
        return new Response(JSON.stringify({ id: 'resp-1' }), {
          status: 200,
          headers: { 'x-request-id': 'req-probe-1' },
        });
      }
      if (String(url).endsWith('/api/desktop/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (String(url).endsWith('/api/downstream-keys')) {
        return new Response(JSON.stringify({ success: true, items: [] }), { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });

  assert.equal(report.ok, true);
  assert.equal(typeof report.durationMs, 'number');
  assert.deepEqual(report.checks.map((check) => check.name), ['misskey', 'validation', 'metapi', 'codexAuth']);
  assert.equal(report.checks.find((check) => check.name === 'misskey').streamCheck.ok, true);
  assert.equal(report.checks.find((check) => check.name === 'misskey').streamCheck.host, 'misskey.example');
  assert.equal(report.checks.find((check) => check.name === 'misskey').streamCheck.subscribedChannels, 1);
  assert.deepEqual(report.checks.find((check) => check.name === 'misskey').roomChecks, [{
    roomIndex: 1,
    ok: true,
    status: 200,
    isJoined: true,
    namePresent: true,
  }]);
  assert.deepEqual(report.checks.find((check) => check.name === 'misskey').historyChecks, [{
    roomIndex: 1,
    fetched: 1,
    matched: 1,
  }]);
  assert.equal(report.checks.find((check) => check.name === 'validation').requestId, 'req-probe-1');
  assert.equal(report.checks.find((check) => check.name === 'validation').responseId, 'resp-1');
  assert.equal(typeof report.checks.find((check) => check.name === 'validation').clientRequestId, 'string');
  assert.equal(typeof report.checks.find((check) => check.name === 'validation').validationDurationMs, 'number');
  assert.equal(JSON.stringify(report.checks.find((check) => check.name === 'misskey').streamCheck).includes('misskey-token'), false);
  assert.equal(JSON.stringify(report).includes('room-1'), false);
  assert.deepEqual(OpenWebSocket.instances.map((socket) => socket.sent.map((message) => JSON.parse(message))), [[{
    type: 'connect',
    body: {
      channel: 'main',
      id: 'main',
      params: { roomId: 'room-1' },
    },
  }]]);
  assert.equal(report.checks.every((check) => typeof check.durationMs === 'number'), true);
  assert.equal(calls.some((call) => call.url === 'https://api.example/v1/responses'), true);
});

test('runRealProbe accepts injected Meta API probe for shared preflight cache', async () => {
  const calls = [];
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'token',
      channels: [],
      probeStreaming: false,
    },
    match: {
      roomIds: [],
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      endpoint: 'responses',
      model: 'gpt-5.5',
      testKey: 'sk-valid123',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
    },
    codexAuth: {
      path: process.cwd(),
    },
  }, {
    fetch: async (url) => {
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ username: 'tester' }), { status: 200 });
      }
      if (String(url).endsWith('/responses')) {
        return new Response(JSON.stringify({ id: 'resp_1' }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    },
    probeMetapi: async (config) => {
      calls.push(config.metapi.baseUrl);
      return { name: 'metapi', ok: true, cached: true };
    },
  });

  assert.equal(report.ok, true);
  assert.deepEqual(calls, ['http://127.0.0.1:4000']);
  assert.equal(report.checks.find((check) => check.name === 'metapi').cached, true);
});

test('Misskey probe starts stream check without waiting for room and history checks', async () => {
  let roomResolve;
  let historyResolve;
  let streamStarted = false;
  let streamInstance;
  class DeferredOpenWebSocket {
    constructor() {
      streamStarted = true;
      streamInstance = this;
      this.listeners = new Map();
    }

    addEventListener(type, handler) {
      this.listeners.set(type, handler);
    }

    send() {}

    close() {}
  }

  const probe = probeMisskey({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
      channels: [{ id: 'main', name: 'main' }],
    },
    match: {
      roomIds: ['room-1'],
    },
  }, async (url) => {
    if (String(url).endsWith('/api/i')) {
      return new Response(JSON.stringify({ id: 'u1', username: 'alice' }), { status: 200 });
    }
    if (String(url).endsWith('/api/chat/rooms/show')) {
      return await new Promise((resolve) => {
        roomResolve = () => resolve(new Response(JSON.stringify({ name: 'room', isJoined: true }), { status: 200 }));
      });
    }
    if (String(url).endsWith('/api/chat/messages/room-timeline')) {
      return await new Promise((resolve) => {
        historyResolve = () => resolve(new Response(JSON.stringify([]), { status: 200 }));
      });
    }
    throw new Error(`unexpected URL ${url}`);
  }, {
    WebSocketImpl: DeferredOpenWebSocket,
  });

  try {
    for (let i = 0; (!roomResolve || !historyResolve) && i < 20; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(Boolean(roomResolve), true);
    assert.equal(Boolean(historyResolve), true);
    assert.equal(streamStarted, true);
  } finally {
    roomResolve?.();
    historyResolve?.();
    streamInstance?.listeners.get('open')?.({});
  }

  const report = await probe;
  assert.equal(report.ok, true);
  assert.equal(report.streamCheck.ok, true);
});

test('reports Meta API health failures before protected route checks', async () => {
  const calls = [];
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
    },
    match: {
      roomIds: [],
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      endpoint: 'responses',
      model: 'gpt-5.5',
      testKey: 'sk-valid123',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
    },
  }, {
    WebSocketImpl: OpenWebSocket,
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'u1', username: 'alice' }), { status: 200 });
      }
      if (String(url).endsWith('/v1/responses')) {
        return new Response(JSON.stringify({ id: 'resp-1' }), { status: 200 });
      }
      if (String(url).endsWith('/api/desktop/health')) {
        return new Response(JSON.stringify({ message: 'not ready' }), { status: 503 });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });

  const metapi = report.checks.find((check) => check.name === 'metapi');
  assert.equal(report.ok, false);
  assert.equal(metapi.ok, false);
  assert.equal(metapi.healthStatus, 503);
  assert.equal(metapi.healthPath, '/api/desktop/health');
  assert.equal(calls.some((url) => url.endsWith('/api/downstream-keys')), false);
});

test('reports Meta API health request failure causes', async () => {
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
    },
    match: {
      roomIds: [],
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      endpoint: 'responses',
      model: 'gpt-5.5',
      testKey: 'sk-valid123',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
    },
  }, {
    WebSocketImpl: OpenWebSocket,
    fetch: async (url) => {
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'u1', username: 'alice' }), { status: 200 });
      }
      if (String(url).endsWith('/v1/responses')) {
        return new Response(JSON.stringify({ id: 'resp-1' }), { status: 200 });
      }
      if (String(url).endsWith('/api/desktop/health')) {
        throw new Error('fetch failed', {
          cause: { code: 'ECONNREFUSED', address: '127.0.0.1', port: 4000 },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });

  const metapi = report.checks.find((check) => check.name === 'metapi');
  assert.equal(report.ok, false);
  assert.equal(metapi.ok, false);
  assert.equal(metapi.message, 'fetch failed (ECONNREFUSED 127.0.0.1:4000)');
});

test('retries Meta API health before protected route checks', async () => {
  const calls = [];
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
    },
    match: {
      roomIds: [],
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      endpoint: 'responses',
      model: 'gpt-5.5',
      testKey: 'sk-valid123',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
      probeRetries: 1,
      probeRetryMs: 0,
    },
    codexAuth: {
      path: process.cwd(),
    },
  }, {
    WebSocketImpl: OpenWebSocket,
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'u1', username: 'alice' }), { status: 200 });
      }
      if (String(url).endsWith('/v1/responses')) {
        return new Response(JSON.stringify({ id: 'resp-1' }), { status: 200 });
      }
      if (String(url).endsWith('/api/desktop/health')) {
        const healthCalls = calls.filter((call) => call.endsWith('/api/desktop/health')).length;
        return new Response(JSON.stringify({ ok: healthCalls > 1 }), { status: healthCalls > 1 ? 200 : 503 });
      }
      if (String(url).endsWith('/api/downstream-keys')) {
        return new Response(JSON.stringify({ success: true, items: [] }), { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });

  const metapi = report.checks.find((check) => check.name === 'metapi');
  assert.equal(report.ok, true);
  assert.equal(metapi.attempts, 2);
  assert.equal(calls.filter((url) => url.endsWith('/api/desktop/health')).length, 2);
  assert.equal(calls.some((url) => url.endsWith('/api/downstream-keys')), true);
});

test('retries Meta API protected route probe after health succeeds', async () => {
  const calls = [];
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
    },
    match: {
      roomIds: [],
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      endpoint: 'responses',
      model: 'gpt-5.5',
      testKey: 'sk-valid123',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'admin-token',
      probeRetries: 1,
      probeRetryMs: 0,
    },
    codexAuth: {
      path: process.cwd(),
    },
  }, {
    WebSocketImpl: OpenWebSocket,
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/i')) {
        return new Response(JSON.stringify({ id: 'u1', username: 'alice' }), { status: 200 });
      }
      if (String(url).endsWith('/v1/responses')) {
        return new Response(JSON.stringify({ id: 'resp-1' }), { status: 200 });
      }
      if (String(url).endsWith('/api/desktop/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (String(url).endsWith('/api/downstream-keys')) {
        const downstreamCalls = calls.filter((call) => call.endsWith('/api/downstream-keys')).length;
        return new Response(JSON.stringify(downstreamCalls > 1
          ? { success: true, items: [] }
          : { success: false, message: 'warming' }), { status: downstreamCalls > 1 ? 200 : 503 });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });

  const metapi = report.checks.find((check) => check.name === 'metapi');
  assert.equal(report.ok, true);
  assert.equal(metapi.downstreamAttempts, 2);
  assert.equal(calls.filter((url) => url.endsWith('/api/downstream-keys')).length, 2);
});
