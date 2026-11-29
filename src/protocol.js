// Wire protocol: parse and validate frames from clients. Pure functions, no I/O.

export const MAX_TEXT = 500;
export const MAX_FRAME_BYTES = 4 * 1024;

const NICK_RE = /^[A-Za-z0-9_-]{1,16}$/;
const ROOM_RE = /^[a-z0-9-]{1,24}$/;
const TOKEN_RE = /^[A-Za-z0-9-]{16,64}$/;
// C0/C1 control characters except tab; newlines are flattened to spaces first.
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

export class ProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function isValidNick(nick) {
  return typeof nick === 'string' && NICK_RE.test(nick);
}

/** Accepts "lobby", "#lobby", "  #Lobby " and returns "lobby"; null if invalid. */
export function normalizeRoom(input) {
  if (typeof input !== 'string') return null;
  const name = input.trim().replace(/^#/, '').toLowerCase();
  return ROOM_RE.test(name) ? name : null;
}

/** Cleans message text. Returns null if nothing is left; throws if too long. */
export function cleanText(input) {
  if (typeof input !== 'string') return null;
  const text = input.replace(/\r\n|\r|\n/g, ' ').replace(CONTROL_RE, '').trim();
  if (!text) return null;
  if ([...text].length > MAX_TEXT) {
    throw new ProtocolError('too_long', `Messages are limited to ${MAX_TEXT} characters.`);
  }
  return text;
}

function fail(code, message) {
  throw new ProtocolError(code, message);
}

/**
 * Parse one raw client frame into a validated command.
 * Returns e.g. { type: 'say', text } or throws ProtocolError.
 */
export function parseClientFrame(raw) {
  const str = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : null;
  if (str == null) fail('bad_frame', 'Frames must be text.');
  if (Buffer.byteLength(str, 'utf8') > MAX_FRAME_BYTES) fail('bad_frame', 'Frame too large.');

  let data;
  try {
    data = JSON.parse(str);
  } catch {
    fail('bad_frame', 'Frames must be JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('bad_frame', 'Frames must be JSON objects.');

  switch (data.type) {
    case 'hello': {
      if (!isValidNick(data.nick)) {
        fail('bad_nick', 'Nicknames are 1-16 letters, digits, _ or -.');
      }
      // Optional per-tab session token, so a reconnect can take over its own stale connection.
      const token = typeof data.token === 'string' && TOKEN_RE.test(data.token) ? data.token : null;
      return { type: 'hello', nick: data.nick, token };
    }
    case 'join': {
      const room = normalizeRoom(data.room);
      if (!room) fail('bad_room', 'Room names are 1-24 lowercase letters, digits or -.');
      const afterId = Number.isSafeInteger(data.afterId) && data.afterId >= 0 ? data.afterId : null;
      return { type: 'join', room, afterId };
    }
    case 'say': {
      const text = cleanText(data.text);
      if (!text) fail('empty', 'Nothing to send.');
      return { type: 'say', text };
    }
    case 'typing':
      return { type: 'typing', active: data.active === true };
    case 'history': {
      if (!Number.isSafeInteger(data.beforeId) || data.beforeId < 1) fail('bad_frame', 'beforeId must be a message id.');
      return { type: 'history', beforeId: data.beforeId };
    }
    default:
      fail('bad_type', 'Unknown frame type.');
  }
}
