import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEnvOverrides, assertConfig } from '../src/config.js';

const baseConfig = {
  misskey: {
    baseUrl: 'https://misskey.example',
    token: 'misskey-token',
  },
  output: {
    path: './data/latest-key.txt',
    mode: 'overwrite',
  },
  validation: {
    baseUrl: 'https://api.example/v1',
    endpoint: 'responses',
  },
  metapi: {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
  },
};

function withEnv(env, fn) {
  const previous = {};
  for (const key of Object.keys(env)) {
    previous[key] = process.env[key];
    process.env[key] = env[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

test('applies environment overrides even when config sections are absent', () => {
  const config = withEnv({
    MISSKEY_BASE_URL: 'https://misskey.example',
    MISSKEY_TOKEN: 'misskey-token',
    METAPI_BASE_URL: 'http://127.0.0.1:4000',
    METAPI_TOKEN: 'admin-token',
    METAPI_PROBE_TIMEOUT_MS: '3000',
    METAPI_PROBE_RETRIES: '12',
    METAPI_PROBE_RETRY_MS: '1000',
    VALIDATION_BASE_URL: 'https://api.example/v1',
    VALIDATION_MODEL: 'gpt-5.5',
    VALIDATION_RETRIES: '2',
    VALIDATION_RETRY_MS: '750',
  }, () => applyEnvOverrides({}));

  assert.equal(config.misskey.baseUrl, 'https://misskey.example');
  assert.equal(config.misskey.token, 'misskey-token');
  assert.equal(config.metapi.token, 'admin-token');
  assert.equal(config.metapi.probeTimeoutMs, 3000);
  assert.equal(config.metapi.probeRetries, 12);
  assert.equal(config.metapi.probeRetryMs, 1000);
  assert.equal(config.validation.model, 'gpt-5.5');
  assert.equal(config.validation.retries, 2);
  assert.equal(config.validation.retryMs, 750);
});

test('accepts a valid bridge config', () => {
  assert.doesNotThrow(() => assertConfig(baseConfig));
});

test('rejects remote plaintext service URLs before runtime requests', () => {
  assert.throws(() => assertConfig({
    ...baseConfig,
    validation: { ...baseConfig.validation, baseUrl: 'http://api.example' },
  }), /validation\.baseUrl must use HTTPS/);

  assert.throws(() => assertConfig({
    ...baseConfig,
    metapi: { ...baseConfig.metapi, baseUrl: 'http://metapi.example' },
  }), /metapi\.baseUrl must use HTTPS unless it is loopback/);
});

test('rejects invalid endpoint, output mode, regex, and numeric config', () => {
  assert.throws(() => assertConfig({
    ...baseConfig,
    output: { ...baseConfig.output, mode: 'truncate' },
    validation: { ...baseConfig.validation, endpoint: 'completions', retries: -1, retryMs: -1 },
    match: { contentRegex: '[' },
    key: { extractRegex: '(' },
    misskey: { ...baseConfig.misskey, reconnectMs: -1, connectTimeoutMs: -1, pingIntervalMs: -1, historyTimeoutMs: -1, streamProbeTimeoutMs: -1 },
    metapi: { ...baseConfig.metapi, importRetries: -1, preflightCacheMs: -1, preflightFailureCacheMs: -1 },
  }), /validation\.endpoint.*output\.mode.*match\.contentRegex.*key\.extractRegex.*validation\.retries.*validation\.retryMs.*metapi\.importRetries.*metapi\.preflightCacheMs.*metapi\.preflightFailureCacheMs.*misskey\.reconnectMs.*misskey\.connectTimeoutMs.*misskey\.pingIntervalMs.*misskey\.historyTimeoutMs.*misskey\.streamProbeTimeoutMs/s);
});

test('reports all missing required config fields together', () => {
  assert.throws(
    () => assertConfig({}),
    /Missing config: misskey\.baseUrl, misskey\.token, output\.path, validation\.baseUrl, metapi\.baseUrl, metapi\.token/,
  );
});
