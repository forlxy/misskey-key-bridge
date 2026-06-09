import assert from 'node:assert/strict';
import test from 'node:test';
import { importConfiguredTestKey } from '../src/importTestKey.js';

const config = {
  validation: {
    baseUrl: 'https://api.example/v1',
    endpoint: 'responses',
    model: 'gpt-5.5',
    testKey: 'sk-valid123',
  },
  metapi: {
    baseUrl: 'http://127.0.0.1:4000',
    token: 'admin-token',
  },
  codexAuth: {
    path: 'unused',
    keyPath: 'OPENAI_API_KEY',
  },
};

test('validates, imports, and updates codex auth for configured test key', async () => {
  const calls = [];
  let clock = 1000;
  const report = await importConfiguredTestKey(config, {
    now: () => {
      clock += 5;
      return clock;
    },
    probeMetapi: async () => ({ ok: true }),
    validateKey: async (key) => {
      calls.push(['validate', key]);
      return {
        ok: true,
        status: 200,
        durationMs: 17,
        requestId: 'req-import-test',
        clientRequestId: 'client-import-test',
        responseId: 'resp-import-test',
      };
    },
    importKey: async (key) => {
      calls.push(['import', key]);
      return { success: true, action: 'created', item: { id: 'key-1', key } };
    },
    updateCodexAuthKey: async (key) => {
      calls.push(['codexAuth', key]);
      return { path: 'unused' };
    },
  });

  assert.equal(report.ok, true);
  assert.equal(report.status, 'imported');
  assert.equal(report.keyMasked, 'sk-v****d123');
  assert.deepEqual(report.imported, {
    success: true,
    action: 'created',
    id: 'key-1',
    message: undefined,
  });
  assert.deepEqual(report.validation, {
    ok: true,
    status: 200,
    durationMs: 17,
    requestId: 'req-import-test',
    clientRequestId: 'client-import-test',
    responseId: 'resp-import-test',
  });
  assert.equal(report.durationMs, 45);
  assert.deepEqual(report.timings, {
    metapiPreflightMs: 5,
    validationMs: 5,
    importMs: 5,
    codexAuthMs: 5,
  });
  assert.deepEqual(calls, [
    ['validate', 'sk-valid123'],
    ['import', 'sk-valid123'],
    ['codexAuth', 'sk-valid123'],
  ]);
});

test('does not import invalid configured test key', async () => {
  const calls = [];
  const report = await importConfiguredTestKey(config, {
    probeMetapi: async () => ({ ok: true }),
    validateKey: async (key) => {
      calls.push(['validate', key]);
      return { ok: false, status: 401, message: 'invalid' };
    },
    importKey: async (key) => calls.push(['import', key]),
  });

  assert.equal(report.ok, false);
  assert.equal(report.status, 'invalid_key');
  assert.deepEqual(calls, [['validate', 'sk-valid123']]);
});

test('reports Meta API import failure without throwing', async () => {
  const report = await importConfiguredTestKey(config, {
    probeMetapi: async () => ({ ok: true }),
    validateKey: async () => ({ ok: true, status: 200 }),
    importKey: async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:4000');
    },
  });

  assert.equal(report.ok, false);
  assert.equal(report.status, 'import_failed');
  assert.equal(report.validation.status, 200);
  assert.match(report.message, /ECONNREFUSED/);
});

test('reports codex auth failure after successful import', async () => {
  const report = await importConfiguredTestKey(config, {
    probeMetapi: async () => ({ ok: true }),
    validateKey: async () => ({ ok: true, status: 200 }),
    importKey: async () => ({ success: true, action: 'updated', item: { id: 'key-1' } }),
    updateCodexAuthKey: async () => {
      throw new Error('auth path is not writable');
    },
  });

  assert.equal(report.ok, false);
  assert.equal(report.status, 'codex_auth_failed');
  assert.equal(report.imported.action, 'updated');
  assert.match(report.message, /not writable/);
});

test('reports missing key for import test', async () => {
  const report = await importConfiguredTestKey({
    validation: {
      baseUrl: 'https://api.example/v1',
    },
  }, {
    resolveValidationCredential: async () => ({
      ok: false,
      message: 'Codex auth.json is missing OPENAI_API_KEY',
    }),
  });

  assert.equal(report.ok, false);
  assert.equal(report.status, 'missing_key');
});

test('uses Codex validation credential without printing the raw key', async () => {
  const calls = [];
  const report = await importConfiguredTestKey({
    ...config,
    validation: {
      baseUrl: 'https://placeholder.example/v1',
      endpoint: 'responses',
    },
  }, {
    probeMetapi: async () => ({ ok: true }),
    resolveValidationCredential: async () => ({
      ok: true,
      source: 'codex',
      provider: 'mine',
      key: 'codex-secret-key',
      validation: {
        baseUrl: 'https://codex-provider.example/v1',
        endpoint: 'responses',
        model: 'gpt-codex',
      },
    }),
    validateKey: async (key, validation) => {
      calls.push(['validate', key, validation.baseUrl, validation.model]);
      return { ok: true, status: 200 };
    },
    importKey: async (key) => {
      calls.push(['import', key]);
      return { success: true, action: 'created', item: { id: 'key-1' } };
    },
    updateCodexAuthKey: async (key) => {
      calls.push(['codexAuth', key]);
      return { skipped: true };
    },
  });

  assert.equal(report.ok, true);
  assert.equal(report.credentialSource, 'codex');
  assert.equal(report.keyMasked, 'code****-key');
  assert.deepEqual(calls, [
    ['validate', 'codex-secret-key', 'https://codex-provider.example/v1', 'gpt-codex'],
    ['import', 'codex-secret-key'],
    ['codexAuth', 'codex-secret-key'],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /codex-secret-key/);
});

test('checks Meta API before validating the configured test key', async () => {
  const calls = [];
  const report = await importConfiguredTestKey(config, {
    probeMetapi: async () => {
      calls.push('metapi');
      return {
        name: 'metapi',
        ok: false,
        message: 'fetch failed (ECONNREFUSED 127.0.0.1:4000)',
      };
    },
    validateKey: async () => {
      calls.push('validate');
      return { ok: true, status: 200 };
    },
  });

  assert.equal(report.ok, false);
  assert.equal(report.status, 'metapi_unavailable');
  assert.equal(report.metapi.message, 'fetch failed (ECONNREFUSED 127.0.0.1:4000)');
  assert.deepEqual(calls, ['metapi']);
});

test('can skip Meta API preflight for compatibility', async () => {
  const calls = [];
  const report = await importConfiguredTestKey({
    ...config,
    metapi: {
      ...config.metapi,
      preflightBeforeImport: false,
    },
  }, {
    probeMetapi: async () => {
      calls.push('metapi');
      return { ok: false };
    },
    validateKey: async () => {
      calls.push('validate');
      return { ok: true, status: 200 };
    },
    importKey: async () => {
      calls.push('import');
      return { success: true, action: 'updated', item: { id: 'key-1' } };
    },
    updateCodexAuthKey: async () => ({ path: 'unused' }),
  });

  assert.equal(report.ok, true);
  assert.deepEqual(calls, ['validate', 'import']);
});

test('reports when import test reuses a prior real validation result', async () => {
  const report = await importConfiguredTestKey(config, {
    probeMetapi: async () => ({ ok: true }),
    validateKey: async () => ({
      ok: true,
      status: 200,
      durationMs: 11,
      requestId: 'req-reused',
      clientRequestId: 'client-reused',
      responseId: 'resp-reused',
      reusedFromProbe: true,
    }),
    importKey: async () => ({ success: true, action: 'updated', item: { id: 'key-1' } }),
    updateCodexAuthKey: async () => ({ path: 'unused' }),
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.validation, {
    ok: true,
    status: 200,
    durationMs: 11,
    requestId: 'req-reused',
    clientRequestId: 'client-reused',
    responseId: 'resp-reused',
    reusedFromProbe: true,
  });
});
