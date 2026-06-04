import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCliArgs } from '../src/cliArgs.js';

test('parses probe config path', () => {
  assert.deepEqual(parseCliArgs(['--probe', 'config.local.json']), {
    probe: true,
    scanOnce: false,
    scanLimit: undefined,
    configPath: 'config.local.json',
  });
});

test('parses scan limit flag', () => {
  assert.deepEqual(parseCliArgs(['--scan-once', '--limit', '5', 'config.local.json']), {
    probe: false,
    scanOnce: true,
    scanLimit: 5,
    configPath: 'config.local.json',
  });
});

test('parses scan bare numeric limit for npm run ergonomics', () => {
  assert.deepEqual(parseCliArgs(['--scan-once', 'config.local.json', '5']), {
    probe: false,
    scanOnce: true,
    scanLimit: 5,
    configPath: 'config.local.json',
  });
});
