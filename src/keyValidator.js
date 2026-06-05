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

export async function validateOpenAiCompatibleKey(key, options, fetchImpl = globalThis.fetch) {
  if (!key) return { ok: false, status: 0, message: 'key is empty' };
  if (!options?.baseUrl) throw new Error('validation.baseUrl is required');
  const url = buildOpenAiCompatibleUrl(options.baseUrl, options.endpoint);
  const now = options.now || Date.now;
  const startedAt = now();
  const timeout = createTimeoutSignal(options.timeoutMs || 15000, 'validation');
  const clientRequestId = createClientRequestId(options);
  const finish = (report) => ({
    ...report,
    clientRequestId,
    durationMs: Math.max(0, now() - startedAt),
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
    if (!response.ok) {
      return finish({
        ok: false,
        status: response.status,
        requestId,
        responseId: json?.id,
        message: redactKey(text, key).slice(0, 300),
      });
    }
    if (!json) return finish({ ok: false, status: response.status, requestId, message: 'response is not JSON' });
    return finish({ ok: true, status: response.status, requestId, responseId: json.id });
  } catch (error) {
    return finish({ ok: false, status: 0, message: error?.message || 'validation failed' });
  } finally {
    timeout.clear();
  }
}
