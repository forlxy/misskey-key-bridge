import { assertHttpsOrLoopbackUrl } from './safeUrl.js';

function unrefTimer(timer) {
  if (typeof timer?.unref === 'function') timer.unref();
  return timer;
}

export function buildStreamingUrl(baseUrl, token) {
  const url = assertHttpsOrLoopbackUrl(baseUrl, 'misskey.baseUrl');
  url.pathname = '/streaming';
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('i', token);
  return url;
}

export function buildChannelConnectMessage(channel) {
  return {
    type: 'connect',
    body: {
      channel: channel.name,
      id: channel.id,
      params: channel.params || {},
    },
  };
}

export class MisskeyStream {
  constructor(config, onEvent, options = {}) {
    this.config = config;
    this.onEvent = onEvent;
    this.WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
    this.setTimeout = options.setTimeout || globalThis.setTimeout;
    this.clearTimeout = options.clearTimeout || globalThis.clearTimeout;
    this.setInterval = options.setInterval || globalThis.setInterval;
    this.clearInterval = options.clearInterval || globalThis.clearInterval;
    this.random = options.random || Math.random;
    this.shouldReconnect = options.shouldReconnect ?? true;
    this.onError = options.onError || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.socket = null;
    this.closed = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.connectTimer = null;
    this.pingTimer = null;
  }

  start() {
    if (!this.WebSocketImpl) throw new Error('WebSocket is not available in this Node runtime');
    const url = buildStreamingUrl(this.config.baseUrl, this.config.token);
    this.closed = false;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopHeartbeat();
    const previousSocket = this.socket;
    if (previousSocket) {
      this.socket = null;
      try {
        previousSocket.close?.();
      } catch (error) {
        this.onError(error);
      }
    }
    this.onStatus({
      status: 'connecting',
      host: url.host,
      channels: (this.config.channels || []).length,
    });
    let socket;
    try {
      socket = new this.WebSocketImpl(url);
    } catch (error) {
      this.onError(error);
      this.onStatus({
        status: 'closed',
        host: url.host,
      });
      this.scheduleReconnect();
      return null;
    }
    this.socket = socket;
    this.startConnectTimer(socket, url.host);
    socket.addEventListener('open', () => {
      if (socket !== this.socket || this.closed) return;
      this.clearConnectTimer();
      this.reconnectAttempts = 0;
      try {
        this.subscribe();
        this.startHeartbeat(socket, url.host);
      } catch (error) {
        this.recoverSocket(socket, error, url.host);
        return;
      }
      this.onStatus({
        status: 'connected',
        host: url.host,
        channels: (this.config.channels || []).length,
      });
    });
    socket.addEventListener('message', (event) => {
      if (socket !== this.socket || this.closed) return;
      this.handleMessage(event).catch((error) => this.onError(error));
    });
    socket.addEventListener('close', () => {
      if (socket !== this.socket) return;
      this.clearConnectTimer();
      this.stopHeartbeat();
      this.onStatus({
        status: 'closed',
        host: url.host,
      });
      this.scheduleReconnect();
    });
    socket.addEventListener('error', (event) => {
      if (socket !== this.socket || this.closed) return;
      this.recoverSocket(socket, event?.error || event, url.host);
    });
    return socket;
  }

  stop() {
    this.closed = true;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    socket?.close?.();
  }

  subscribe() {
    for (const channel of this.config.channels || []) {
      this.socket.send(JSON.stringify(buildChannelConnectMessage(channel)));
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

  startHeartbeat(socket, host) {
    const intervalMs = Number(this.config.pingIntervalMs || 0);
    if (!intervalMs || intervalMs <= 0 || !this.setInterval) return;
    this.stopHeartbeat();
    this.pingTimer = this.setInterval(() => {
      try {
        if (socket !== this.socket || this.closed) return;
        socket?.send?.(JSON.stringify({ type: 'ping' }));
      } catch (error) {
        this.recoverSocket(socket, error, host);
      }
    }, intervalMs);
  }

  stopHeartbeat() {
    if (this.pingTimer && this.clearInterval) {
      this.clearInterval(this.pingTimer);
    }
    this.pingTimer = null;
  }

  clearReconnectTimer() {
    if (this.reconnectTimer && this.clearTimeout) {
      this.clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = null;
  }

  clearConnectTimer() {
    if (this.connectTimer && this.clearTimeout) {
      this.clearTimeout(this.connectTimer);
    }
    this.connectTimer = null;
  }

  startConnectTimer(socket, host) {
    const timeoutMs = Number(this.config.connectTimeoutMs ?? this.config.streamProbeTimeoutMs ?? this.config.probeTimeoutMs ?? 15000);
    if (!timeoutMs || timeoutMs <= 0 || !this.setTimeout) return;
    this.clearConnectTimer();
    this.connectTimer = unrefTimer(this.setTimeout(() => {
      this.connectTimer = null;
      if (socket !== this.socket || this.closed) return;
      this.recoverSocket(socket, new Error(`Misskey stream connect timed out after ${timeoutMs}ms`), host);
    }, timeoutMs));
  }

  recoverSocket(socket, error, host) {
    if (socket !== this.socket || this.closed) return;
    this.clearConnectTimer();
    this.stopHeartbeat();
    this.onError(error);
    this.socket = null;
    try {
      socket.close?.();
    } catch (closeError) {
      this.onError(closeError);
    }
    if (host) {
      this.onStatus({
        status: 'closed',
        host,
      });
    }
    this.scheduleReconnect();
  }

  getReconnectDelay() {
    const baseMs = Math.max(0, Number(this.config.reconnectMs || 3000));
    const maxMs = Math.max(baseMs, Number(this.config.reconnectMaxMs || baseMs));
    const factor = Math.max(1, Number(this.config.reconnectFactor || 2));
    const jitterRatio = Math.max(0, Math.min(1, Number(this.config.reconnectJitterRatio ?? 0.2)));
    const exponentialDelay = Math.min(maxMs, baseMs * (factor ** this.reconnectAttempts));
    const jitter = exponentialDelay * jitterRatio * this.random();
    return Math.trunc(Math.min(maxMs, exponentialDelay + jitter));
  }

  scheduleReconnect() {
    if (this.closed || !this.shouldReconnect) return;
    const delay = this.getReconnectDelay();
    this.reconnectAttempts += 1;
    this.clearReconnectTimer();
    this.onStatus({
      status: 'reconnecting',
      delayMs: delay,
      attempt: this.reconnectAttempts,
    });
    this.reconnectTimer = this.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) {
        try {
          this.start();
        } catch (error) {
          this.onError(error);
          this.scheduleReconnect();
        }
      }
    }, delay);
  }
}
