import { assertConfig, loadConfig } from './config.js';
import { MisskeyStream } from './misskeyStream.js';
import { handleMisskeyEvent } from './pipeline.js';
import { runRealProbe } from './realProbe.js';
import { createKeyRegistry } from './keyRegistry.js';
import { createAsyncQueue } from './asyncQueue.js';
import { scanConfiguredRooms } from './misskeyChatHistory.js';
import { CLI_HELP, parseCliArgs } from './cliArgs.js';
import { importConfiguredTestKey } from './importTestKey.js';
import { createMetapiPreflight } from './metapiPreflight.js';

const args = process.argv.slice(2);
const { help, probe, scanOnce, importTestKey, scanLimit, configPath } = parseCliArgs(args);

function logRuntimeError(error, context = {}) {
  const prefix = context.roomId ? `room ${context.roomId}` : 'runtime';
  console.error(`${prefix}: ${error?.message || String(error)}`);
}

function logRuntimeStatus(event) {
  if (event.status === 'connecting') {
    console.log(`stream connecting ${event.host} channels=${event.channels}`);
  } else if (event.status === 'connected') {
    console.log(`stream connected ${event.host} channels=${event.channels}`);
  } else if (event.status === 'closed') {
    console.log(`stream closed ${event.host}`);
  } else if (event.status === 'reconnecting') {
    console.log(`stream reconnecting attempt=${event.attempt} delayMs=${event.delayMs}`);
  }
}

function formatFatalError(error) {
  return error?.message || String(error);
}

async function main() {
  if (help) {
    console.log(CLI_HELP);
    return 0;
  }

  const config = await loadConfig(configPath);
  assertConfig(config);

  if (probe) {
    const report = await runRealProbe(config);
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }

  if (importTestKey) {
    const report = await importConfiguredTestKey(config);
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }

  const keyRegistry = createKeyRegistry(config.key?.dedupe || {});
  const metapiPreflight = createMetapiPreflight(config);
  const eventQueue = createAsyncQueue({
    ...(config.runtime?.eventQueue || {}),
    onDrop: (error) => {
      console.error(`event queue dropped an item: ${error.message}`);
    },
  });

  async function handleEvent(event) {
    const result = await eventQueue.add(() => handleMisskeyEvent(event, config, {
      keyRegistry,
      metapiPreflight,
    }));
    if (result.status === 'imported') {
      console.log(`imported ${result.keyMasked}`);
    } else if (result.status === 'duplicate_key') {
      console.log(`duplicate ${result.keyMasked}: skipped external update`);
    } else if (result.status === 'invalid_key') {
      console.log(`invalid ${result.keyMasked}: ${result.validation?.message || result.validation?.status}`);
    } else if (result.status === 'metapi_unavailable') {
      console.log(`metapi unavailable ${result.keyMasked}: ${result.metapi?.message || 'preflight failed'}`);
    }
    return result;
  }

  if (scanOnce) {
    const startedAt = Date.now();
    const results = await scanConfiguredRooms(config, handleEvent, {
      limit: scanLimit,
      onError: logRuntimeError,
    });
    const counts = results.reduce((acc, item) => {
      acc[item.status] = (acc[item.status] || 0) + 1;
      return acc;
    }, {});
    console.log(JSON.stringify({
      scanned: results.length,
      counts,
      durationMs: Math.max(0, Date.now() - startedAt),
      queue: eventQueue.stats(),
      metapiPreflight: metapiPreflight.stats(),
    }, null, 2));
    return 0;
  }

  const stream = new MisskeyStream(config.misskey, handleEvent, {
    onError: logRuntimeError,
    onStatus: logRuntimeStatus,
  });

  stream.start();
  return null;
}

main()
  .then((exitCode) => {
    if (typeof exitCode === 'number') process.exit(exitCode);
  })
  .catch((error) => {
    console.error(`fatal: ${formatFatalError(error)}`);
    process.exit(1);
  });
