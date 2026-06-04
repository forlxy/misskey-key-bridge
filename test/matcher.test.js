import assert from 'node:assert/strict';
import test from 'node:test';
import { messageMatches } from '../src/matcher.js';

test('matches sender and prefix', () => {
  assert.equal(messageMatches({
    content: '/key sk-test123',
    sender: { id: 'u1', username: 'alice', acct: 'alice@example.test' },
  }, {
    senderIds: ['u1'],
    prefix: '/key',
  }), true);
});

test('rejects unmatched sender', () => {
  assert.equal(messageMatches({
    content: '/key sk-test123',
    sender: { id: 'u2', username: 'bob', acct: 'bob@example.test' },
  }, {
    usernames: ['alice'],
    prefix: '/key',
  }), false);
});

test('matches regex content rule', () => {
  assert.equal(messageMatches({
    content: 'token=sk-test123',
    sender: { username: 'alice' },
  }, {
    contentRegex: 'sk-[a-z0-9]+',
  }), true);
});
