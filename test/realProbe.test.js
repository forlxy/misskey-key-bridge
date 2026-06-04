import assert from 'node:assert/strict';
import test from 'node:test';
import { runRealProbe } from '../src/realProbe.js';

test('runs real probe checks with injected transport', async () => {
  const calls = [];
  const report = await runRealProbe({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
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
        return new Response(JSON.stringify({ id: 'resp-1' }), { status: 200 });
      }
      if (String(url).endsWith('/api/downstream-keys')) {
        return new Response(JSON.stringify({ success: true, items: [] }), { status: 200 });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.checks.map((check) => check.name), ['misskey', 'validation', 'metapi', 'codexAuth']);
  assert.equal(calls.some((call) => call.url === 'https://api.example/v1/responses'), true);
});
