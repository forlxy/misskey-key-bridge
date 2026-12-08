import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

function parseArgs(argv) {
  const options = {
    real: false,
    configPath: 'config.local.json',
    timeoutMs: 300000,
    scanLimit: 5,
    realPasses: 3,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--real') options.real = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--config') options.configPath = argv[++i] || options.configPath;
    else if (arg === '--timeout-ms') options.timeoutMs = Number(argv[++i] || options.timeoutMs);
    else if (arg === '--scan-limit') options.scanLimit = Number(argv[++i] || options.scanLimit);
    else if (arg === '--real-passes') options.realPasses = Number(argv[++i] || options.realPasses);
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
  if (!Number.isFinite(options.realPasses) || options.realPasses < 1) {
    throw new Error('--real-passes must be at least 1');
  }
  options.timeoutMs = Math.trunc(options.timeoutMs);
  options.scanLimit = Math.trunc(options.scanLimit);
  options.realPasses = Math.trunc(options.realPasses);
  return options;
}

function runStep(label, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`release-check: ${label}`);
    const child = spawn(command, args, {
      cwd: options.cwd || process.cwd(),
      env: options.env || process.env,
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} failed: exit=${code} signal=${signal || 'none'}`));
      }
    });
    child.once('error', reject);
  });
}

async function gitPushRemoteStatus() {
  return await new Promise((resolve) => {
    const child = spawn('git', ['remote', '-v'], {
      cwd: process.cwd(),
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.once('exit', () => {
      resolve(stdout.trim());
    });
    child.once('error', () => {
      resolve('');
    });
  });
}

function printHelp() {
  console.log(`Usage:
  npm run verify:release
  npm run verify:release:real -- [config.json] [timeoutMs] [scanLimit]
  node scripts/release-check.mjs [--real] [--config config.json] [--timeout-ms ms] [--scan-limit n]
  node scripts/release-check.mjs --real --real-passes 3 [config.json] [timeoutMs] [scanLimit]

Checks:
  node --check scripts/release-check.mjs
  node --check scripts/scan-handoff-check.mjs
  node --check scripts/release-status.mjs
  node --check scripts/real-verify-with-metapi.mjs
  node --check scripts/publish-check.mjs
  npm test
  git diff --check
  git diff --cached --check
  optional real verification, three consecutive passes by default with --real, each with a scan-path import under one temporary Meta API child
  real mode runs a token-safe scan handoff input check after release checks and before real verification
  optional wait-for-handoff loop through npm run verify:scan-handoff:wait
  public scan handoff probe support through verification.scanHandoffProbeKey
  push remote presence report`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const testTmpDir = resolve(process.cwd(), '.tmp', 'release-check');

  await runStep('release script syntax', process.execPath, ['--check', 'scripts/release-check.mjs']);
  await runStep('scan handoff script syntax', process.execPath, ['--check', 'scripts/scan-handoff-check.mjs']);
  await runStep('release status script syntax', process.execPath, ['--check', 'scripts/release-status.mjs']);
  await runStep('real verification script syntax', process.execPath, ['--check', 'scripts/real-verify-with-metapi.mjs']);
  await runStep('publish script syntax', process.execPath, ['--check', 'scripts/publish-check.mjs']);
  await runStep('private publish script syntax', process.execPath, ['--check', 'scripts/publish-private.mjs']);
  await rm(testTmpDir, { recursive: true, force: true });
  await mkdir(testTmpDir, { recursive: true });
  await runStep('unit tests', process.execPath, ['--test'], {
    env: {
      ...process.env,
      OPENAI_API_KEY: '',
      TEMP: testTmpDir,
      TMP: testTmpDir,
      TMPDIR: testTmpDir,
    },
  });

  if (options.real) {
    await runStep('scan handoff input check', process.execPath, [
      'scripts/scan-handoff-check.mjs',
      options.configPath,
      String(options.scanLimit),
    ]);
    await runStep(`real verification ${options.realPasses} pass(es)`, process.execPath, [
      'scripts/real-verify-with-metapi.mjs',
      options.configPath,
      String(options.timeoutMs),
      String(options.scanLimit),
      '--passes',
      String(options.realPasses),
    ]);
  }

  await runStep('diff whitespace check', 'git', ['diff', '--check']);
  await runStep('staged diff whitespace check', 'git', ['diff', '--cached', '--check']);

  const remotes = await gitPushRemoteStatus();
  const pushRemotes = remotes
    .split(/\r?\n/g)
    .filter((line) => /\(push\)$/.test(line));
  if (pushRemotes.length > 0) {
    console.log(`release-check: git push remotes available\n${pushRemotes.join('\n')}`);
  } else {
    console.log('release-check: no git push remote configured; push is not available from this checkout');
  }
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || String(error)}`);
  process.exit(1);
});
