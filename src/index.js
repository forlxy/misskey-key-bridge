import { assertConfig, loadConfig } from './config.js';
import { MisskeyStream } from './misskeyStream.js';
import { handleMisskeyEvent } from './pipeline.js';
import { runRealProbe } from './realProbe.js';
import { createKeyRegistry } from './keyRegistry.js';
import { createAsyncQueue } from './asyncQueue.js';

const args = process.argv.slice(2);
const probe = args.includes('--probe');
const configPath = args.find((arg) => arg !== '--probe');
const config = await loadConfig(configPath);
assertConfig(config);

if (probe) {
  const report = await runRealProbe(config);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

const keyRegistry = createKeyRegistry(config.key?.dedupe || {});
const eventQueue = createAsyncQueue(config.runtime?.eventQueue || {});

const stream = new MisskeyStream(config.misskey, async (event) => {
  const result = await eventQueue.add(() => handleMisskeyEvent(event, config, { keyRegistry }));
  if (result.status === 'imported') {
    console.log(`imported ${result.keyMasked}`);
  } else if (result.status === 'duplicate_key') {
    console.log(`duplicate ${result.keyMasked}: skipped external update`);
  } else if (result.status === 'invalid_key') {
    console.log(`invalid ${result.keyMasked}: ${result.validation?.message || result.validation?.status}`);
  }
});

stream.start();
