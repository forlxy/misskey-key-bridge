import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStreamingUrl, MisskeyStream } from '../src/misskeyStream.js';

class FakeWebSocket {
  static instances = [];

  constructor(url) {
    this.url = String(url);
    this.listeners = new Map();
    this.sent = [];
    this.closed = false;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }

  send(message) {
    if (this.throwOnSend) throw new Error(this.throwOnSend);
    this.sent.push(JSON.parse(message));
  }

  emit(type, data = {}) {
    return this.listeners.get(type)?.(data);
  }

  close() {
    this.closed = true;
  }
}

class ThrowingWebSocket {
  constructor() {
    throw new Error('constructor failed');
  }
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
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [{ id: 'chat', name: 'main', params: { x: 1 } }],
  }, async (event) => {
    received.push(event);
  }, {
    WebSocketImpl: FakeWebSocket,
    shouldReconnect: false,
    onStatus: (event) => statuses.push(event),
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
  assert.deepEqual(statuses, [
    { status: 'connecting', host: 'misskey.example', channels: 1 },
    { status: 'connected', host: 'misskey.example', channels: 1 },
  ]);
  assert.equal(JSON.stringify(statuses).includes('token'), false);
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

test('backs off reconnect attempts with a bounded delay', () => {
  FakeWebSocket.instances = [];
  const delays = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectMaxMs: 500,
    reconnectJitterRatio: 0,
    connectTimeoutMs: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    onStatus: (event) => statuses.push(event),
  });

  const socket = stream.start();
  socket.emit('close');
  socket.emit('close');
  socket.emit('close');

  assert.deepEqual(delays, [100, 200, 400]);
  assert.deepEqual(statuses.filter((event) => event.status === 'reconnecting'), [
    { status: 'reconnecting', delayMs: 100, attempt: 1 },
    { status: 'reconnecting', delayMs: 200, attempt: 2 },
    { status: 'reconnecting', delayMs: 400, attempt: 3 },
  ]);
});

test('can restart the same stream instance after stop', () => {
  FakeWebSocket.instances = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    connectTimeoutMs: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    shouldReconnect: true,
    onStatus: (event) => statuses.push(event),
  });

  const firstSocket = stream.start();
  stream.stop();
  const secondSocket = stream.start();
  secondSocket.emit('close');

  assert.equal(FakeWebSocket.instances.length, 2);
  assert.notEqual(firstSocket, secondSocket);
  assert.deepEqual(statuses.filter((event) => event.status === 'reconnecting'), [
    { status: 'reconnecting', delayMs: 3000, attempt: 1 },
  ]);
});

test('stop detaches the active socket before closing it', () => {
  FakeWebSocket.instances = [];
  const delays = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectJitterRatio: 0,
    connectTimeoutMs: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    onStatus: (event) => statuses.push(event),
  });

  const socket = stream.start();
  stream.stop();
  socket.emit('close');

  assert.equal(socket.closed, true);
  assert.deepEqual(delays, []);
  assert.equal(statuses.some((event) => event.status === 'closed'), false);
  assert.equal(statuses.some((event) => event.status === 'reconnecting'), false);
});

test('ignores stale socket close events after a newer socket starts', () => {
  FakeWebSocket.instances = [];
  const delays = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectJitterRatio: 0,
    connectTimeoutMs: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    onStatus: (event) => statuses.push(event),
  });

  const firstSocket = stream.start();
  stream.start();
  firstSocket.emit('close');

  assert.equal(firstSocket.closed, true);
  assert.deepEqual(delays, []);
  assert.equal(statuses.some((event) => event.status === 'reconnecting'), false);
});

test('connection timeout closes stuck socket and schedules reconnect', () => {
  FakeWebSocket.instances = [];
  const timers = [];
  const delays = [];
  const errors = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    connectTimeoutMs: 50,
    reconnectMs: 100,
    reconnectJitterRatio: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      timers.push({ handler, delay });
      delays.push(delay);
      return timers.length;
    },
    clearTimeout: () => {},
    onError: (error) => errors.push(error?.message || String(error)),
    onStatus: (event) => statuses.push(event),
  });

  const socket = stream.start();
  timers[0].handler();

  assert.equal(socket.closed, true);
  assert.deepEqual(errors, ['Misskey stream connect timed out after 50ms']);
  assert.deepEqual(delays, [50, 100]);
  assert.deepEqual(statuses.filter((event) => event.status === 'reconnecting'), [
    { status: 'reconnecting', delayMs: 100, attempt: 1 },
  ]);
  assert.deepEqual(statuses.filter((event) => event.status === 'closed'), [
    { status: 'closed', host: 'misskey.example' },
  ]);
});

test('websocket constructor failure schedules reconnect without throwing', () => {
  const delays = [];
  const errors = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectMaxMs: 500,
    reconnectJitterRatio: 0,
  }, async () => {}, {
    WebSocketImpl: ThrowingWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    onError: (error) => errors.push(error?.message || String(error)),
    onStatus: (event) => statuses.push(event),
  });

  assert.equal(stream.start(), null);
  assert.deepEqual(errors, ['constructor failed']);
  assert.deepEqual(delays, [100]);
  assert.deepEqual(statuses.filter((event) => event.status === 'closed'), [
    { status: 'closed', host: 'misskey.example' },
  ]);
  assert.deepEqual(statuses.filter((event) => event.status === 'reconnecting'), [
    { status: 'reconnecting', delayMs: 100, attempt: 1 },
  ]);
});

test('reconnect timer catches synchronous start failures and keeps retrying', () => {
  let attempts = 0;
  const timers = [];
  const errors = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectMaxMs: 500,
    reconnectJitterRatio: 0,
  }, async () => {}, {
    WebSocketImpl: ThrowingWebSocket,
    setTimeout: (handler, delay) => {
      timers.push({ handler, delay });
      return { handler };
    },
    clearTimeout: () => {},
    onError: (error) => errors.push(error?.message || String(error)),
  });
  stream.start = () => {
    attempts += 1;
    throw new Error(`start failed ${attempts}`);
  };

  stream.scheduleReconnect();
  timers[0].handler();

  assert.equal(attempts, 1);
  assert.deepEqual(errors, ['start failed 1']);
  assert.deepEqual(timers.map((timer) => timer.delay), [100, 200]);
});

test('starts optional websocket heartbeat after subscribe', () => {
  FakeWebSocket.instances = [];
  const intervalHandlers = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    pingIntervalMs: 1000,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    shouldReconnect: false,
    setInterval: (handler, interval) => {
      intervalHandlers.push({ handler, interval });
      return intervalHandlers.length;
    },
    clearInterval: () => {},
  });

  const socket = stream.start();
  socket.emit('open');
  intervalHandlers[0].handler();

  assert.equal(intervalHandlers[0].interval, 1000);
  assert.deepEqual(socket.sent[0], { type: 'ping' });
});

test('websocket error closes current socket and reconnects without waiting for close event', () => {
  FakeWebSocket.instances = [];
  const delays = [];
  const errors = [];
  const statuses = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectJitterRatio: 0,
    connectTimeoutMs: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    onError: (error) => errors.push(error?.message || String(error)),
    onStatus: (event) => statuses.push(event),
  });

  const socket = stream.start();
  socket.emit('error', { error: new Error('socket failed') });

  assert.equal(socket.closed, true);
  assert.deepEqual(errors, ['socket failed']);
  assert.deepEqual(delays, [100]);
  assert.deepEqual(statuses.filter((event) => event.status === 'closed'), [
    { status: 'closed', host: 'misskey.example' },
  ]);
  assert.deepEqual(statuses.filter((event) => event.status === 'reconnecting'), [
    { status: 'reconnecting', delayMs: 100, attempt: 1 },
  ]);
});

test('subscribe send failure closes socket and reconnects', () => {
  FakeWebSocket.instances = [];
  const delays = [];
  const errors = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [{ id: 'chat', name: 'main' }],
    reconnectMs: 100,
    reconnectJitterRatio: 0,
    connectTimeoutMs: 0,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    onError: (error) => errors.push(error?.message || String(error)),
  });

  const socket = stream.start();
  socket.throwOnSend = 'send failed';
  socket.emit('open');

  assert.equal(socket.closed, true);
  assert.deepEqual(errors, ['send failed']);
  assert.deepEqual(delays, [100]);
});

test('heartbeat send failure closes socket and reconnects', () => {
  FakeWebSocket.instances = [];
  const intervalHandlers = [];
  const delays = [];
  const errors = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
    reconnectMs: 100,
    reconnectJitterRatio: 0,
    connectTimeoutMs: 0,
    pingIntervalMs: 1000,
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    setTimeout: (handler, delay) => {
      delays.push(delay);
      return { handler };
    },
    clearTimeout: () => {},
    setInterval: (handler) => {
      intervalHandlers.push(handler);
      return intervalHandlers.length;
    },
    clearInterval: () => {},
    onError: (error) => errors.push(error?.message || String(error)),
  });

  const socket = stream.start();
  socket.emit('open');
  socket.throwOnSend = 'ping failed';
  intervalHandlers[0]();

  assert.equal(socket.closed, true);
  assert.deepEqual(errors, ['ping failed']);
  assert.deepEqual(delays, [100]);
});

test('passes websocket errors to the configured error handler', () => {
  FakeWebSocket.instances = [];
  const errors = [];
  const stream = new MisskeyStream({
    baseUrl: 'https://misskey.example',
    token: 'token',
    channels: [],
  }, async () => {}, {
    WebSocketImpl: FakeWebSocket,
    shouldReconnect: false,
    onError: (error) => errors.push(error?.message || String(error)),
  });

  const socket = stream.start();
  socket.emit('error', { error: new Error('socket failed') });

  assert.deepEqual(errors, ['socket failed']);
  assert.equal(socket.closed, true);
});
