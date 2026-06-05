import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import net from 'node:net';
import test from 'node:test';
import { makeTempDir } from '../test-support/tempDir.js';
import {
  createMetapiListenHint,
  recoverProbeMetapiFromImportTest,
  recoverProbeValidationFromImportTest,
  runRealProbeWithGatedMetapi,
  scanReportPassed,
  stopChild,
  waitForMetapi,
  waitForTcpListenHint,
} from '../scripts/real-verify-with-metapi.mjs';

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

test('real verification scan report must include requested real messages without scan errors', () => {
  assert.equal(scanReportPassed({ scanned: 5, counts: { unmatched: 5 } }, 5), true);
  assert.equal(scanReportPassed({ scanned: 1, counts: { scan_error: 1 } }, 5), false);
  assert.equal(scanReportPassed({ scanned: 4, counts: { unmatched: 4 } }, 5), false);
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
