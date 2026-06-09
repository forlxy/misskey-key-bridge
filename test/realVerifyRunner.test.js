import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import net from 'node:net';
import test from 'node:test';
import { makeTempDir } from '../test-support/tempDir.js';
import {
  createMetapiChildEnv,
  createMetapiListenHint,
  createMetapiRouteReadyHint,
  createScanHandoffProbe,
  main as runRealVerifyMain,
  recoverProbeMetapiFromImportTest,
  recoverProbeValidationFromImportTest,
  resolveRealValidationCredential,
  runRealProbeWithGatedMetapi,
  resolveValidationKey,
  scanReportFailureMessage,
  scanReportPassed,
  stopChild,
  waitForMetapi,
  waitForTcpListenHint,
  withTlsVerificationEnv,
} from '../scripts/real-verify-with-metapi.mjs';

test('real verification accepts configured validation.testKey without OPENAI_API_KEY', () => {
  assert.equal(resolveValidationKey({ validation: { testKey: 'sk-configured' } }, {}), 'sk-configured');
  assert.equal(resolveValidationKey({ validation: {} }, { OPENAI_API_KEY: 'sk-env' }), 'sk-env');
  assert.equal(resolveValidationKey({ validation: {} }, {}), undefined);
});

test('real verification can resolve Codex validation credential through injected loader', async () => {
  const credential = await resolveRealValidationCredential({ validation: {} }, {}, {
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
  });

  assert.equal(credential.ok, true);
  assert.equal(credential.source, 'codex');
  assert.equal(credential.key, 'codex-secret-key');
  assert.equal(credential.validation.endpoint, 'responses');
});

test('real verification removes disabled TLS verification from child env', () => {
  assert.deepEqual(withTlsVerificationEnv({
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    OPENAI_API_KEY: 'configured-secret',
  }), {
    OPENAI_API_KEY: 'configured-secret',
  });
  assert.equal(withTlsVerificationEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '1' }).NODE_TLS_REJECT_UNAUTHORIZED, '1');
});

test('real verification Meta API child env removes disabled TLS verification', () => {
  const env = createMetapiChildEnv({
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    OPENAI_API_KEY: 'configured-secret',
  }, {
    port: 49125,
    metapiDataDir: 'metapi-data',
    authToken: 'auth-token',
    proxyToken: 'proxy-token',
    templateExists: true,
    listenHintPath: 'listen.json',
  });

  assert.equal(env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
  assert.equal(env.OPENAI_API_KEY, 'configured-secret');
  assert.equal(env.PORT, '49125');
  assert.equal(env.HOST, '127.0.0.1');
  assert.equal(env.DATA_DIR, 'metapi-data');
  assert.equal(env.AUTH_TOKEN, 'auth-token');
  assert.equal(env.PROXY_TOKEN, 'proxy-token');
  assert.equal(env.BRIDGE_REAL_VERIFY_SKIP_MIGRATIONS, '1');
  assert.equal(env.BRIDGE_REAL_VERIFY_LISTEN_FILE, 'listen.json');
});

test('real verification main accepts validation.testKey before Meta API build checks', async () => {
  const dir = await makeTempDir('bridge-real-verify-main-');
  const configPath = join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
    },
    match: {
      roomIds: ['room-1'],
    },
    output: {
      path: join(dir, 'out.txt'),
    },
    validation: {
      baseUrl: 'https://api.example/v1',
      testKey: 'configured-main-secret',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'metapi-token',
    },
  }), 'utf8');

  const originalArgv = process.argv;
  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  const originalConsoleError = console.error;
  const stderr = [];
  process.env.OPENAI_API_KEY = '';
  console.error = (message) => stderr.push(String(message));

  try {
    await assert.rejects(
      runRealVerifyMain({
        argv: [
          configPath,
          '10000',
          '1',
          '--metapi-repo',
          join(dir, 'missing-metapi'),
        ],
        getFreeLoopbackPort: async () => 49123,
        existsSync: () => false,
      }),
      /dist[\\/]server[\\/]index\.js is missing; build Meta API first/,
    );
    assert.doesNotMatch(stderr.join('\n'), /configured-main-secret/);
  } finally {
    process.argv = originalArgv;
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAiKey;
    console.error = originalConsoleError;
    await rm(dir, { recursive: true, force: true });
  }
});

test('real verification main accepts Codex credential before Meta API build checks', async () => {
  const dir = await makeTempDir('bridge-real-verify-main-codex-');
  const configPath = join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'misskey-token',
    },
    match: {
      roomIds: ['room-1'],
    },
    output: {
      path: join(dir, 'out.txt'),
    },
    validation: {
      baseUrl: 'https://placeholder.example/v1',
    },
    metapi: {
      baseUrl: 'http://127.0.0.1:4000',
      token: 'metapi-token',
    },
  }), 'utf8');

  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  const originalConsoleError = console.error;
  const stderr = [];
  process.env.OPENAI_API_KEY = '';
  console.error = (message) => stderr.push(String(message));

  try {
    await assert.rejects(
      runRealVerifyMain({
        argv: [
          configPath,
          '10000',
          '1',
          '--metapi-repo',
          join(dir, 'missing-metapi'),
        ],
        getFreeLoopbackPort: async () => 49124,
        existsSync: () => false,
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
      }),
      /dist[\\/]server[\\/]index\.js is missing; build Meta API first/,
    );
    assert.doesNotMatch(stderr.join('\n'), /codex-secret-key/);
  } finally {
    if (originalOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAiKey;
    console.error = originalConsoleError;
    await rm(dir, { recursive: true, force: true });
  }
});

test('real verification rejects invalid pass count before startup', async () => {
  await assert.rejects(
    runRealVerifyMain({
      argv: ['config.local.json', '10000', '1', '--passes', '0'],
      getFreeLoopbackPort: async () => {
        throw new Error('port should not be requested');
      },
    }),
    /--passes must be at least 1/,
  );
});

test('Meta API health polling tightens after listen hint', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const sleepCalls = [];
  let calls = 0;

  const health = await waitForMetapi(
    'http://127.0.0.1:49999',
    child,
    10000,
    Promise.resolve({ readySource: 'stdout-listen', elapsedMs: 1 }),
    {
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ ok: calls >= 3 }), { status: calls >= 3 ? 200 : 503 });
      },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    },
  );

  assert.equal(health.readySource, 'health-after-listen');
  assert.equal(health.attempts, 3);
  assert.equal(health.listenHintElapsedMs, 1);
  assert.equal(health.healthPollDelayMs, 50);
  assert.equal(typeof health.healthGapAfterListenMs, 'number');
  assert.deepEqual(sleepCalls, [50]);
});

test('Meta API health polling rejects when timeout expires', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let nowMs = 0;
  const sleepCalls = [];

  await assert.rejects(
    waitForMetapi(
      'http://127.0.0.1:49999',
      child,
      250,
      null,
      {
        now: () => nowMs,
        fetch: async () => new Response(JSON.stringify({ ok: false }), { status: 503 }),
        sleep: async (ms) => {
          sleepCalls.push(ms);
          nowMs += ms;
        },
      },
    ),
    /Meta API did not become healthy within 250ms/,
  );
  assert.deepEqual(sleepCalls, [200, 300]);
});

test('Meta API health timing can use the child spawn baseline', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let calls = 0;

  const health = await waitForMetapi(
    'http://127.0.0.1:49999',
    child,
    10000,
    Promise.resolve({ readySource: 'tcp-listen', elapsedMs: 40, receivedMs: 40 }),
    {
      parentStartedAt: 100,
      now: () => 150,
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ ok: calls >= 2 }), { status: calls >= 2 ? 200 : 503 });
      },
      sleep: async () => {},
    },
  );

  assert.equal(health.readyMs, 50);
  assert.equal(health.healthGapAfterListenMs, 10);
});

test('Meta API listen hint can come from readiness file before stdout', async () => {
  const dir = await makeTempDir('bridge-real-verify-runner-');
  const filePath = join(dir, 'listen.json');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;

  try {
    const hint = createMetapiListenHint(child, { filePath, parentStartedAt: 50, now: () => 100 });
    await writeFile(filePath, JSON.stringify({ readySource: 'file-listen', elapsedMs: 42 }), 'utf8');
    const result = await hint.promise;

    assert.deepEqual(result, {
      readySource: 'file-listen',
      elapsedMs: 42,
      receivedMs: 50,
      lagMs: 8,
    });
    hint.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Meta API listen hint can come from IPC before stdout', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;

  const hint = createMetapiListenHint(child, { parentStartedAt: 100, now: () => 130 });
  child.emit('message', { type: 'listen', elapsedMs: 25 });
  child.stdout.emit('data', '[minimal-metapi] listen:end 127.0.0.1:49100 +50ms');
  const result = await hint.promise;

  assert.deepEqual(result, {
    readySource: 'ipc-listen',
    elapsedMs: 25,
    receivedMs: 30,
    lagMs: 5,
  });
  assert.equal(child.stdout.listenerCount('data'), 0);
  hint.stop();
});

test('Meta API route ready hint is separate from listen readiness', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;

  const hint = createMetapiRouteReadyHint(child, { parentStartedAt: 100, now: () => 150 });
  child.emit('message', { type: 'listen', elapsedMs: 10 });
  child.stdout.emit('data', '[minimal-metapi] listen:end 127.0.0.1:49100 +10ms\n');
  assert.equal(child.stdout.listenerCount('data'), 1);

  child.emit('message', { type: 'routes-ready', elapsedMs: 40 });
  const result = await hint.promise;

  assert.deepEqual(result, {
    readySource: 'ipc-routes-ready',
    elapsedMs: 40,
    receivedMs: 50,
    lagMs: 10,
  });
  assert.equal(child.stdout.listenerCount('data'), 0);
  hint.stop();
});

test('Meta API listen hint can come from TCP port readiness', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const result = await waitForTcpListenHint(`http://127.0.0.1:${port}`, child, {
      parentStartedAt: 10,
      now: () => 35,
      sleep: async () => {},
      connectTimeoutMs: 50,
    });

    assert.deepEqual(result, {
      readySource: 'tcp-listen',
      elapsedMs: 25,
      receivedMs: 25,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('real verification scan report must include a real imported handoff', () => {
  assert.equal(scanReportPassed({ scanned: 5, counts: { imported: 1, unmatched: 4 } }, 5), true);
  assert.equal(scanReportPassed({ scanned: 5, counts: { unmatched: 5 } }, 5), false);
  assert.equal(scanReportPassed({ scanned: 1, counts: { scan_error: 1 } }, 5), false);
  assert.equal(scanReportPassed({ scanned: 4, counts: { unmatched: 4 } }, 5), false);
  assert.equal(
    scanReportFailureMessage({ scanned: 5, counts: { unmatched: 5 } }, 5),
    'real scan did not import any matched valid key',
  );
  assert.equal(
    scanReportFailureMessage({
      scanned: 5,
      counts: { unmatched: 5 },
      handoff: { probe: { configured: true, observed: 0 } },
    }, 5),
    'real scan did not observe the configured scan handoff probe',
  );
});

test('real verification can map a public scan probe to the local validation key', () => {
  const probe = createScanHandoffProbe({
    verification: { scanHandoffProbeKey: 'sk-brv-safe' },
    validation: { testKey: 'sk-valid123' },
  });

  assert.equal(probe.resolveExtractedKey('sk-other'), 'sk-other');
  assert.equal(probe.resolveExtractedKey('sk-brv-safe'), 'sk-valid123');
  assert.deepEqual(probe.stats(), { configured: true, observed: 1 });
  assert.equal(createScanHandoffProbe({ validation: { testKey: 'sk-valid123' } }), null);
  assert.throws(
    () => createScanHandoffProbe({
      verification: { scanHandoffProbeKey: 'sk-valid123' },
      validation: { testKey: 'sk-valid123' },
    }),
    /must be a non-secret marker/,
  );
});

test('real verification can recover probe validation from import-test validation', () => {
  const report = recoverProbeValidationFromImportTest({
    ok: false,
    checks: [
      { name: 'misskey', ok: true },
      { name: 'validation', ok: false, status: 0, message: 'validation timed out after 30000ms' },
      { name: 'metapi', ok: true },
    ],
  }, {
    ok: true,
    validation: {
      ok: true,
      status: 200,
      durationMs: 1234,
      clientRequestId: 'client-1',
      responseId: 'resp-1',
    },
  });

  assert.equal(report.ok, true);
  const validation = report.checks.find((check) => check.name === 'validation');
  assert.equal(validation.ok, true);
  assert.equal(validation.recoveredFromImportTest, true);
  assert.equal(validation.previousMessage, 'validation timed out after 30000ms');
  assert.equal(validation.clientRequestId, 'client-1');
  assert.equal(validation.responseId, 'resp-1');
  assert.equal(validation.validationDurationMs, 1234);
});

test('real verification recovers pending Meta API probe from protected import write', () => {
  const report = recoverProbeMetapiFromImportTest({
    ok: false,
    checks: [
      { name: 'misskey', ok: true },
      { name: 'validation', ok: true },
      {
        name: 'metapi',
        ok: true,
        protectedWritePending: true,
        protectedWritePath: '/api/downstream-keys/import',
      },
      { name: 'codexAuth', ok: true },
    ],
  }, {
    ok: false,
    status: 'codex_auth_failed',
    imported: {
      success: true,
      action: 'updated',
      id: 'key-1',
    },
    timings: {
      importMs: 42,
    },
  });

  assert.equal(report.ok, true);
  const metapi = report.checks.find((check) => check.name === 'metapi');
  assert.equal(metapi.protectedWritePending, false);
  assert.equal(metapi.protectedWriteVerified, true);
  assert.equal(metapi.importAction, 'updated');
  assert.equal(metapi.importId, 'key-1');
  assert.equal(metapi.importMs, 42);
});

test('real verification fails pending Meta API probe when import write is not proven', () => {
  const report = recoverProbeMetapiFromImportTest({
    ok: false,
    checks: [
      { name: 'misskey', ok: true },
      { name: 'validation', ok: true },
      {
        name: 'metapi',
        ok: true,
        protectedWritePending: true,
        protectedWritePath: '/api/downstream-keys/import',
      },
      { name: 'codexAuth', ok: true },
    ],
  }, {
    ok: false,
    status: 'import_failed',
    message: 'connect ECONNREFUSED 127.0.0.1:4000',
  });

  assert.equal(report.ok, false);
  const metapi = report.checks.find((check) => check.name === 'metapi');
  assert.equal(metapi.ok, false);
  assert.equal(metapi.protectedWritePending, false);
  assert.equal(metapi.protectedWriteVerified, false);
  assert.match(metapi.message, /import-test did not verify protected Meta API write/);
});

test('real probe can start non-Meta checks before the Meta API gate opens', async () => {
  const calls = [];
  let releaseMetapi;
  const metapiReady = new Promise((resolve) => {
    releaseMetapi = resolve;
  });
  const probePromise = runRealProbeWithGatedMetapi({
    misskey: {
      baseUrl: 'https://misskey.example',
      token: 'token',
      channels: [],
      probeStreaming: false,
    },
    match: {
      roomIds: [],
    },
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
      path: process.cwd(),
    },
  }, async () => {
    calls.push('metapi');
    return { name: 'metapi', ok: true };
  }, metapiReady, {
    fetch: async (url) => {
      if (String(url).endsWith('/api/i')) {
        calls.push('misskey');
        return new Response(JSON.stringify({ username: 'tester' }), { status: 200 });
      }
      if (String(url).endsWith('/responses')) {
        calls.push('validation');
        return new Response(JSON.stringify({ id: 'resp_1' }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.includes('misskey'), true);
  assert.equal(calls.includes('validation'), true);
  assert.equal(calls.includes('metapi'), false);

  releaseMetapi();
  const report = await probePromise;

  assert.equal(report.ok, true);
  assert.equal(calls.includes('metapi'), true);
  assert.equal(typeof report.checks.find((check) => check.name === 'metapi').metapiGateWaitMs, 'number');
});

test('real verification stop waits for exit after registering listener', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const signals = [];
  child.kill = (signal) => {
    signals.push(signal);
    assert.equal(child.listenerCount('exit'), 1);
    child.exitCode = 0;
    child.emit('exit', 0, null);
    return true;
  };

  await stopChild(child);

  assert.deepEqual(signals, ['SIGTERM']);
});

test('real verification stop does not escalate after observed SIGTERM exit', async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const signals = [];
  child.kill = (signal) => {
    signals.push(signal);
    if (signal === 'SIGTERM') {
      queueMicrotask(() => {
        child.signalCode = signal;
        child.emit('exit', null, signal);
      });
    }
    return true;
  };

  await stopChild(child);

  assert.deepEqual(signals, ['SIGTERM']);
});
