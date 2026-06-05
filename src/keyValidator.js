import { assertHttpsUrl } from './safeUrl.js';
import { createTimeoutSignal } from './timeout.js';
import { randomUUID } from 'node:crypto';

function redactKey(text, key) {
  if (!text || !key) return text;
  return text.split(key).join('[redacted-api-key]');
}

export function buildOpenAiCompatibleUrl(baseUrl, endpoint = 'responses') {
  const url = assertHttpsUrl(baseUrl, 'validation.baseUrl');
  const basePath = url.pathname.replace(/\/+$/g, '');
  const normalizedEndpoint = endpoint === 'chat_completions' ? '/chat/completions' : '/responses';
  url.pathname = basePath.endsWith('/v1')
    ? `${basePath}${normalizedEndpoint}`
    : `${basePath}/v1${normalizedEndpoint}`;
  url.search = '';
  return url;
}

function buildValidationBody(options = {}) {
  const model = options.model || 'gpt-5.5';
  if (options.endpoint === 'chat_completions') {
    return {
      model,
      messages: [{ role: 'user', content: 'Reply OK.' }],
      max_tokens: 8,
    };
  }
  return {
    model,
    input: 'Reply OK.',
    max_output_tokens: 8,
  };
}

function createClientRequestId(options = {}) {
  const configured = options.clientRequestId;
  if (configured) {
    const sanitized = String(configured).replace(/[^\x20-\x7E]/g, '-').slice(0, 512);
    if (sanitized) return sanitized;
  }
  return `misskey-key-bridge-${randomUUID()}`;
}

function parseJson(text) {
  try {
    return { json: JSON.parse(text) };
  } catch {
    return { json: null };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms || 0))));
}

function shouldRetryValidationResult(result) {
  return result.status === 0 || result.status === 408 || result.status === 429 || result.status >= 500;
}

export async function validateOpenAiCompatibleKey(key, options, fetchImpl = globalThis.fetch) {
  if (!key) return { ok: false, status: 0, message: 'key is empty' };
  if (!options?.baseUrl) throw new Error('validation.baseUrl is required');
  const url = buildOpenAiCompatibleUrl(options.baseUrl, options.endpoint);
  const now = options.now || Date.now;
  const startedAt = now();
  const attempts = Math.max(1, Math.trunc(Number(options.retries || 0)) + 1);
  const retryMs = Math.max(0, Number(options.retryMs ?? 500));
  const sleepImpl = options.sleep || sleep;
  const finish = (report) => ({
    ...report,
    durationMs: Math.max(0, now() - startedAt),
  });
  const attemptReports = [];

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const timeout = createTimeoutSignal(options.timeoutMs || 15000, 'validation');
    const configuredClientRequestId = options.clientRequestId && attempts > 1
      ? `${options.clientRequestId}-attempt-${attempt}`
      : options.clientRequestId;
    const clientRequestId = createClientRequestId({
      ...options,
      clientRequestId: configuredClientRequestId,
    });
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          'x-client-request-id': clientRequestId,
        },
        body: JSON.stringify(buildValidationBody(options)),
        signal: timeout.signal,
      });
      const text = await response.text();
      const requestId = response.headers.get('x-request-id') || response.headers.get('openai-request-id') || undefined;
      const { json } = parseJson(text);
      const common = {
        attempt,
        attempts: attempt,
        clientRequestId,
        requestId,
        responseId: json?.id,
      };
      let report;
      if (!response.ok) {
        report = {
          ...common,
          ok: false,
          status: response.status,
          message: redactKey(text, key).slice(0, 300),
        };
      } else if (!json) {
        report = { ...common, ok: false, status: response.status, message: 'response is not JSON' };
      } else {
        report = { ...common, ok: true, status: response.status, responseId: json.id };
      }
      if (report.ok || !shouldRetryValidationResult(report) || attempt === attempts) {
        return finish({ ...report, retryReports: attemptReports.length > 0 ? attemptReports : undefined });
      }
      attemptReports.push({
        attempt,
        status: report.status,
        clientRequestId,
        requestId,
        responseId: report.responseId,
        message: report.message,
      });
    } catch (error) {
      const report = {
        attempt,
        attempts: attempt,
        clientRequestId,
        ok: false,
        status: 0,
        message: error?.message || 'validation failed',
      };
      if (attempt === attempts) return finish({ ...report, retryReports: attemptReports.length > 0 ? attemptReports : undefined });
      attemptReports.push({
        attempt,
        status: 0,
        clientRequestId,
        message: report.message,
      });
    } finally {
      timeout.clear();
    }
    await sleepImpl(retryMs);
  }
  return finish({ ok: false, status: 0, message: 'validation failed without attempts' });
}
