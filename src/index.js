import { assertConfig, loadConfig } from './config.js';
import { MisskeyStream } from './misskeyStream.js';
import { handleMisskeyEvent } from './pipeline.js';

const config = await loadConfig(process.argv[2]);
assertConfig(config);

const stream = new MisskeyStream(config.misskey, async (event) => {
  const result = await handleMisskeyEvent(event, config);
  if (result.status === 'imported') {
    console.log(`imported ${result.keyMasked}`);
  } else if (result.status === 'invalid_key') {
    console.log(`invalid ${result.keyMasked}: ${result.validation?.message || result.validation?.status}`);
  }
});

stream.start();
