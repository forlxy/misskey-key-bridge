import { readFirstObject, readFirstString } from './objectPath.js';

const DEFAULT_CONTENT_PATHS = [
  'body.text',
  'body.content',
  'body.message.text',
  'body.message.content',
  'text',
  'content',
];

const DEFAULT_SENDER_PATHS = [
  'body.user',
  'body.message.user',
  'user',
];

const DEFAULT_ROOM_ID_PATHS = [
  'body.roomId',
  'body.message.roomId',
  'body.message.room.id',
  'body.room.id',
  'roomId',
  'room.id',
];

export function normalizeMisskeyEvent(event, options = {}) {
  const content = readFirstString(event, options.contentPaths || DEFAULT_CONTENT_PATHS);
  const sender = readFirstObject(event, options.senderPaths || DEFAULT_SENDER_PATHS) || {};
  const roomId = readFirstString(event, options.roomIdPaths || DEFAULT_ROOM_ID_PATHS);
  const username = typeof sender.username === 'string' ? sender.username : '';
  const host = typeof sender.host === 'string' ? sender.host : '';
  return {
    type: typeof event?.type === 'string' ? event.type : '',
    content,
    roomId,
    sender: {
      id: typeof sender.id === 'string' ? sender.id : '',
      username,
      host,
      acct: host ? `${username}@${host}` : username,
    },
    raw: event,
  };
}
