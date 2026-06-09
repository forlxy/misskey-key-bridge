import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchRoomTimeline, scanConfiguredRooms, timelineMessageToEvent } from '../src/misskeyChatHistory.js';

test('fetches Misskey chat room timeline with bounded limit', async () => {
  const calls = [];
  const messages = await fetchRoomTimeline({
    baseUrl: 'https://misskey.example',
    token: 'token',
  }, 'room-1', { limit: 500 }, async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body), signal: init.signal });
    return new Response(JSON.stringify([{ id: 'm1', text: 'hello' }]), { status: 200 });
  });

  assert.deepEqual(messages, [{ id: 'm1', text: 'hello' }]);
  assert.equal(calls[0].url, 'https://misskey.example/api/chat/messages/room-timeline');
  assert.equal(calls[0].body.roomId, 'room-1');
  assert.equal(calls[0].body.limit, 100);
  assert.equal(calls[0].signal instanceof AbortSignal, true);
});

test('does not include non-JSON response body in history errors', async () => {
  await assert.rejects(
    fetchRoomTimeline({
      baseUrl: 'https://misskey.example',
      token: 'token',
    }, 'room-1', {}, async () => new Response('secret token sk-sensitive123', {
      status: 502,
      headers: { 'content-type': 'text/plain' },
    })),
    (error) => {
      assert.match(error.message, /Misskey history response is not JSON: HTTP 502/);
      assert.doesNotMatch(error.message, /sk-sensitive123/);
      assert.doesNotMatch(error.message, /secret token/);
      return true;
    },
  );
});

test('converts timeline message into pipeline event', () => {
  assert.deepEqual(timelineMessageToEvent({ id: 'm1', text: 'hello' }, 'chatMessage'), {
    type: 'chatMessage',
    body: { id: 'm1', text: 'hello' },
  });
});

test('scans configured rooms in chronological order', async () => {
  const seen = [];
  const results = await scanConfiguredRooms({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'token',
    },
    match: {
      roomIds: ['room-1'],
    },
  }, async (event, meta) => {
    seen.push([event.body.id, meta.roomId]);
    return { status: event.body.id };
  }, {
    fetch: async () => new Response(JSON.stringify([
      { id: 'newest', text: '2' },
      { id: 'oldest', text: '1' },
    ]), { status: 200 }),
  });

  assert.deepEqual(seen, [['oldest', 'room-1'], ['newest', 'room-1']]);
  assert.deepEqual(results, [{ status: 'oldest' }, { status: 'newest' }]);
});

test('scans multiple rooms concurrently while preserving per-room order', async () => {
  const requestedRooms = [];
  let releaseFetches;
  const bothRoomsRequested = new Promise((resolve) => {
    releaseFetches = resolve;
  });
  const seen = [];

  const resultsPromise = scanConfiguredRooms({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'token',
      historyConcurrency: 2,
    },
    match: {
      roomIds: ['room-1', 'room-2'],
    },
  }, async (event, meta) => {
    seen.push([meta.roomId, event.body.id]);
    return { status: `${meta.roomId}:${event.body.id}` };
  }, {
    fetch: async (url, init) => {
      const roomId = JSON.parse(init.body).roomId;
      requestedRooms.push(roomId);
      if (requestedRooms.length === 2) releaseFetches();
      await bothRoomsRequested;
      return new Response(JSON.stringify([
        { id: `${roomId}-newest`, text: '2' },
        { id: `${roomId}-oldest`, text: '1' },
      ]), { status: 200 });
    },
  });

  await bothRoomsRequested;
  assert.deepEqual(requestedRooms.sort(), ['room-1', 'room-2']);

  const results = await resultsPromise;
  assert.deepEqual(
    seen.filter(([roomId]) => roomId === 'room-1').map(([, messageId]) => messageId),
    ['room-1-oldest', 'room-1-newest'],
  );
  assert.deepEqual(
    seen.filter(([roomId]) => roomId === 'room-2').map(([, messageId]) => messageId),
    ['room-2-oldest', 'room-2-newest'],
  );
  assert.deepEqual(results, [
    { status: 'room-1:room-1-oldest' },
    { status: 'room-1:room-1-newest' },
    { status: 'room-2:room-2-oldest' },
    { status: 'room-2:room-2-newest' },
  ]);
});

test('continues scanning other rooms when one room fails', async () => {
  const errors = [];
  const results = await scanConfiguredRooms({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'token',
      historyConcurrency: 2,
    },
    match: {
      roomIds: ['room-ok', 'room-fail'],
    },
  }, async (event, meta) => ({ status: `${meta.roomId}:${event.body.id}` }), {
    onError: (error, meta) => errors.push([meta.roomIndex, error.message]),
    fetch: async (url, init) => {
      const roomId = JSON.parse(init.body).roomId;
      if (roomId === 'room-fail') {
        return new Response(JSON.stringify({ error: { message: 'room timed out' } }), { status: 504 });
      }
      return new Response(JSON.stringify([{ id: 'm1', text: 'ok' }]), { status: 200 });
    },
  });

  assert.deepEqual(results, [
    { status: 'room-ok:m1' },
    { status: 'scan_error', roomIndex: 2, message: 'room timed out' },
  ]);
  assert.deepEqual(errors, [[2, 'room timed out']]);
});

test('can fail fast on room scan errors', async () => {
  await assert.rejects(
    scanConfiguredRooms({
      misskey: {
        baseUrl: 'https://misskey.example',
        token: 'token',
        historyFailFast: true,
      },
      match: {
        roomIds: ['room-fail'],
      },
    }, async () => ({ status: 'unused' }), {
      fetch: async () => new Response(JSON.stringify({ message: 'fatal' }), { status: 500 }),
    }),
    /fatal/,
  );
});
