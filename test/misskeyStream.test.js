import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStreamingUrl, MisskeyStream } from '../src/misskeyStream.js';

class FakeWebSocket {
  static instances = [];

  constructor(url) {
    this.url = String(url);
    this.listeners = new Map();
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }

  send(message) {
    this.sent.push(JSON.parse(message));
  }

  emit(type, data = {}) {
    return this.listeners.get(type)?.(data);
  }

  close() {}
}

test('builds Misskey streaming websocket URL', () => {
  assert.equal(
    String(buildStreamingUrl('https://misskey.example', 'token')),
    'wss://misskey.example/streaming?i=token',
  );
});

test('rejects remote plaintext Misskey streaming URL', () => {
  assert.throws(
    () => buildStreamingUrl('http://misskey.example', 'token'),
    /misskey\.baseUrl must use HTTPS/,
  );
  assert.equal(
    String(buildStreamingUrl('http://127.0.0.1:3000', 'token')),
    'ws://127.0.0.1:3000/streaming?i=token',
  );
});

test('subscribes channels and routes messages', async () => {
  FakeWebSocket.instances = [];
  const received = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [{ id: 'chat', name: 'main', params: { x: 1 } }],
  }, async (event) => {
    received.push(event);
  }, {
    WebSocketImpl: FakeWebSocket,
    shouldReconnect: false,
  });

  const socket = stream.start();
  socket.emit('open');
  assert.deepEqual(socket.sent[0], {
    type: 'connect',
    body: { channel: 'main', id: 'chat', params: { x: 1 } },
  });

  await socket.emit('message', {
    data: JSON.stringify({
      type: 'channel',
      body: { type: 'messagingMessage', body: { text: 'hello' } },
    }),
  });
  assert.deepEqual(received, [{ type: 'messagingMessage', body: { text: 'hello' } }]);
});

test('captures message handler errors without rejecting handleMessage', async () => {
  const errors = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
  }, async () => {
    throw new Error('import failed');
  }, {
    WebSocketImpl: FakeWebSocket,
    shouldReconnect: false,
    onError: (error) => errors.push(error.message),
  });

  await stream.handleMessage({
    data: JSON.stringify({
      type: 'channel',
      body: { type: 'messagingMessage', body: { text: 'hello' } },
    }),
  });

  assert.deepEqual(errors, ['import failed']);
});
