import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const OUTPUT_TAIL_LIMIT = 8000;

function parseArgs(argv) {
  const options = {
    configPath: 'config.local.json',
    scanLimit: 100,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--config') options.configPath = argv[++i] || options.configPath;
    else if (arg === '--scan-limit') options.scanLimit = Number(argv[++i] || options.scanLimit);
    else if (!arg.startsWith('--')) positional.push(arg);
  }
  if (positional[0]) options.configPath = positional[0];
  if (positional[1]) options.scanLimit = Number(positional[1]);
  if (!Number.isFinite(options.scanLimit) || options.scanLimit < 1) {
    throw new Error('--scan-limit must be at least 1');
  }
  options.scanLimit = Math.trunc(options.scanLimit);
  return options;
}

function printHelp() {
  console.log(`Usage:
  npm run verify:release-status -- [config.json] [scanLimit]
  node scripts/release-status.mjs [--config config.json] [--scan-limit n]

Checks:
  runs the non-real release gate
  runs the token-safe scan handoff input check
  runs the publish gate
  prints one token-safe JSON status report with the next release action`);
}

function appendTail(current, chunk) {
  const next = current + chunk;
  return next.length > OUTPUT_TAIL_LIMIT ? next.slice(next.length - OUTPUT_TAIL_LIMIT) : next;
}

function runStep(label, command, args) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: process.env,
      shell: false,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout = appendTail(stdout, String(chunk));
    });
    child.stderr.on('data', (chunk) => {
      stderr = appendTail(stderr, String(chunk));
    });
    child.once('exit', (code, signal) => {
      resolve({
        label,
        ok: code === 0,
        exitCode: code,
        signal: signal || null,
        durationMs: Math.max(0, Date.now() - startedAt),
        stdout,
        stderr,
      });
    });
    child.once('error', (error) => {
      resolve({
        label,
        ok: false,
        exitCode: null,
        signal: null,
        durationMs: Math.max(0, Date.now() - startedAt),
        stdout,
        stderr: appendTail(stderr, error?.message || String(error)),
      });
    });
  });
}

function parseLastJsonObject(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function summarizeFailure(step) {
  const text = `${step.stderr || ''}\n${step.stdout || ''}`.trim();
  if (!text) return null;
  const lines = text.split(/\r?\n/g).map((line) => line.trim()).filter(Boolean);
  return lines.slice(-3).join('\n') || null;
}

async function loadPackageVersion() {
  try {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

function buildDecision({ release, handoff, publish, version }) {
  if (!release.ok) {
    return {
      canRunStrictReal: false,
      canTag: false,
      canPublish: false,
      nextAction: 'fix the non-real release gate before spending real verification time',
    };
  }
  if (!handoff.readyForStrictScan) {
    return {
      canRunStrictReal: false,
      canTag: false,
      canPublish: false,
      nextAction: handoff.nextAction || 'make the scan handoff input ready before running strict real verification',
      actions: handoff.actions || [],
    };
  }
  if (!publish.ok && publish.missingVersionTag) {
    return {
      canRunStrictReal: true,
      canTag: false,
      canPublish: false,
      nextAction: `run npm run verify:release:real -- config.local.json 300000 5, then tag v${version} only after it passes`,
    };
  }
  if (!publish.ok) {
    return {
      canRunStrictReal: true,
      canTag: false,
      canPublish: false,
      nextAction: 'fix the publish gate after strict real verification is ready',
    };
  }
  return {
    canRunStrictReal: true,
    canTag: false,
    canPublish: true,
    nextAction: 'publish gate is ready; keep the strict real release evidence current before pushing',
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const version = await loadPackageVersion();
  const expectedTag = version ? `v${version}` : null;
  const releaseStep = await runStep('release', process.execPath, ['scripts/release-check.mjs']);
  const handoffStep = await runStep('scanHandoff', process.execPath, [
    'scripts/scan-handoff-check.mjs',
    options.configPath,
    String(options.scanLimit),
  ]);
  const publishStep = await runStep('publish', process.execPath, ['scripts/publish-check.mjs']);
  const handoffReport = parseLastJsonObject(handoffStep.stdout);
  const release = {
    ok: releaseStep.ok,
    exitCode: releaseStep.exitCode,
    durationMs: releaseStep.durationMs,
    failureSummary: releaseStep.ok ? null : summarizeFailure(releaseStep),
  };
  const handoff = {
    ok: handoffStep.ok,
    exitCode: handoffStep.exitCode,
    durationMs: handoffStep.durationMs,
    readyForStrictScan: Boolean(handoffReport?.readyForStrictScan),
    failureCode: handoffReport?.failure?.code || null,
    nextAction: handoffReport?.failure?.nextAction || null,
    actions: handoffReport?.failure?.actions || [],
    totals: handoffReport?.totals ? {
      roomsChecked: handoffReport.totals.roomsChecked,
      scanErrors: handoffReport.totals.scanErrors,
      fetched: handoffReport.totals.fetched,
      allowedSenderMessages: handoffReport.totals.allowedSenderMessages,
      matchedKeyLikeMessages: handoffReport.totals.matchedKeyLikeMessages,
      probeSeenInConfiguredRooms: handoffReport.totals.probeSeenInConfiguredRooms,
    } : null,
    timings: handoffReport?.timings || null,
    failureSummary: handoffStep.ok ? null : summarizeFailure(handoffStep),
  };
  const publishFailure = summarizeFailure(publishStep);
  const publish = {
    ok: publishStep.ok,
    exitCode: publishStep.exitCode,
    durationMs: publishStep.durationMs,
    missingVersionTag: Boolean(expectedTag && publishFailure?.includes(`HEAD is not tagged as ${expectedTag}`)),
    failureSummary: publishStep.ok ? null : publishFailure,
  };
  const decision = buildDecision({ release, handoff, publish, version: version || 'X.Y.Z' });
  const report = {
    ok: release.ok && handoff.readyForStrictScan && publish.ok,
    version,
    expectedTag,
    configPath: options.configPath,
    scanLimit: options.scanLimit,
    checks: {
      release,
      scanHandoff: handoff,
      publish,
    },
    decision,
  };

  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || String(error)}`);
  process.exit(1);
});
