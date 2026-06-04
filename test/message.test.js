import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeMisskeyEvent } from '../src/message.js';

test('normalizes nested Misskey message payload', () => {
  const message = normalizeMisskeyEvent({
    type: 'messagingMessage',
    body: {
      message: {
        text: '/key sk-abcdef',
        user: { id: 'u1', username: 'alice', host: 'misskey.test' },
      },
    },
  });

  assert.equal(message.content, '/key sk-abcdef');
  assert.equal(message.roomId, '');
  assert.deepEqual(message.sender, {
    id: 'u1',
    username: 'alice',
    host: 'misskey.test',
    acct: 'alice@misskey.test',
  });
});

test('normalizes Misskey chat room id from nested payload', () => {
  const message = normalizeMisskeyEvent({
    type: 'messagingMessage',
    body: {
      message: {
        text: 'sk-abcdef',
        roomId: 'room-1',
        user: { id: 'u1', username: 'ls' },
      },
    },
  });

  assert.equal(message.roomId, 'room-1');
});

test('normalizes Misskey chat room timeline payload', () => {
  const message = normalizeMisskeyEvent({
    type: 'chatMessage',
    body: {
      id: 'm1',
      text: 'sk-valid123',
      toRoomId: 'room-1',
      fromUser: { id: 'u1', username: 'ls', host: null },
    },
  });

  assert.equal(message.content, 'sk-valid123');
  assert.equal(message.roomId, 'room-1');
  assert.deepEqual(message.sender, {
    id: 'u1',
    username: 'ls',
    host: '',
    acct: 'ls',
  });
});
