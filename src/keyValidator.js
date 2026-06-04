import { assertHttpsUrl } from './safeUrl.js';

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

export async function validateOpenAiCompatibleKey(key, options, fetchImpl = globalThis.fetch) {
  if (!key) return { ok: false, status: 0, message: 'key is empty' };
  if (!options?.baseUrl) throw new Error('validation.baseUrl is required');
  const url = buildOpenAiCompatibleUrl(options.baseUrl, options.endpoint);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 15000);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(buildValidationBody(options)),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      return { ok: false, status: response.status, message: redactKey(text, key).slice(0, 300) };
    }
    try {
      JSON.parse(text);
    } catch {
      return { ok: false, status: response.status, message: 'response is not JSON' };
    }
    return { ok: true, status: response.status };
  } catch (error) {
    return { ok: false, status: 0, message: error?.message || 'validation failed' };
  } finally {
    clearTimeout(timeout);
  }
}
