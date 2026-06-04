import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCliArgs } from '../src/cliArgs.js';

test('parses probe config path', () => {
  assert.deepEqual(parseCliArgs(['--probe', 'config.local.json']), {
    help: false,
    probe: true,
    scanOnce: false,
    importTestKey: false,
    scanLimit: undefined,
    configPath: 'config.local.json',
  });
});

test('parses scan limit flag', () => {
  assert.deepEqual(parseCliArgs(['--scan-once', '--limit', '5', 'config.local.json']), {
    help: false,
    probe: false,
    scanOnce: true,
    importTestKey: false,
    scanLimit: 5,
    configPath: 'config.local.json',
  });
});

test('parses scan bare numeric limit for npm run ergonomics', () => {
  assert.deepEqual(parseCliArgs(['--scan-once', 'config.local.json', '5']), {
    help: false,
    probe: false,
    scanOnce: true,
    importTestKey: false,
    scanLimit: 5,
    configPath: 'config.local.json',
  });
});

test('parses import test key mode', () => {
  assert.deepEqual(parseCliArgs(['--import-test-key', 'config.local.json']), {
    help: false,
    probe: false,
    scanOnce: false,
    importTestKey: true,
    scanLimit: undefined,
    configPath: 'config.local.json',
  });
});

test('parses help aliases without treating them as config paths', () => {
  for (const alias of ['--help', '-h', 'help']) {
    assert.deepEqual(parseCliArgs([alias]), {
      help: true,
      probe: false,
      scanOnce: false,
      importTestKey: false,
      scanLimit: undefined,
      configPath: undefined,
    });
  }
});
