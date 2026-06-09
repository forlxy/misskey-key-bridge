import { assertConfig, loadConfig } from '../src/config.js';
import {
  buildScanHandoffReport,
  scanHandoffFailureMessage,
  scanHandoffReportPassed,
} from '../src/scanHandoffCheck.js';

function parseArgs(argv) {
  const options = {
    configPath: 'config.local.json',
    limit: 100,
    wait: false,
    waitTimeoutMs: 300000,
    pollIntervalMs: 10000,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--config') options.configPath = argv[++i] || options.configPath;
    else if (arg === '--limit') options.limit = Number(argv[++i] || options.limit);
    else if (arg === '--wait') options.wait = true;
    else if (arg === '--wait-timeout-ms') options.waitTimeoutMs = Number(argv[++i] || options.waitTimeoutMs);
    else if (arg === '--poll-interval-ms') options.pollIntervalMs = Number(argv[++i] || options.pollIntervalMs);
    else if (!arg.startsWith('--')) positional.push(arg);
  }
  if (positional[0]) options.configPath = positional[0];
  if (positional[1]) options.limit = Number(positional[1]);
  if (options.wait && positional[2]) options.waitTimeoutMs = Number(positional[2]);
  if (options.wait && positional[3]) options.pollIntervalMs = Number(positional[3]);
  if (!Number.isFinite(options.limit) || options.limit < 1) {
    throw new Error('--limit must be at least 1');
  }
  if (!Number.isFinite(options.waitTimeoutMs) || options.waitTimeoutMs < 1) {
    throw new Error('--wait-timeout-ms must be at least 1');
  }
  if (!Number.isFinite(options.pollIntervalMs) || options.pollIntervalMs < 1) {
    throw new Error('--poll-interval-ms must be at least 1');
  }
  options.waitTimeoutMs = Math.trunc(options.waitTimeoutMs);
  options.pollIntervalMs = Math.trunc(options.pollIntervalMs);
  return options;
}

function printHelp() {
  console.log(`Usage:
  npm run verify:scan-handoff -- [config.json] [limit]
  npm run verify:scan-handoff:wait -- [config.json] [limit] [timeoutMs] [pollIntervalMs]
  node scripts/scan-handoff-check.mjs [--config config.json] [--limit n] [--wait] [--wait-timeout-ms ms] [--poll-interval-ms ms]

Checks:
  reads recent configured-room history without printing message content, tokens, keys, room ids, or message ids
  caps the per-room history limit at 100 and reports whether the requested limit was capped
  reports whether current sender/content/room rules have a key-like scan input ready for strict real verification
  when verification.scanHandoffProbeKey is configured, requires that public probe to be observed under the current rules
  with --wait, repeats the same token-safe check until readyForStrictScan=true or the timeout expires`);
}

function removeDisabledTlsVerification(env = process.env) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    return true;
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function buildReport(config, options, tlsVerificationDisabledEnvRemoved, waitSummary = null) {
  const report = await buildScanHandoffReport(config, { limit: options.limit });
  report.environment = { tlsVerificationDisabledEnvRemoved };
  if (waitSummary) report.wait = waitSummary;
  return report;
}

async function waitForReadyReport(config, options, tlsVerificationDisabledEnvRemoved) {
  const startedAt = Date.now();
  const deadline = startedAt + options.waitTimeoutMs;
  let attempts = 0;
  let report;

  do {
    attempts += 1;
    report = await buildReport(config, options, tlsVerificationDisabledEnvRemoved);
    if (scanHandoffReportPassed(report)) break;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(options.pollIntervalMs, remainingMs));
  } while (Date.now() < deadline);

  report.wait = {
    enabled: true,
    attempts,
    timeoutMs: options.waitTimeoutMs,
    pollIntervalMs: options.pollIntervalMs,
    timedOut: !scanHandoffReportPassed(report),
    elapsedMs: Math.max(0, Date.now() - startedAt),
    finalReadyForStrictScan: scanHandoffReportPassed(report),
    lastFailureCode: report.failure?.code || null,
    lastFailureMessage: report.failure?.message || null,
    lastNextAction: report.failure?.nextAction || null,
  };
  return report;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const tlsVerificationDisabledEnvRemoved = removeDisabledTlsVerification();
  const config = await loadConfig(options.configPath);
  assertConfig(config);
  const report = options.wait
    ? await waitForReadyReport(config, options, tlsVerificationDisabledEnvRemoved)
    : await buildReport(config, options, tlsVerificationDisabledEnvRemoved);
  console.log(JSON.stringify(report, null, 2));
  if (!scanHandoffReportPassed(report)) {
    console.error(`scan-handoff-check: ${scanHandoffFailureMessage(report)}`);
    if (report.failure?.nextAction) {
      console.error(`scan-handoff-check: next action: ${report.failure.nextAction}`);
    }
    for (const action of report.failure?.actions || []) {
      console.error(`scan-handoff-check: action: ${action}`);
    }
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`fatal: ${error?.message || error}`);
  process.exitCode = 1;
});
