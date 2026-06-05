import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOpenAiCompatibleUrl, validateOpenAiCompatibleKey } from '../src/keyValidator.js';

test('builds responses URL from root or v1 base URL', () => {
  assert.equal(
    String(buildOpenAiCompatibleUrl('https://api.example.test', 'responses')),
    'https://api.example.test/v1/responses',
  );
  assert.equal(
    String(buildOpenAiCompatibleUrl('https://api.example.test/v1', 'responses')),
    'https://api.example.test/v1/responses',
  );
});

test('validates key with OpenAI-compatible responses response', async () => {
  const calls = [];
  const result = await validateOpenAiCompatibleKey('sk-valid123', {
    baseUrl: 'https://api.example.test/v1',
    endpoint: 'responses',
    model: 'test-model',
    clientRequestId: 'validation-test-1',
    now: (() => {
      let clock = 100;
      return () => {
        clock += 7;
        return clock;
      };
    })(),
  }, async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ id: 'resp-ok' }), {
      status: 200,
      headers: { 'x-request-id': 'req-123' },
    });
  });

  assert.equal(result.ok, true);
  assert.equal(result.requestId, 'req-123');
  assert.equal(result.clientRequestId, 'validation-test-1');
  assert.equal(result.responseId, 'resp-ok');
  assert.equal(result.durationMs, 7);
  assert.equal(calls[0].url, 'https://api.example.test/v1/responses');
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-valid123');
  assert.equal(calls[0].init.headers['x-client-request-id'], 'validation-test-1');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: 'test-model',
    input: 'Reply OK.',
    max_output_tokens: 8,
  });
});

test('can validate through legacy chat completions endpoint', async () => {
  const calls = [];
  const result = await validateOpenAiCompatibleKey('sk-valid123', {
    baseUrl: 'https://api.example.test',
    endpoint: 'chat_completions',
    model: 'test-model',
  }, async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: 'ok' }), { status: 200 });
  });

  assert.equal(result.ok, true);
  assert.equal(calls[0].url, 'https://api.example.test/v1/chat/completions');
  assert.equal(calls[0].body.messages[0].content, 'Reply OK.');
});

test('sanitizes configured validation client request id for HTTP headers', async () => {
  const result = await validateOpenAiCompatibleKey('sk-valid123', {
    baseUrl: 'https://api.example.test',
    clientRequestId: '请求-1',
  }, async (url, init) => {
    assert.equal(init.headers['x-client-request-id'], '---1');
    return new Response(JSON.stringify({ id: 'ok' }), { status: 200 });
  });

  assert.equal(result.ok, true);
  assert.equal(result.clientRequestId, '---1');
});

test('rejects non-2xx validation response', async () => {
  const result = await validateOpenAiCompatibleKey('sk-bad123', {
    baseUrl: 'https://api.example.test',
  }, async () => new Response('bad key sk-bad123', { status: 401 }));

  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(result.message.includes('sk-bad123'), false);
});

test('retries transient validation responses before succeeding', async () => {
  const calls = [];
  const sleeps = [];
  const result = await validateOpenAiCompatibleKey('sk-valid123', {
    baseUrl: 'https://api.example.test',
    retries: 2,
    retryMs: 25,
    clientRequestId: 'retry-test',
    sleep: async (ms) => sleeps.push(ms),
  }, async (url, init) => {
    calls.push(init.headers['x-client-request-id']);
    if (calls.length === 1) {
      return new Response(JSON.stringify({ id: 'rate-limited', error: 'slow down' }), {
        status: 429,
        headers: { 'x-request-id': 'req-429' },
      });
    }
    return new Response(JSON.stringify({ id: 'resp-ok' }), {
      status: 200,
      headers: { 'x-request-id': 'req-ok' },
    });
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.attempts, 2);
  assert.equal(result.requestId, 'req-ok');
  assert.equal(result.responseId, 'resp-ok');
  assert.deepEqual(calls, ['retry-test-attempt-1', 'retry-test-attempt-2']);
  assert.deepEqual(sleeps, [25]);
  assert.deepEqual(result.retryReports, [{
    attempt: 1,
    status: 429,
    clientRequestId: 'retry-test-attempt-1',
    requestId: 'req-429',
    responseId: 'rate-limited',
    message: '{"id":"rate-limited","error":"slow down"}',
  }]);
});

test('does not retry deterministic invalid-key validation responses', async () => {
  let calls = 0;
  const result = await validateOpenAiCompatibleKey('sk-bad123', {
    baseUrl: 'https://api.example.test',
    retries: 2,
    sleep: async () => {
      throw new Error('sleep should not run');
    },
  }, async () => {
    calls += 1;
    return new Response('bad key sk-bad123', { status: 401 });
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(result.attempts, 1);
  assert.equal(calls, 1);
});

test('rejects 2xx validation response with non-json body', async () => {
  const result = await validateOpenAiCompatibleKey('sk-badjson123', {
    baseUrl: 'https://api.example.test',
  }, async () => new Response('OK', { status: 200 }));

  assert.equal(result.ok, false);
  assert.equal(result.status, 200);
  assert.equal(result.message, 'response is not JSON');
});
