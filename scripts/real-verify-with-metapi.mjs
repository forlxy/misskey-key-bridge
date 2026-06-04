import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const options = {
    configPath: 'config.local.json',
    metapiRepo: resolve(repoRoot, '..', 'metapi'),
    timeoutMs: 180000,
    scanLimit: 5,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--metapi-repo') options.metapiRepo = resolve(argv[++i] || '');
    else if (arg === '--timeout-ms') options.timeoutMs = Number(argv[++i] || options.timeoutMs);
    else if (arg === '--scan-limit') options.scanLimit = Number(argv[++i] || options.scanLimit);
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
  return options;
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function getFreeLoopbackPort() {
  for (let port = 49100; port <= 49999; port += 1) {
    const available = await new Promise((resolveAvailable) => {
      const server = net.createServer();
      server.once('error', () => resolveAvailable(false));
      server.listen(port, '127.0.0.1', () => {
        server.close(() => resolveAvailable(true));
      });
    });
    if (available) return port;
  }
  throw new Error('no free loopback port found in 49100-49999');
}

async function waitForMetapi(baseUrl, child, timeoutMs) {
  const startedAt = Date.now();
  let attempts = 0;
  while (Date.now() - startedAt < timeoutMs) {
    attempts += 1;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Meta API exited before health passed: exit=${child.exitCode} signal=${child.signalCode}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/desktop/health`);
      const body = await response.json().catch(() => null);
      if (response.status === 200 && body?.ok === true) {
        return { attempts, readyMs: Date.now() - startedAt };
      }
    } catch {
      // Service is still booting.
    }
    await sleep(Math.min(1000, 100 + attempts * 100));
  }
  throw new Error(`Meta API did not become healthy within ${timeoutMs}ms`);
}

function runNode(args, env) {
  return new Promise((resolveRun) => {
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
      resolveRun({ code, signal, stdout, stderr });
    });
    child.once('error', (error) => {
      resolveRun({ code: null, signal: null, stdout, stderr, error: error.message });
    });
  });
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

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const exited = await Promise.race([
    new Promise((resolveExit) => child.once('exit', () => resolveExit(true))),
    sleep(10000).then(() => false),
  ]);
  if (!exited) {
    child.kill('SIGKILL');
    await new Promise((resolveExit) => child.once('exit', resolveExit));
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required for real verification');
  }

  const serverEntry = resolve(options.metapiRepo, 'dist', 'server', 'index.js');
  const webIndex = resolve(options.metapiRepo, 'dist', 'web', 'index.html');
  if (!existsSync(serverEntry)) throw new Error(`${serverEntry} is missing; build Meta API first`);
  if (!existsSync(webIndex)) throw new Error(`${webIndex} is missing; build Meta API web first`);

  const port = await getFreeLoopbackPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tempRoot = await mkdtemp(resolve(tmpdir(), 'misskey-key-bridge-real-'));
  const metapiDataDir = resolve(tempRoot, 'metapi-data');
  const stdoutPath = resolve(tempRoot, 'metapi.out.log');
  const stderrPath = resolve(tempRoot, 'metapi.err.log');
  const authToken = `bridge-real-verify-${process.pid}-${Date.now()}`;
  const proxyToken = `bridge-real-proxy-${process.pid}-${Date.now()}`;

  const metapi = spawn(process.execPath, [serverEntry], {
    cwd: options.metapiRepo,
    env: {
      ...process.env,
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
    },
    shell: false,
    windowsHide: true,
  });
  metapi.stdout.pipe(createWriteStream(stdoutPath, { flags: 'a' }));
  metapi.stderr.pipe(createWriteStream(stderrPath, { flags: 'a' }));

  const env = {
    ...process.env,
    METAPI_BASE_URL: baseUrl,
    METAPI_TOKEN: authToken,
  };

  try {
    let health;
    try {
      health = await waitForMetapi(baseUrl, metapi, options.timeoutMs);
    } catch (error) {
      throw new Error(`${error?.message || String(error)}; pid=${metapi.pid}; port=${port}; stdout=${stdoutPath}; stderr=${stderrPath}`);
    }
    const probe = await runNode(['src/index.js', '--probe', options.configPath], env);
    const importTest = await runNode(['src/index.js', '--import-test-key', options.configPath], env);
    const scan = await runNode(['src/index.js', '--scan-once', options.configPath, String(options.scanLimit)], env);

    const report = {
      ok: probe.code === 0 && importTest.code === 0 && scan.code === 0,
      metapi: {
        baseUrl,
        healthReadyMs: health.readyMs,
        healthAttempts: health.attempts,
        stdoutPath,
        stderrPath,
      },
      commands: {
        probe: { exitCode: probe.code, report: parseLastJsonObject(probe.stdout), stderr: probe.stderr.trim() },
        importTest: { exitCode: importTest.code, report: parseLastJsonObject(importTest.stdout), stderr: importTest.stderr.trim() },
        scan: { exitCode: scan.code, report: parseLastJsonObject(scan.stdout), stderr: scan.stderr.trim() },
      },
    };
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    await stopChild(metapi);
    await rm(resolve(tempRoot, 'metapi-data'), { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || String(error)}`);
  process.exit(1);
});
