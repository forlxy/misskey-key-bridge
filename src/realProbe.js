import { access, constants } from 'node:fs/promises';
import { dirname } from 'node:path';
import { maskKey } from './keyExtractor.js';
import { buildOpenAiCompatibleUrl, validateOpenAiCompatibleKey } from './keyValidator.js';
import { buildChannelConnectMessage, buildStreamingUrl } from './misskeyStream.js';
import { assertHttpsOrLoopbackUrl } from './safeUrl.js';
import { resolveCodexAuthPath } from './codexAuth.js';
import { createTimeoutSignal, mergeSignals } from './timeout.js';
import { fetchRoomTimeline, timelineMessageToEvent } from './misskeyChatHistory.js';
import { normalizeMisskeyEvent } from './message.js';
import { messageMatches } from './matcher.js';
import { resolveValidationCredential } from './codexValidationConfig.js';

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

  const workerCount = Math.min(Math.max(1, Math.trunc(Number(concurrency || 1))), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = 15000, label = 'probe') {
  const timeout = createTimeoutSignal(timeoutMs, label);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: mergeSignals(init.signal, timeout.signal),
    });
  } finally {
    timeout.clear();
  }
}

async function probeStreamingConnection(misskey, options = {}) {
  const WebSocketImpl = options.WebSocketImpl;
  if (!WebSocketImpl) {
    return { ok: false, message: 'WebSocket is not available in this Node runtime' };
  }
  const timeoutMs = misskey.streamProbeTimeoutMs || misskey.probeTimeoutMs || 15000;
  const timeout = createTimeoutSignal(timeoutMs, 'Misskey streaming probe');
  const url = buildStreamingUrl(misskey.baseUrl, misskey.token);
  let socket;

  try {
    return await new Promise((resolve) => {
      let settled = false;
      function finish(report) {
        if (settled) return;
        settled = true;
        timeout.clear();
        try {
          socket?.close?.();
        } catch {
          // Closing a probe socket should not hide the probe result.
        }
        resolve({ host: url.host, ...report });
      }

      timeout.signal.addEventListener('abort', () => {
        finish({ ok: false, message: timeout.signal.reason?.message || `Misskey streaming probe timed out after ${timeoutMs}ms` });
      }, { once: true });

      try {
        socket = new WebSocketImpl(String(url));
        socket.addEventListener('open', () => {
          let subscribedChannels = 0;
          try {
            for (const channel of misskey.channels || []) {
              socket.send(JSON.stringify(buildChannelConnectMessage(channel)));
              subscribedChannels += 1;
            }
          } catch (error) {
            finish({ ok: false, subscribedChannels, message: error?.message || String(error) });
            return;
          }
          finish({ ok: true, subscribedChannels });
        });
        socket.addEventListener('error', (event) => {
          const error = event?.error || event;
          finish({ ok: false, message: error?.message || String(error) });
        });
      } catch (error) {
        finish({ ok: false, message: error?.message || String(error) });
      }
    });
  } finally {
    timeout.clear();
  }
}

async function readJsonResponse(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

function result(name, ok, details = {}) {
  return { name, ok, ...details };
}

function formatErrorMessage(error) {
  const message = error?.message || String(error);
  const cause = error?.cause;
  if (!cause) return message;
  const causeParts = [
    cause.code,
    cause.address && cause.port ? `${cause.address}:${cause.port}` : undefined,
  ].filter(Boolean);
  if (cause.message && !causeParts.some((part) => cause.message.includes(part))) {
    causeParts.push(cause.message);
  }
  return causeParts.length > 0 ? `${message} (${causeParts.join(' ')})` : message;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms || 0))));
}

async function fetchHealthWithRetry(fetchImpl, url, timeoutMs, retries, retryMs) {
  let lastError;
  let lastResponse;
  const attempts = Math.max(1, Math.trunc(Number(retries || 0)) + 1);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      lastResponse = await fetchWithTimeout(fetchImpl, url, {}, timeoutMs, 'Meta API health probe');
      if (lastResponse.ok || attempt === attempts) return { response: lastResponse, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt === attempts) return { error, attempts: attempt };
    }
    await sleep(retryMs);
  }
  return { response: lastResponse, error: lastError, attempts };
}

function shouldRetryProbeResponse(response) {
  return response.status === 408 || response.status === 429 || response.status >= 500;
}

async function fetchJsonWithRetry(fetchImpl, url, init, timeoutMs, retries, retryMs, label) {
  let lastError;
  let lastResponse;
  let lastBody;
  const attempts = Math.max(1, Math.trunc(Number(retries || 0)) + 1);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      lastResponse = await fetchWithTimeout(fetchImpl, url, init, timeoutMs, label);
      lastBody = await readJsonResponse(lastResponse);
      if (!shouldRetryProbeResponse(lastResponse) || attempt === attempts) {
        return { response: lastResponse, body: lastBody, attempts: attempt };
      }
    } catch (error) {
      lastError = error;
      if (attempt === attempts) return { error, attempts: attempt };
    }
    await sleep(retryMs);
  }
  return { response: lastResponse, body: lastBody, error: lastError, attempts };
}

export async function probeMisskey(config, fetchImpl = globalThis.fetch, options = {}) {
  const misskey = config.misskey || {};
  const baseUrl = assertHttpsOrLoopbackUrl(misskey.baseUrl, 'misskey.baseUrl');
  const probeTimeoutMs = misskey.probeTimeoutMs || 15000;
  const identityResponse = await fetchWithTimeout(fetchImpl, new URL('/api/i', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ i: misskey.token }),
  }, probeTimeoutMs, 'Misskey identity probe');
  const identity = await readJsonResponse(identityResponse);
  if (!identityResponse.ok) {
    return result('misskey', false, { status: identityResponse.status, message: identity.error?.message || identity.raw || 'identity check failed' });
  }

  const roomIds = config.match?.roomIds || [];
  const probeConcurrency = Math.max(1, Math.trunc(Number(misskey.probeConcurrency || 3)));
  const roomChecksPromise = mapWithConcurrency(roomIds.slice(0, 5).map((roomId, index) => ({
    roomId,
    roomIndex: index + 1,
  })), probeConcurrency, async ({ roomId, roomIndex }) => {
    const roomResponse = await fetchWithTimeout(fetchImpl, new URL('/api/chat/rooms/show', baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ i: misskey.token, roomId }),
    }, probeTimeoutMs, 'Misskey room probe');
    const room = await readJsonResponse(roomResponse);
    return {
      roomIndex,
      ok: roomResponse.ok,
      status: roomResponse.status,
      isJoined: room.isJoined,
      namePresent: typeof room.name === 'string' && room.name.length > 0,
    };
  });

  const historyChecksPromise = mapWithConcurrency(roomIds.slice(0, 3).map((roomId, index) => ({
    roomId,
    roomIndex: index + 1,
  })), probeConcurrency, async ({ roomId, roomIndex }) => {
    const messages = await fetchRoomTimeline(misskey, roomId, {
      limit: Math.min(20, Math.max(1, Number(misskey.historyProbeLimit || 5))),
      timeoutMs: probeTimeoutMs,
    }, fetchImpl);
    let matched = 0;
    for (const message of messages) {
      const normalized = normalizeMisskeyEvent(timelineMessageToEvent(message, misskey.historyEventType || 'chatMessage'), config.message || {});
      if (messageMatches(normalized, config.match || {})) matched += 1;
    }
    return { roomIndex, fetched: messages.length, matched };
  });
  const streamCheckPromise = misskey.probeStreaming === false
    ? { ok: true, skipped: true, message: 'disabled by misskey.probeStreaming=false' }
    : probeStreamingConnection(misskey, options);
  const [roomChecks, historyChecks, streamCheck] = await Promise.all([
    roomChecksPromise,
    historyChecksPromise,
    streamCheckPromise,
  ]);

  return result('misskey', streamCheck.ok, {
    user: identity.username || identity.id || 'unknown',
    streamHost: buildStreamingUrl(misskey.baseUrl, 'redacted').host,
    streamCheck,
    roomChecks,
    historyChecks,
    message: streamCheck.ok ? undefined : streamCheck.message,
  });
}

export async function probeValidation(config, fetchImpl = globalThis.fetch) {
  const validation = config.validation || {};
  const credential = await resolveValidationCredential(config);
  if (!credential.ok) {
    return result('validation', false, {
      message: credential.message || 'OPENAI_API_KEY, validation.testKey, or Codex auth.json is required for a real probe',
    });
  }
  const key = credential.key;
  const validationOptions = credential.validation || validation;
  const validationResult = await validateOpenAiCompatibleKey(key, validationOptions, fetchImpl);
  return result('validation', validationResult.ok, {
    status: validationResult.status,
    endpoint: String(buildOpenAiCompatibleUrl(validationOptions.baseUrl, validationOptions.endpoint)),
    keyMasked: maskKey(key),
    credentialSource: credential.source,
    ...(credential.provider ? { provider: credential.provider } : {}),
    ...(validationResult.durationMs !== undefined ? { validationDurationMs: validationResult.durationMs } : {}),
    ...(validationResult.attempts !== undefined ? { validationAttempts: validationResult.attempts } : {}),
    ...(validationResult.requestId ? { requestId: validationResult.requestId } : {}),
    ...(validationResult.clientRequestId ? { clientRequestId: validationResult.clientRequestId } : {}),
    ...(validationResult.responseId ? { responseId: validationResult.responseId } : {}),
    ...(validationResult.retryReports ? { validationRetryReports: validationResult.retryReports } : {}),
    message: validationResult.message,
  });
}

export async function probeMetapi(config, fetchImpl = globalThis.fetch) {
  const metapi = config.metapi || {};
  const baseUrl = assertHttpsOrLoopbackUrl(metapi.baseUrl, 'metapi.baseUrl');
  const timeoutMs = metapi.probeTimeoutMs || metapi.timeoutMs || 15000;
  const healthUrl = new URL('/api/desktop/health', baseUrl);
  const healthProbe = await fetchHealthWithRetry(
    fetchImpl,
    healthUrl,
    timeoutMs,
    metapi.probeRetries,
    metapi.probeRetryMs ?? 500,
  );
  if (healthProbe.error) {
    return result('metapi', false, {
      baseUrl: String(baseUrl),
      healthPath: healthUrl.pathname,
      attempts: healthProbe.attempts,
      message: formatErrorMessage(healthProbe.error),
    });
  }
  const healthResponse = healthProbe.response;
  const health = await readJsonResponse(healthResponse);
  if (!healthResponse.ok) {
    return result('metapi', false, {
      baseUrl: String(baseUrl),
      healthStatus: healthResponse.status,
      healthPath: healthUrl.pathname,
      attempts: healthProbe.attempts,
      message: health.message || health.raw || 'Meta API health check failed',
    });
  }

  const listUrl = new URL('/api/downstream-keys', baseUrl);
  const listProbe = await fetchJsonWithRetry(
    fetchImpl,
    listUrl,
    { headers: { authorization: `Bearer ${metapi.token}` } },
    timeoutMs,
    metapi.probeRetries,
    metapi.probeRetryMs ?? 500,
    'Meta API downstream key probe',
  );
  if (listProbe.error) {
    return result('metapi', false, {
      baseUrl: String(baseUrl),
      healthStatus: healthResponse.status,
      attempts: healthProbe.attempts,
      downstreamAttempts: listProbe.attempts,
      downstreamPath: listUrl.pathname,
      message: formatErrorMessage(listProbe.error),
    });
  }
  const { response, body } = listProbe;
  return result('metapi', response.ok && body.success !== false, {
    baseUrl: String(baseUrl),
    healthStatus: healthResponse.status,
    attempts: healthProbe.attempts,
    downstreamAttempts: listProbe.attempts,
    status: response.status,
    downstreamPath: listUrl.pathname,
    itemCount: Array.isArray(body.items) ? body.items.length : undefined,
    message: body.message || body.raw,
  });
}

export async function probeCodexAuth(config) {
  if (!config.codexAuth) return result('codexAuth', false, { message: 'codexAuth is not configured' });
  const path = resolveCodexAuthPath(config.codexAuth);
  try {
    await access(dirname(path), constants.W_OK);
    return result('codexAuth', true, { path });
  } catch (error) {
    return result('codexAuth', false, { path, message: error?.message || 'auth directory is not writable' });
  }
}

export async function runRealProbe(config, deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const WebSocketImpl = deps.WebSocketImpl || globalThis.WebSocket;
  const now = deps.now || Date.now;
  const metapiProbe = deps.probeMetapi || probeMetapi;
  const startedAt = now();
  const checkFns = [
    ['misskey', () => probeMisskey(config, fetchImpl, { WebSocketImpl })],
    ['validation', () => probeValidation(config, fetchImpl)],
    ['metapi', () => metapiProbe(config, fetchImpl)],
    ['codexAuth', () => probeCodexAuth(config)],
  ];
  const checks = await Promise.all(checkFns.map(async ([name, check]) => {
    const checkStartedAt = now();
    try {
      return { ...await check(), durationMs: Math.max(0, now() - checkStartedAt) };
    } catch (error) {
      return result(name, false, {
        message: error?.message || String(error),
        durationMs: Math.max(0, now() - checkStartedAt),
      });
    }
  }));
  return {
    ok: checks.every((check) => check.ok),
    durationMs: Math.max(0, now() - startedAt),
    checks,
  };
}
