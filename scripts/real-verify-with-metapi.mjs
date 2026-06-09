import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import { createAsyncQueue } from '../src/asyncQueue.js';
import { assertConfig, loadConfig } from '../src/config.js';
import { createKeyRegistry } from '../src/keyRegistry.js';
import { importConfiguredTestKey } from '../src/importTestKey.js';
import { scanConfiguredRooms } from '../src/misskeyChatHistory.js';
import { createMetapiPreflight } from '../src/metapiPreflight.js';
import { handleMisskeyEvent } from '../src/pipeline.js';
import { probeCodexAuth, probeMisskey, probeValidation } from '../src/realProbe.js';
import { assertHttpsOrLoopbackUrl } from '../src/safeUrl.js';
import { resolveValidationCredential } from '../src/codexValidationConfig.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HEALTH_BEFORE_LISTEN_MAX_POLL_MS = 1000;
const HEALTH_AFTER_LISTEN_POLL_MS = 50;
const TCP_LISTEN_POLL_MS = 100;
const REAL_VERIFY_METAPI_IMPORT_TIMEOUT_MS = 60000;

function parseArgs(argv) {
  const options = {
    configPath: 'config.local.json',
    metapiRepo: resolve(repoRoot, '..', 'metapi'),
    timeoutMs: 300000,
    scanLimit: 5,
    passes: 1,
    fullMetapi: false,
    subprocessChecks: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--metapi-repo') options.metapiRepo = resolve(argv[++i] || '');
    else if (arg === '--timeout-ms') options.timeoutMs = Number(argv[++i] || options.timeoutMs);
    else if (arg === '--scan-limit') options.scanLimit = Number(argv[++i] || options.scanLimit);
    else if (arg === '--passes') options.passes = Number(argv[++i] || options.passes);
    else if (arg === '--full-metapi') options.fullMetapi = true;
    else if (arg === '--subprocess-checks') options.subprocessChecks = true;
    else if (!arg.startsWith('--')) positional.push(arg);
  }
  if (positional[0]) options.configPath = positional[0];
  if (positional[1]) options.timeoutMs = Number(positional[1]);
  if (positional[2]) options.scanLimit = Number(positional[2]);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 10000) {
    throw new Error('--timeout-ms must be at least 10000');
  }
  if (!Number.isFinite(options.scanLimit) || options.scanLimit < 1) {
    throw new Error('--scan-limit must be at least 1');
  }
  if (!Number.isFinite(options.passes) || options.passes < 1) {
    throw new Error('--passes must be at least 1');
  }
  options.timeoutMs = Math.trunc(options.timeoutMs);
  options.scanLimit = Math.trunc(options.scanLimit);
  options.passes = Math.trunc(options.passes);
  return options;
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function createDeferred() {
  let resolveDeferred;
  let rejectDeferred;
  const promise = new Promise((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });
  return {
    promise,
    resolve: resolveDeferred,
    reject: rejectDeferred,
  };
}

async function getFreeLoopbackPort() {
  return await new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => {
        if (error) rejectPort(error);
        else if (port > 0) resolvePort(port);
        else rejectPort(new Error('system did not assign a loopback port'));
      });
    });
  });
}

export function createMetapiListenHint(child, options = {}) {
  let buffer = '';
  let settled = false;
  let stopped = false;
  let resolveHint;
  const now = options.now || Date.now;
  const parentStartedAt = options.parentStartedAt || now();
  const promise = new Promise((resolve) => {
    resolveHint = resolve;
  });
  const cleanup = () => {
    stopped = true;
    child.stdout?.off?.('data', onData);
    child.off?.('message', onMessage);
  };
  const finish = (hint) => {
    if (settled) return;
    settled = true;
    cleanup();
    const receivedMs = Math.max(0, now() - parentStartedAt);
    resolveHint({
      ...hint,
      receivedMs,
      lagMs: Math.max(0, receivedMs - Number(hint.elapsedMs || 0)),
    });
  };
  function onData(chunk) {
    buffer += String(chunk);
    const match = buffer.match(/\[minimal-metapi\] listen:end .+ \+(\d+)ms/);
    if (match) {
      finish({ readySource: 'stdout-listen', elapsedMs: Number(match[1]) });
    }
    if (buffer.length > 20000) buffer = buffer.slice(-10000);
  }
  function onMessage(message) {
    if (message?.type === 'listen' && Number.isFinite(message.elapsedMs)) {
      finish({ readySource: 'ipc-listen', elapsedMs: message.elapsedMs });
    }
  }
  child.stdout?.on?.('data', onData);
  child.on?.('message', onMessage);
  if (options.filePath) {
    void pollListenFile(options.filePath);
  }
  child.once('exit', cleanup);
  return { promise, stop: cleanup };

  async function pollListenFile(filePath) {
    while (!settled && !stopped && child.exitCode == null && child.signalCode == null) {
      try {
        const hint = JSON.parse(await readFile(filePath, 'utf8'));
        if (Number.isFinite(hint.elapsedMs)) {
          finish({ readySource: 'file-listen', elapsedMs: hint.elapsedMs });
          return;
        }
      } catch {
        // The child has not written the readiness file yet.
      }
      await sleep(50);
    }
  }
}

export function createMetapiRouteReadyHint(child, options = {}) {
  let buffer = '';
  let settled = false;
  let stopped = false;
  let resolveHint;
  let rejectHint;
  const now = options.now || Date.now;
  const parentStartedAt = options.parentStartedAt || now();
  const promise = new Promise((resolve, reject) => {
    resolveHint = resolve;
    rejectHint = reject;
  });
  const cleanup = () => {
    stopped = true;
    child.stdout?.off?.('data', onData);
    child.off?.('message', onMessage);
    child.off?.('exit', onExit);
  };
  const finish = (hint) => {
    if (settled) return;
    settled = true;
    cleanup();
    const receivedMs = Math.max(0, now() - parentStartedAt);
    resolveHint({
      ...hint,
      receivedMs,
      lagMs: Math.max(0, receivedMs - Number(hint.elapsedMs || 0)),
    });
  };
  function onData(chunk) {
    buffer += String(chunk);
    const match = buffer.match(/\[minimal-metapi\] routes:register:end \+(\d+)ms/);
    if (match) {
      finish({ readySource: 'stdout-routes-ready', elapsedMs: Number(match[1]) });
    }
    if (buffer.length > 20000) buffer = buffer.slice(-10000);
  }
  function onMessage(message) {
    if (message?.type === 'routes-ready' && Number.isFinite(message.elapsedMs)) {
      finish({ readySource: 'ipc-routes-ready', elapsedMs: message.elapsedMs });
    }
  }
  function onExit() {
    if (settled || stopped) return;
    settled = true;
    cleanup();
    rejectHint(new Error(`Meta API exited before route ready: exit=${child.exitCode} signal=${child.signalCode}`));
  }
  child.stdout?.on?.('data', onData);
  child.on?.('message', onMessage);
  child.once?.('exit', onExit);
  return { promise, stop: cleanup };
}

export function waitForTcpListenHint(baseUrl, child, options = {}) {
  const url = new URL(baseUrl);
  const host = url.hostname;
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const now = options.now || Date.now;
  const parentStartedAt = options.parentStartedAt || now();
  const sleepImpl = options.sleep || sleep;
  const connectTimeoutMs = Math.max(1, Number(options.connectTimeoutMs || 100));

  return (async () => {
    while (child.exitCode == null && child.signalCode == null) {
      if (await canConnect(host, port, connectTimeoutMs)) {
        const receivedMs = Math.max(0, now() - parentStartedAt);
        return {
          readySource: 'tcp-listen',
          elapsedMs: receivedMs,
          receivedMs,
        };
      }
      await sleepImpl(TCP_LISTEN_POLL_MS);
    }
    throw new Error(`Meta API exited before TCP listen hint: exit=${child.exitCode} signal=${child.signalCode}`);
  })();
}

function canConnect(host, port, timeoutMs) {
  return new Promise((resolveConnect) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveConnect(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    socket.once('connect', () => {
      clearTimeout(timer);
      finish(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      finish(false);
    });
    socket.once('timeout', () => {
      clearTimeout(timer);
      finish(false);
    });
  });
}

export async function waitForMetapi(baseUrl, child, timeoutMs, listenHintPromise, deps = {}) {
  const now = deps.now || Date.now;
  const startedAt = deps.parentStartedAt || now();
  const fetchImpl = deps.fetch || globalThis.fetch;
  const sleepImpl = deps.sleep || sleep;
  let attempts = 0;
  let listenHint = null;
  const hintPromise = listenHintPromise?.then((hint) => {
    listenHint = hint || null;
    return listenHint;
  });
  while (now() - startedAt < timeoutMs) {
    attempts += 1;
    const hadListenHint = Boolean(listenHint);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Meta API exited before health passed: exit=${child.exitCode} signal=${child.signalCode}`);
    }
    try {
      const remainingMs = Math.max(1, timeoutMs - (now() - startedAt));
      const attemptTimeout = Math.min(listenHint ? 2000 : 500, remainingMs);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error(`Meta API health probe timed out after ${attemptTimeout}ms`)), attemptTimeout);
      timer.unref?.();
      try {
        const response = await fetchImpl(`${baseUrl}/api/desktop/health`, { signal: controller.signal });
        const body = await response.json().catch(() => null);
        if (response.status === 200 && body?.ok === true) {
          const readyMs = now() - startedAt;
          return {
            attempts,
            readyMs,
            readySource: listenHint ? 'health-after-listen' : 'health',
            ...(listenHint ? { listenHintElapsedMs: listenHint.elapsedMs } : {}),
            ...(listenHint?.readySource ? { listenHintSource: listenHint.readySource } : {}),
            ...(listenHint?.receivedMs !== undefined ? { listenHintReceivedMs: listenHint.receivedMs } : {}),
            ...(listenHint?.lagMs !== undefined ? { listenHintLagMs: listenHint.lagMs } : {}),
            ...(listenHint ? { healthGapAfterListenMs: Math.max(0, readyMs - listenHint.elapsedMs) } : {}),
            healthPollDelayMs: listenHint ? HEALTH_AFTER_LISTEN_POLL_MS : undefined,
          };
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Service is still booting.
    }
    if (!hadListenHint && listenHint) continue;
    const delayMs = listenHint ? HEALTH_AFTER_LISTEN_POLL_MS : Math.min(HEALTH_BEFORE_LISTEN_MAX_POLL_MS, 100 + attempts * 100);
    if (!listenHint && hintPromise) {
      await Promise.race([sleepImpl(delayMs), hintPromise]);
    } else {
      await sleepImpl(delayMs);
    }
  }
  throw new Error(`Meta API did not become healthy within ${timeoutMs}ms`);
}

async function waitForRouteStart(child, healthPromise, listenHintPromise) {
  let onExit;
  const exitPromise = new Promise((_, reject) => {
    onExit = () => {
      reject(new Error(`Meta API exited before route start: exit=${child.exitCode} signal=${child.signalCode}`));
    };
    child.once('exit', onExit);
  });
  try {
    return await Promise.race([
      healthPromise.then((health) => ({
        readySource: health.readySource,
        healthVerified: true,
        attempts: health.attempts,
        ...(health.listenHintElapsedMs ? { listenHintElapsedMs: health.listenHintElapsedMs } : {}),
        ...(health.listenHintSource ? { listenHintSource: health.listenHintSource } : {}),
        ...(health.listenHintReceivedMs !== undefined ? { listenHintReceivedMs: health.listenHintReceivedMs } : {}),
        ...(health.listenHintLagMs !== undefined ? { listenHintLagMs: health.listenHintLagMs } : {}),
      })),
      listenHintPromise.then((hint) => ({
        readySource: hint.readySource,
        healthVerified: false,
        listenHintElapsedMs: hint.elapsedMs,
        listenHintSource: hint.readySource,
        listenHintReceivedMs: hint.receivedMs,
        listenHintLagMs: hint.lagMs,
      })),
      exitPromise,
    ]);
  } finally {
    if (onExit) child.off?.('exit', onExit);
  }
}

function parseStartupStages(stdout) {
  const stages = [];
  const pattern = /^\[minimal-metapi\] (.+) \+(\d+)ms$/;
  for (const line of String(stdout || '').split(/\r?\n/g)) {
    const match = line.match(pattern);
    if (!match) continue;
    stages.push({ stage: match[1], elapsedMs: Number(match[2]) });
  }
  return stages;
}

function runNode(args, env) {
  return new Promise((resolveRun) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env,
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('exit', (code, signal) => {
      resolveRun({ code, signal, stdout, stderr, durationMs: Math.max(0, Date.now() - startedAt) });
    });
    child.once('error', (error) => {
      resolveRun({ code: null, signal: null, stdout, stderr, error: error.message, durationMs: Math.max(0, Date.now() - startedAt) });
    });
  });
}

export function withTlsVerificationEnv(env) {
  const next = { ...env };
  if (next.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    delete next.NODE_TLS_REJECT_UNAUTHORIZED;
  }
  return next;
}

export function createMetapiChildEnv(env, {
  port,
  metapiDataDir,
  authToken,
  proxyToken,
  templateExists,
  listenHintPath,
}) {
  return {
    ...withTlsVerificationEnv(env),
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: metapiDataDir,
    AUTH_TOKEN: authToken,
    PROXY_TOKEN: proxyToken,
    METAPI_STARTUP_TIMING: '1',
    METAPI_REQUEST_LOGGER: '0',
    METAPI_DISABLE_BACKGROUND_SERVICES: '1',
    METAPI_DEFER_STARTUP_ROUTE_REBUILD: '1',
    METAPI_FAST_SMOKE_STARTUP: '1',
    BRIDGE_REAL_VERIFY_SKIP_MIGRATIONS: templateExists ? '1' : '0',
    BRIDGE_REAL_VERIFY_LISTEN_FILE: listenHintPath,
  };
}

async function fetchJsonWithTimeout(fetchImpl, url, init, timeoutMs, label) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 300) };
    }
    return { response, body };
  } finally {
    clearTimeout(timer);
  }
}

function shouldRetryProbeResponse(response) {
  return response.status === 408 || response.status === 429 || response.status >= 500;
}

async function fetchJsonWithRetry(fetchImpl, url, init, timeoutMs, retries, retryMs, label) {
  let lastResponse;
  let lastBody;
  let lastError;
  const attempts = Math.max(1, Math.trunc(Number(retries || 0)) + 1);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await fetchJsonWithTimeout(fetchImpl, url, init, timeoutMs, label);
      lastResponse = result.response;
      lastBody = result.body;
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

async function probeMetapiAfterRouteStart(config, fetchImpl, readyPromise) {
  const startedAt = Date.now();
  const ready = await readyPromise;
  const readinessWaitMs = Math.max(0, Date.now() - startedAt);
  const metapi = config.metapi || {};
  const baseUrl = new URL(metapi.baseUrl);
  const timeoutMs = metapi.probeTimeoutMs || metapi.timeoutMs || 15000;
  const protectedProbeRetries = metapi.probeRetries ?? 2;
  const listUrl = new URL('/api/downstream-keys', baseUrl);
  const downstreamStartedAt = Date.now();
  const listProbe = await fetchJsonWithRetry(
    fetchImpl || globalThis.fetch,
    listUrl,
    { headers: { authorization: `Bearer ${metapi.token}` } },
    timeoutMs,
    protectedProbeRetries,
    metapi.probeRetryMs ?? 500,
    'Meta API downstream key probe',
  );
  const downstreamProbeMs = Math.max(0, Date.now() - downstreamStartedAt);
  if (listProbe.error) throw listProbe.error;
  const { response, body } = listProbe;
  return {
    name: 'metapi',
    ok: response.ok && body.success !== false,
    baseUrl: String(baseUrl),
    ...(ready.healthVerified ? { healthStatus: 200 } : {}),
    ...(ready.attempts ? { attempts: ready.attempts } : {}),
    downstreamAttempts: listProbe.attempts,
    status: response.status,
    downstreamPath: listUrl.pathname,
    itemCount: Array.isArray(body.items) ? body.items.length : undefined,
    message: body.message || body.raw,
    readinessReused: true,
    readinessSource: ready.readySource,
    healthVerified: ready.healthVerified,
    readinessWaitMs,
    ...(ready.listenHintElapsedMs ? { readinessElapsedMs: ready.listenHintElapsedMs } : {}),
    downstreamProbeMs,
  };
}

export async function runRealProbeWithGatedMetapi(config, metapiPreflight, metapiReadyPromise, deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const WebSocketImpl = deps.WebSocketImpl || globalThis.WebSocket;
  const now = deps.now || Date.now;
  const startedAt = now();
  const checkFns = [
    ['misskey', () => probeMisskey(config, fetchImpl, { WebSocketImpl })],
    ['validation', () => probeValidation(config, fetchImpl)],
    ['metapi', async () => {
      const gateStartedAt = now();
      await metapiReadyPromise;
      const metapiGateWaitMs = Math.max(0, now() - gateStartedAt);
      const report = await metapiPreflight();
      return { ...report, metapiGateWaitMs };
    }],
    ['codexAuth', () => probeCodexAuth(config)],
  ];
  const checks = await Promise.all(checkFns.map(async ([name, check]) => {
    const checkStartedAt = now();
    try {
      return { ...await check(), durationMs: Math.max(0, now() - checkStartedAt) };
    } catch (error) {
      return {
        name,
        ok: false,
        message: error?.message || String(error),
        durationMs: Math.max(0, now() - checkStartedAt),
      };
    }
  }));
  return {
    ok: checks.every((check) => check.ok),
    durationMs: Math.max(0, now() - startedAt),
    checks,
  };
}

async function probeMetapiReadinessForImport(config, readyPromise) {
  const ready = await readyPromise;
  const metapi = config.metapi || {};
  const baseUrl = assertHttpsOrLoopbackUrl(metapi.baseUrl, 'metapi.baseUrl');
  return {
    name: 'metapi',
    ok: true,
    baseUrl: String(baseUrl),
    readinessReused: true,
    readinessSource: ready.readySource,
    healthVerified: Boolean(ready.healthVerified),
    ...(ready.healthVerified ? { healthStatus: 200 } : {}),
    ...(ready.attempts ? { healthAttempts: ready.attempts } : {}),
    ...(ready.listenHintElapsedMs ? { readinessElapsedMs: ready.listenHintElapsedMs } : {}),
    protectedReadSkipped: true,
    protectedWritePending: true,
    protectedWritePath: '/api/downstream-keys/import',
  };
}

export function recoverProbeMetapiFromImportTest(probeReport, importReport) {
  if (!probeReport?.checks) return probeReport;
  let changed = false;
  const imported = importReport?.imported;
  const protectedWriteVerified = Boolean(imported) && imported.success !== false;
  const checks = probeReport.checks.map((check) => {
    if (check.name !== 'metapi' || !check.protectedWritePending) return check;
    changed = true;
    if (!protectedWriteVerified) {
      return {
        ...check,
        ok: false,
        protectedWritePending: false,
        protectedWriteVerified: false,
        message: `import-test did not verify protected Meta API write: ${importReport?.message || importReport?.status || 'unknown failure'}`,
      };
    }
    return {
      ...check,
      ok: true,
      protectedWritePending: false,
      protectedWriteVerified: true,
      importAction: imported.action,
      importId: imported.id,
      importMs: importReport.timings?.importMs,
    };
  });
  if (!changed) return probeReport;
  return {
    ...probeReport,
    ok: checks.every((check) => check.ok),
    checks,
  };
}

async function withTemporaryEnv(env, action) {
  const previousEnv = {};
  for (const key of Object.keys(env)) {
    previousEnv[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return await action();
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function loadVerifiedConfig(configPath, env) {
  return await withTemporaryEnv(env, async () => {
    const config = await loadConfig(configPath);
    assertConfig(config);
    return config;
  });
}

export function resolveValidationKey(config, env = process.env) {
  return config.validation?.testKey || env.OPENAI_API_KEY;
}

export async function resolveRealValidationCredential(config, env = process.env, deps = {}) {
  return await (deps.resolveValidationCredential || resolveValidationCredential)(config, {
    ...deps,
    env,
  });
}

export function withValidationCredential(config, credential) {
  if (!credential?.ok) return config;
  const validation = {
    ...(config.validation || {}),
    ...(credential.validation || {}),
    testKey: credential.key,
  };
  if (credential.source === 'codex') validation.endpoint = 'responses';
  return {
    ...config,
    validation,
  };
}

export function withValidationCredentialEnv(env, credential) {
  if (!credential?.ok) return env;
  return {
    ...env,
    OPENAI_API_KEY: credential.key,
    ...(credential.validation?.baseUrl ? { VALIDATION_BASE_URL: credential.validation.baseUrl } : {}),
    ...(credential.source === 'codex' ? { VALIDATION_ENDPOINT: 'responses' } : {}),
    ...(credential.validation?.model ? { VALIDATION_MODEL: credential.validation.model } : {}),
  };
}

function cachedProbeValidation(probeReport, expectedKey) {
  const validation = probeReport.checks?.find((check) => check.name === 'validation');
  if (!expectedKey || !validation?.ok) return null;
  return {
    ok: true,
    status: validation.status,
    ...(validation.validationDurationMs !== undefined ? { durationMs: validation.validationDurationMs } : {}),
    ...(validation.validationAttempts !== undefined ? { attempts: validation.validationAttempts } : {}),
    ...(validation.requestId ? { requestId: validation.requestId } : {}),
    ...(validation.clientRequestId ? { clientRequestId: validation.clientRequestId } : {}),
    ...(validation.responseId ? { responseId: validation.responseId } : {}),
    ...(validation.validationRetryReports ? { retryReports: validation.validationRetryReports } : {}),
    reusedFromProbe: true,
  };
}

export function recoverProbeValidationFromImportTest(probeReport, importReport) {
  const validation = probeReport?.checks?.find((check) => check.name === 'validation');
  const importValidation = importReport?.validation;
  if (!validation || validation.ok || !importValidation?.ok) return probeReport;
  return {
    ...probeReport,
    ok: probeReport.checks.every((check) => check.name === 'validation' || check.ok),
    checks: probeReport.checks.map((check) => {
      if (check.name !== 'validation') return check;
      return {
        ...check,
        ok: true,
        status: importValidation.status,
        ...(importValidation.durationMs !== undefined ? { validationDurationMs: importValidation.durationMs } : {}),
        ...(importValidation.attempts !== undefined ? { validationAttempts: importValidation.attempts } : {}),
        ...(importValidation.requestId ? { requestId: importValidation.requestId } : {}),
        ...(importValidation.clientRequestId ? { clientRequestId: importValidation.clientRequestId } : {}),
        ...(importValidation.responseId ? { responseId: importValidation.responseId } : {}),
        ...(importValidation.retryReports ? { validationRetryReports: importValidation.retryReports } : {}),
        recoveredFromImportTest: true,
        previousMessage: check.message,
        message: undefined,
      };
    }),
  };
}

function withRealVerifyProbeDefaults(config) {
  const metapi = config.metapi || {};
  const validation = config.validation || {};
  return {
    ...config,
    validation: {
      ...validation,
      retries: validation.retries ?? 1,
      retryMs: validation.retryMs ?? 500,
    },
    metapi: {
      ...metapi,
      timeoutMs: Math.max(Number(metapi.timeoutMs || 0), REAL_VERIFY_METAPI_IMPORT_TIMEOUT_MS),
      probeTimeoutMs: metapi.probeTimeoutMs ?? Math.min(Math.max(1, Number(metapi.timeoutMs || 3000)), 3000),
      probeRetries: metapi.probeRetries ?? 12,
      probeRetryMs: metapi.probeRetryMs ?? 1000,
    },
  };
}

export function scanReportPassed(scanReport, expectedLimit) {
  const scanned = Number(scanReport?.scanned ?? 0);
  const expected = Math.max(1, Math.trunc(Number(expectedLimit || 1)));
  const scanErrors = Number(scanReport?.counts?.scan_error || 0);
  const imported = Number(scanReport?.counts?.imported || 0);
  return scanned >= expected && scanErrors === 0 && imported > 0;
}

export function scanReportFailureMessage(scanReport, expectedLimit) {
  if (scanReportPassed(scanReport, expectedLimit)) return '';
  const scanned = Number(scanReport?.scanned ?? 0);
  const expected = Math.max(1, Math.trunc(Number(expectedLimit || 1)));
  const scanErrors = Number(scanReport?.counts?.scan_error || 0);
  const imported = Number(scanReport?.counts?.imported || 0);
  if (scanned < expected) {
    return `real scan read ${scanned}/${expected} requested messages`;
  }
  if (scanErrors > 0) {
    return `real scan recorded ${scanErrors} scan_error result(s)`;
  }
  if (imported < 1) {
    const probe = scanReport?.handoff?.probe;
    if (probe?.configured && Number(probe.observed || 0) < 1) {
      return 'real scan did not observe the configured scan handoff probe';
    }
    if (probe?.configured) {
      return 'real scan observed the configured scan handoff probe but did not import it';
    }
    return 'real scan did not import any matched valid key';
  }
  return 'real scan did not complete successfully';
}

export function createScanHandoffProbe(config, env = process.env) {
  const probeKey = typeof config?.verification?.scanHandoffProbeKey === 'string'
    ? config.verification.scanHandoffProbeKey.trim()
    : '';
  if (!probeKey) return null;
  const validationKey = resolveValidationKey(config, env);
  if (!validationKey) return null;
  if (probeKey === validationKey) {
    throw new Error('verification.scanHandoffProbeKey must be a non-secret marker different from the validation credential');
  }
  let observed = 0;
  return {
    resolveExtractedKey: (key) => {
      if (key === probeKey) {
        observed += 1;
        return validationKey;
      }
      return key;
    },
    stats: () => ({
      configured: true,
      observed,
    }),
  };
}

async function runInProcessChecks(options, env, config, readyPromise = null, metapiReadyPromise = readyPromise) {
  return await withTemporaryEnv({
    METAPI_BASE_URL: env.METAPI_BASE_URL,
    METAPI_TOKEN: env.METAPI_TOKEN,
    NODE_TLS_REJECT_UNAUTHORIZED: env.NODE_TLS_REJECT_UNAUTHORIZED,
  }, async () => {
    const checkConfig = withRealVerifyProbeDefaults(config);
    const metapiPreflight = createMetapiPreflight(checkConfig, readyPromise ? {
      probeMetapi: async (probeConfig, fetchImpl) => {
        return probeMetapiAfterRouteStart(probeConfig, fetchImpl, readyPromise);
      },
    } : {});
    const gatedMetapiPreflight = async () => {
      if (metapiReadyPromise) await metapiReadyPromise;
      return await metapiPreflight();
    };
    const scanStartedAt = Date.now();
    const keyRegistry = createKeyRegistry(checkConfig.key?.dedupe || {});
    const eventQueue = createAsyncQueue(checkConfig.runtime?.eventQueue || {});
    const scanHandoffProbe = createScanHandoffProbe(checkConfig, env);
    const scanPromise = settlePromise((async () => {
      const results = await scanConfiguredRooms(checkConfig, (event) => eventQueue.add(() => handleMisskeyEvent(event, checkConfig, {
        keyRegistry,
        metapiPreflight: gatedMetapiPreflight,
        ...(scanHandoffProbe ? { resolveExtractedKey: scanHandoffProbe.resolveExtractedKey } : {}),
      })), {
        limit: options.scanLimit,
        onError: () => {},
      });
      return {
        results,
        actualDurationMs: Math.max(0, Date.now() - scanStartedAt),
      };
    })());
    const probeStartedAt = Date.now();
    const probeMetapi = readyPromise
      ? () => probeMetapiReadinessForImport(checkConfig, metapiReadyPromise || readyPromise)
      : metapiPreflight;
    const probeReport = readyPromise
      ? await runRealProbeWithGatedMetapi(checkConfig, probeMetapi, metapiReadyPromise || readyPromise)
      : await runRealProbeWithGatedMetapi(checkConfig, metapiPreflight, Promise.resolve());
    const validationFromProbe = cachedProbeValidation(probeReport, resolveValidationKey(checkConfig));
    if (metapiReadyPromise) await metapiReadyPromise;
    const importStartedAt = Date.now();
    const importConfig = {
      ...checkConfig,
      metapi: {
        ...checkConfig.metapi,
        preflightBeforeImport: false,
      },
    };
    const importReport = await importConfiguredTestKey(importConfig, {
      probeMetapi: metapiPreflight,
      ...(validationFromProbe ? { validateKey: async () => validationFromProbe } : {}),
    });
    const finalProbeReport = recoverProbeMetapiFromImportTest(
      recoverProbeValidationFromImportTest(probeReport, importReport),
      importReport,
    );
    const scanSettled = await scanPromise;
    if (scanSettled.error) throw scanSettled.error;
    const { results, actualDurationMs } = scanSettled.value;
    const counts = results.reduce((acc, item) => {
      acc[item.status] = (acc[item.status] || 0) + 1;
      return acc;
    }, {});
    const scanReport = {
      scanned: results.length,
      counts,
      handoff: {
        requiredStatus: 'imported',
        imported: Number(counts.imported || 0),
        passed: Number(counts.imported || 0) > 0,
        probe: scanHandoffProbe ? scanHandoffProbe.stats() : { configured: false, observed: 0 },
      },
      durationMs: Math.max(0, Date.now() - scanStartedAt),
      actualDurationMs,
      overlappedProbeImport: true,
      queue: eventQueue.stats(),
      metapiPreflight: metapiPreflight.stats(),
    };
    return {
      probe: {
        code: finalProbeReport.ok ? 0 : 1,
        durationMs: Math.max(0, Date.now() - probeStartedAt),
        report: finalProbeReport,
        stderr: '',
      },
      importTest: {
        code: importReport.ok ? 0 : 1,
        durationMs: Math.max(0, Date.now() - importStartedAt),
        report: importReport,
        stderr: '',
      },
      scan: {
        code: scanReportPassed(scanReport, options.scanLimit) ? 0 : 1,
        durationMs: scanReport.durationMs,
        report: scanReport,
        stderr: scanReportFailureMessage(scanReport, options.scanLimit),
      },
    };
  });
}

async function runSubprocessChecks(options, env) {
  const probePromise = runNode(['src/index.js', '--probe', options.configPath], env);
  const scanPromise = runNode(['src/index.js', '--scan-once', options.configPath, String(options.scanLimit)], env);
  const probe = await probePromise;
  const importTest = await runNode(['src/index.js', '--import-test-key', options.configPath], env);
  const scan = await scanPromise;
  const scanReport = parseLastJsonObject(scan.stdout);
  const scanPassed = scan.code === 0 && scanReportPassed(scanReport, options.scanLimit);
  const scanFailure = scanReportFailureMessage(scanReport, options.scanLimit);
  return {
    probe: { ...probe, report: parseLastJsonObject(probe.stdout), stderr: probe.stderr.trim() },
    importTest: { ...importTest, report: parseLastJsonObject(importTest.stdout), stderr: importTest.stderr.trim() },
    scan: { ...scan, code: scanPassed ? 0 : scan.code || 1, report: scanReport, stderr: scanPassed ? scan.stderr.trim() : [scan.stderr.trim(), scanFailure].filter(Boolean).join('\n') },
  };
}

function settlePromise(promise) {
  return promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
}

function parseLastJsonObject(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('command output did not contain JSON');
  }
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return Promise.race([
    new Promise((resolveExit) => child.once('exit', () => resolveExit(true))),
    sleep(timeoutMs).then(() => child.exitCode !== null || child.signalCode !== null),
  ]);
}

export async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exitedAfterTerm = waitForChildExit(child, 2000);
  child.kill('SIGTERM');
  const exited = await exitedAfterTerm;
  if (!exited) {
    const exitedAfterKill = waitForChildExit(child, 2000);
    child.kill('SIGKILL');
    await exitedAfterKill;
  }
}

async function writeMinimalMetapiServer(tempRoot, metapiRepo) {
  const childPath = resolve(tempRoot, 'minimal-metapi-server.mjs');
  const migrateUrl = pathToFileURL(resolve(metapiRepo, 'dist', 'server', 'db', 'migrate.js')).href;
  const routeUrl = pathToFileURL(resolve(metapiRepo, 'dist', 'server', 'routes', 'api', 'downstreamApiKeys.js')).href;
  await writeFile(childPath, `import { createServer } from 'node:http';
import { writeFile as writeFileAsync } from 'node:fs/promises';

const startedAt = Date.now();
function stage(name) {
  const elapsedMs = Date.now() - startedAt;
  console.log(\`[minimal-metapi] \${name} +\${elapsedMs}ms\`);
  return elapsedMs;
}
const port = Number(process.env.PORT || 0);
const host = process.env.HOST || '127.0.0.1';
const authToken = process.env.AUTH_TOKEN || '';
if (!port) throw new Error('PORT is required');
if (!authToken) throw new Error('AUTH_TOKEN is required');

stage('migrate:start');
if (process.env.BRIDGE_REAL_VERIFY_SKIP_MIGRATIONS === '1') {
  stage('migrate:skipped');
} else {
  const { runSqliteMigrations } = await import(${JSON.stringify(migrateUrl)});
  runSqliteMigrations();
}
stage('migrate:end');

function compileRoute(pattern) {
  const parts = pattern.split('/').filter(Boolean);
  return (pathname) => {
    const actual = pathname.split('/').filter(Boolean);
    if (actual.length !== parts.length) return null;
    const params = {};
    for (let i = 0; i < parts.length; i += 1) {
      const expected = parts[i];
      const value = actual[i];
      if (expected.startsWith(':')) {
        params[expected.slice(1)] = decodeURIComponent(value);
      } else if (expected !== value) {
        return null;
      }
    }
    return params;
  };
}

function createRouteAdapter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    routes.push({ method, pattern, match: compileRoute(pattern), handler });
  };
  return {
    routes,
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    put: (pattern, handler) => add('PUT', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),
    register: async (plugin) => {
      await plugin({
        get: (pattern, handler) => add('GET', pattern, handler),
        post: (pattern, handler) => add('POST', pattern, handler),
        put: (pattern, handler) => add('PUT', pattern, handler),
        delete: (pattern, handler) => add('DELETE', pattern, handler),
      });
    },
  };
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Object.assign(new Error('request body too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return undefined;
  return JSON.parse(text);
}

function sendJson(res, statusCode, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload ?? null);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function createReply(res) {
  return {
    statusCode: 200,
    code(value) {
      this.statusCode = value;
      return this;
    },
    send(payload) {
      sendJson(res, this.statusCode, payload);
    },
  };
}

let closing = false;
let routesReady = false;
const app = createRouteAdapter();
stage('http-adapter:created');
const server = createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', \`http://\${host}:\${port}\`);
    if (req.method === 'GET' && parsedUrl.pathname === '/api/desktop/health') {
      sendJson(res, 200, { ok: true, routesReady });
      return;
    }
    const authorization = req.headers.authorization || '';
    if (authorization !== \`Bearer \${authToken}\`) {
      sendJson(res, 401, { success: false, message: 'Unauthorized' });
      return;
    }
    if (!routesReady) {
      sendJson(res, 503, { success: false, message: 'Meta API route is still starting' });
      return;
    }
    const route = app.routes.find((item) => item.method === req.method && item.match(parsedUrl.pathname));
    if (!route) {
      sendJson(res, 404, { success: false, message: 'Not found' });
      return;
    }
    const request = {
      url: req.url || '/',
      headers: req.headers,
      query: Object.fromEntries(parsedUrl.searchParams.entries()),
      params: route.match(parsedUrl.pathname) || {},
      body: ['POST', 'PUT', 'PATCH'].includes(req.method || '') ? await readJsonBody(req) : undefined,
    };
    const reply = createReply(res);
    const result = await route.handler(request, reply);
    if (!res.writableEnded) sendJson(res, reply.statusCode, result);
  } catch (error) {
    sendJson(res, error?.statusCode || 500, { success: false, message: error?.message || 'Internal error' });
  }
});

async function shutdown() {
  if (closing) return;
  closing = true;
  await new Promise((resolve) => server.close(() => resolve())).catch(() => undefined);
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

stage('listen:start');
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, resolve);
});
const listenElapsedMs = Date.now() - startedAt;
if (process.env.BRIDGE_REAL_VERIFY_LISTEN_FILE) {
  await writeFileAsync(process.env.BRIDGE_REAL_VERIFY_LISTEN_FILE, JSON.stringify({
    readySource: 'file-listen',
    elapsedMs: listenElapsedMs
  }), 'utf8');
}
process.send?.({ type: 'listen', elapsedMs: listenElapsedMs });
stage(\`listen:end \${host}:\${port}\`);
stage('routes:import:start');
const { downstreamApiKeysRoutes } = await import(${JSON.stringify(routeUrl)});
stage('routes:import:end');
stage('routes:register:start');
await app.register(downstreamApiKeysRoutes);
routesReady = true;
const routeReadyElapsedMs = stage('routes:register:end');
process.send?.({ type: 'routes-ready', elapsedMs: routeReadyElapsedMs });
`, 'utf8');
  return childPath;
}

export async function main(deps = {}) {
  const startedAt = Date.now();
  const options = parseArgs(deps.argv || process.argv.slice(2));
  const getPort = deps.getFreeLoopbackPort || getFreeLoopbackPort;
  const fileExists = deps.existsSync || existsSync;

  const port = await getPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const authToken = `bridge-real-verify-${process.pid}-${Date.now()}`;
  const proxyToken = `bridge-real-proxy-${process.pid}-${Date.now()}`;
  const env = withTlsVerificationEnv({
    ...process.env,
    METAPI_BASE_URL: baseUrl,
    METAPI_TOKEN: authToken,
    METAPI_PROBE_TIMEOUT_MS: process.env.METAPI_PROBE_TIMEOUT_MS || '3000',
    METAPI_PROBE_RETRIES: process.env.METAPI_PROBE_RETRIES || '12',
    METAPI_PROBE_RETRY_MS: process.env.METAPI_PROBE_RETRY_MS || '1000',
  });
  const verifiedConfig = await loadVerifiedConfig(options.configPath, {
    METAPI_BASE_URL: baseUrl,
    METAPI_TOKEN: authToken,
  });
  const credential = await resolveRealValidationCredential(verifiedConfig, env, deps);
  if (!credential.ok) {
    throw new Error(credential.message || 'OPENAI_API_KEY, validation.testKey, or Codex auth.json is required for real verification');
  }
  const checkConfig = withValidationCredential(verifiedConfig, credential);
  const checkEnv = withValidationCredentialEnv(env, credential);

  const serverEntry = resolve(options.metapiRepo, 'dist', 'server', 'index.js');
  const migrateEntry = resolve(options.metapiRepo, 'dist', 'server', 'db', 'migrate.js');
  const downstreamRouteEntry = resolve(options.metapiRepo, 'dist', 'server', 'routes', 'api', 'downstreamApiKeys.js');
  const webIndex = resolve(options.metapiRepo, 'dist', 'web', 'index.html');
  if (!fileExists(serverEntry)) throw new Error(`${serverEntry} is missing; build Meta API first`);
  if (!fileExists(migrateEntry)) throw new Error(`${migrateEntry} is missing; build Meta API server first`);
  if (!fileExists(downstreamRouteEntry)) throw new Error(`${downstreamRouteEntry} is missing; build Meta API server first`);
  if (options.fullMetapi && !fileExists(webIndex)) throw new Error(`${webIndex} is missing; build Meta API web first`);

  const tempParent = resolve(repoRoot, '.tmp', 'real-verify-runs');
  await mkdir(tempParent, { recursive: true });
  const tempRoot = await mkdtemp(resolve(tempParent, 'misskey-key-bridge-real-'));
  const metapiDataDir = resolve(tempRoot, 'metapi-data');
  const metapiDbPath = resolve(metapiDataDir, 'hub.db');
  const cacheDir = resolve(repoRoot, '.real-verify');
  const templateDbPath = resolve(cacheDir, 'metapi-empty-template.sqlite');
  const stdoutPath = resolve(tempRoot, 'metapi.out.log');
  const stderrPath = resolve(tempRoot, 'metapi.err.log');
  const listenHintPath = resolve(tempRoot, 'metapi.listen.json');

  await mkdir(metapiDataDir, { recursive: true });
  const templateExists = existsSync(templateDbPath);
  if (templateExists) {
    await copyFile(templateDbPath, metapiDbPath);
  }

  const minimalServerEntry = options.fullMetapi ? null : await writeMinimalMetapiServer(tempRoot, options.metapiRepo);
  const metapiSpawnedAt = Date.now();
  const metapi = spawn(process.execPath, [options.fullMetapi ? serverEntry : minimalServerEntry], {
    cwd: options.metapiRepo,
    env: createMetapiChildEnv(env, {
      port,
      metapiDataDir,
      authToken,
      proxyToken,
      templateExists,
      listenHintPath,
    }),
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  let metapiStdout = '';
  metapi.stdout.on('data', (chunk) => {
    metapiStdout += chunk;
  });
  metapi.stdout.pipe(createWriteStream(stdoutPath, { flags: 'a' }));
  metapi.stderr.pipe(createWriteStream(stderrPath, { flags: 'a' }));
  const listenHint = createMetapiListenHint(metapi, { filePath: listenHintPath, parentStartedAt: metapiSpawnedAt });
  const routeReadyHint = options.fullMetapi ? null : createMetapiRouteReadyHint(metapi, { parentStartedAt: metapiSpawnedAt });
  const tcpListenHintPromise = waitForTcpListenHint(baseUrl, metapi, { parentStartedAt: metapiSpawnedAt });
  const firstListenHintPromise = Promise.any([
    listenHint.promise,
    tcpListenHintPromise,
  ]);
  const templateReady = createDeferred();
  templateReady.promise.catch(() => undefined);

  async function collectPassReport(pass, checksSource) {
    const passStartedAt = Date.now();
    const checks = await checksSource;
    if (checks.error) throw checks.error;
    const checkResults = checks.value || checks;
    const { probe, importTest, scan } = checkResults;
    return {
      pass,
      ok: probe.code === 0 && importTest.code === 0 && scan.code === 0,
      commands: {
        probe: { exitCode: probe.code, durationMs: probe.durationMs, report: probe.report, stderr: probe.stderr },
        importTest: { exitCode: importTest.code, durationMs: importTest.durationMs, report: importTest.report, stderr: importTest.stderr },
        scan: { exitCode: scan.code, durationMs: scan.durationMs, report: scan.report, stderr: scan.stderr },
      },
      durationMs: Math.max(0, Date.now() - passStartedAt),
    };
  }

  try {
    const healthPromise = waitForMetapi(baseUrl, metapi, options.timeoutMs, firstListenHintPromise, { parentStartedAt: metapiSpawnedAt }).catch((error) => {
      throw new Error(`${error?.message || String(error)}; pid=${metapi.pid}; port=${port}; stdout=${stdoutPath}; stderr=${stderrPath}`);
    });
    const routeStartPromise = options.fullMetapi
      ? waitForRouteStart(metapi, healthPromise, firstListenHintPromise)
      : routeReadyHint.promise;
    const checksCanOverlapStartup = !options.subprocessChecks;
    const metapiReadyPromise = templateExists ? routeStartPromise : templateReady.promise;
    let checksPromise = checksCanOverlapStartup ? settlePromise(runInProcessChecks(options, checkEnv, checkConfig, routeStartPromise, metapiReadyPromise)) : null;
    const health = await healthPromise;
    if (!existsSync(templateDbPath) && existsSync(metapiDbPath)) {
      await mkdir(cacheDir, { recursive: true });
      await copyFile(metapiDbPath, templateDbPath);
    }
    templateReady.resolve();
    if (!checksPromise && !options.subprocessChecks) {
      checksPromise = settlePromise(runInProcessChecks(options, checkEnv, checkConfig, null, Promise.resolve()));
    }
    const passReports = [];
    const firstChecks = options.subprocessChecks ? runSubprocessChecks(options, checkEnv) : checksPromise;
    passReports.push(await collectPassReport(1, firstChecks));
    for (let pass = 2; pass <= options.passes && passReports.every((item) => item.ok); pass += 1) {
      const checksSource = options.subprocessChecks
        ? runSubprocessChecks(options, checkEnv)
        : settlePromise(runInProcessChecks(options, checkEnv, checkConfig, routeStartPromise, metapiReadyPromise));
      passReports.push(await collectPassReport(pass, checksSource));
    }

    const metapiReport = {
      mode: options.fullMetapi ? 'full' : 'minimal-downstream-key',
      baseUrl,
      healthReadyMs: health.readyMs,
      healthAttempts: health.attempts,
      readySource: health.readySource,
      ...(health.listenHintElapsedMs ? { listenHintElapsedMs: health.listenHintElapsedMs } : {}),
      ...(health.listenHintSource ? { listenHintSource: health.listenHintSource } : {}),
      ...(health.listenHintReceivedMs !== undefined ? { listenHintReceivedMs: health.listenHintReceivedMs } : {}),
      ...(health.listenHintLagMs !== undefined ? { listenHintLagMs: health.listenHintLagMs } : {}),
      ...(health.healthGapAfterListenMs !== undefined ? { healthGapAfterListenMs: health.healthGapAfterListenMs } : {}),
      ...(health.healthPollDelayMs !== undefined ? { healthPollDelayMs: health.healthPollDelayMs } : {}),
      checksOverlappedStartup: checksCanOverlapStartup,
      checksOverlappedScan: true,
      templateCacheHit: templateExists,
      metapiChecksWaitedForTemplate: !templateExists && !options.subprocessChecks,
      tempRoot,
      startupStages: parseStartupStages(metapiStdout),
      stdoutPath,
      stderrPath,
    };
    const commonReport = {
      ok: passReports.length === options.passes && passReports.every((item) => item.ok),
      metapi: {
        ...metapiReport,
        ...(options.passes > 1 ? {
          passesRequested: options.passes,
          passesCompleted: passReports.length,
        } : {}),
      },
      checkMode: options.subprocessChecks ? 'subprocess' : 'in-process',
      durationMs: Math.max(0, Date.now() - startedAt),
    };
    const report = options.passes === 1
      ? {
        ...commonReport,
        commands: passReports[0].commands,
      }
      : {
        ...commonReport,
        passes: passReports,
      };
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    templateReady.reject(new Error('Meta API verification stopped before template became ready'));
    listenHint.stop();
    routeReadyHint?.stop();
    await stopChild(metapi);
    await rm(resolve(tempRoot, 'metapi-data'), { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`fatal: ${error?.message || String(error)}`);
    process.exit(1);
  });
}
