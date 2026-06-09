import { assertHttpsOrLoopbackUrl } from './safeUrl.js';
import { createTimeoutSignal, mergeSignals } from './timeout.js';

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    const contentType = response.headers.get('content-type') || 'unknown';
    throw new Error(`Misskey history response is not JSON: HTTP ${response.status}, content-type=${contentType}`);
  }
}

export async function fetchRoomTimeline(misskey, roomId, options = {}, fetchImpl = globalThis.fetch) {
  if (!roomId) throw new Error('roomId is required');
  const baseUrl = assertHttpsOrLoopbackUrl(misskey.baseUrl, 'misskey.baseUrl');
  const timeout = createTimeoutSignal(options.timeoutMs || misskey.historyTimeoutMs || misskey.probeTimeoutMs || 15000, 'Misskey room timeline');
  try {
    const response = await fetchImpl(new URL('/api/chat/messages/room-timeline', baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        i: misskey.token,
        roomId,
        limit: Math.min(100, Math.max(1, Math.trunc(Number(options.limit || 20)))),
        ...(options.untilId ? { untilId: options.untilId } : {}),
        ...(options.sinceId ? { sinceId: options.sinceId } : {}),
      }),
      signal: mergeSignals(options.signal, timeout.signal),
    });
    const body = await readJson(response);
    if (!response.ok) {
      throw new Error(body.error?.message || body.message || `Misskey history failed with HTTP ${response.status}`);
    }
    return Array.isArray(body) ? body : [];
  } finally {
    timeout.clear();
  }
}

export function timelineMessageToEvent(message, eventType = 'chatMessage') {
  return {
    type: eventType,
    body: message,
  };
}

function normalizeConcurrency(value, fallback = 4) {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return Math.max(1, Math.trunc(Number(fallback)));
  return Math.max(1, Math.trunc(parsed));
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

export async function scanConfiguredRooms(config, handler, options = {}) {
  const roomIds = Array.isArray(config.match?.roomIds) ? config.match.roomIds : [];
  const limit = options.limit || config.misskey?.historyLimit || 20;
  const eventType = options.eventType || config.misskey?.historyEventType || 'chatMessage';
  const fetchImpl = options.fetch || globalThis.fetch;
  const failFast = options.failFast ?? config.misskey?.historyFailFast ?? false;
  const onError = options.onError || (() => {});
  const concurrency = normalizeConcurrency(
    options.concurrency ?? config.misskey?.historyConcurrency,
    4,
  );
  const roomEntries = roomIds.map((roomId, index) => ({ roomId, roomIndex: index + 1 }));
  const perRoomResults = await mapWithConcurrency(roomEntries, concurrency, async ({ roomId, roomIndex }) => {
    try {
      const messages = await fetchRoomTimeline(config.misskey, roomId, {
        limit,
        timeoutMs: options.timeoutMs,
        untilId: options.untilId,
        sinceId: options.sinceId,
        signal: options.signal,
      }, fetchImpl);
      const results = [];
      for (const message of messages.slice().reverse()) {
        results.push(await handler(timelineMessageToEvent(message, eventType), { roomId, roomIndex, messageId: message.id }));
      }
      return results;
    } catch (error) {
      if (failFast) throw error;
      const result = {
        status: 'scan_error',
        roomIndex,
        message: error?.message || String(error),
      };
      onError(error, { roomIndex });
      return [result];
    }
  });
  return perRoomResults.flat();
}
