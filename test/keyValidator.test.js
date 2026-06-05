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

test('rejects 2xx validation response with non-json body', async () => {
  const result = await validateOpenAiCompatibleKey('sk-badjson123', {
    baseUrl: 'https://api.example.test',
  }, async () => new Response('OK', { status: 200 }));

  assert.equal(result.ok, false);
  assert.equal(result.status, 200);
  assert.equal(result.message, 'response is not JSON');
});
