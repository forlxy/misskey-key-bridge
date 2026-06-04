import assert from 'node:assert/strict';
import test from 'node:test';
import { extractKey, maskKey } from '../src/keyExtractor.js';

test('extracts API key by regex group', () => {
  assert.equal(extractKey('/key sk-live_123456'), 'sk-live_123456');
});

test('masks API key', () => {
  assert.equal(maskKey('sk-1234567890'), 'sk-1****7890');
});
