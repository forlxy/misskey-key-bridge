import { assertHttpsOrLoopbackUrl } from './safeUrl.js';

export function buildStreamingUrl(baseUrl, token) {
  const url = assertHttpsOrLoopbackUrl(baseUrl, 'misskey.baseUrl');
  url.pathname = '/streaming';
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('i', token);
  return url;
}

export class MisskeyStream {
  constructor(config, onEvent, options = {}) {
    this.config = config;
    this.onEvent = onEvent;
    this.WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
    this.setTimeout = options.setTimeout || globalThis.setTimeout;
    this.shouldReconnect = options.shouldReconnect ?? true;
    this.onError = options.onError || (() => {});
    this.socket = null;
    this.closed = false;
  }

  start() {
    if (!this.WebSocketImpl) throw new Error('WebSocket is not available in this Node runtime');
    const url = buildStreamingUrl(this.config.baseUrl, this.config.token);
    this.socket = new this.WebSocketImpl(url);
    this.socket.addEventListener('open', () => this.subscribe());
    this.socket.addEventListener('message', (event) => {
      this.handleMessage(event).catch((error) => this.onError(error));
    });
    this.socket.addEventListener('close', () => this.scheduleReconnect());
    this.socket.addEventListener('error', () => {});
    return this.socket;
  }

  stop() {
    this.closed = true;
    this.socket?.close?.();
  }

  subscribe() {
    for (const channel of this.config.channels || []) {
      this.socket.send(JSON.stringify({
        type: 'connect',
        body: {
          channel: channel.name,
          id: channel.id,
          params: channel.params || {},
        },
      }));
    }
  }

  async handleMessage(event) {
    const raw = typeof event?.data === 'string' ? event.data : String(event?.data || '');
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    const body = payload?.body || payload;
    const normalized = {
      type: body?.type || payload?.type || '',
      body: body?.body || body,
    };
    try {
      await this.onEvent(normalized);
    } catch (error) {
      this.onError(error);
    }
  }

  scheduleReconnect() {
    if (this.closed || !this.shouldReconnect) return;
    this.setTimeout(() => {
      if (!this.closed) this.start();
    }, this.config.reconnectMs || 3000);
  }
}
