import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClientFrame, normalizeRoom, cleanText, isValidNick, MAX_TEXT, MAX_FRAME_BYTES } from '../src/protocol.js';

const parse = (obj) => parseClientFrame(JSON.stringify(obj));
const code = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
};

test('nicknames: letters, digits, _ and -, 1-16 chars', () => {
  for (const ok of ['alice', 'Bob_2', 'x', 'night-owl', 'a234567890123456']) assert.ok(isValidNick(ok), ok);
  for (const bad of ['', 'has space', 'a2345678901234567', 'émile', '<b>', 42, null]) {
    assert.equal(isValidNick(bad), false, String(bad));
  }
});

test('room names are normalized: # stripped, lowercased, trimmed', () => {
  assert.equal(normalizeRoom('#Lobby'), 'lobby');
  assert.equal(normalizeRoom('  retro-games '), 'retro-games');
  assert.equal(normalizeRoom('#'), null);
  assert.equal(normalizeRoom('two words'), null);
  assert.equal(normalizeRoom('a'.repeat(25)), null);
  assert.equal(normalizeRoom('under_score'), null);
  assert.equal(normalizeRoom(7), null);
});

test('message text: newlines flattened, control chars removed, trimmed', () => {
  assert.equal(cleanText('  hi\nthere\r\n '), 'hi there');
  assert.equal(cleanText('beep\u0007'), 'beep');
  assert.equal(cleanText('   '), null);
  assert.equal(cleanText(undefined), null);
});

test('message text over the limit is rejected, at the limit is fine', () => {
  assert.equal(cleanText('a'.repeat(MAX_TEXT)).length, MAX_TEXT);
  assert.equal(code(() => cleanText('a'.repeat(MAX_TEXT + 1))), 'too_long');
  // Emoji count as one character each, not two UTF-16 units.
  assert.ok(cleanText('😀'.repeat(MAX_TEXT)));
});

test('valid frames parse into commands', () => {
  assert.deepEqual(parse({ type: 'hello', nick: 'alice' }), { type: 'hello', nick: 'alice', token: null });
  const token = 'f3b1c2d4-0000-4a5b-9c8d-123456789abc';
  assert.equal(parse({ type: 'hello', nick: 'alice', token }).token, token);
  assert.equal(parse({ type: 'hello', nick: 'alice', token: 'short' }).token, null);
  assert.deepEqual(parse({ type: 'join', room: '#Lobby' }), { type: 'join', room: 'lobby', afterId: null });
  assert.deepEqual(parse({ type: 'join', room: 'lobby', afterId: 12 }), { type: 'join', room: 'lobby', afterId: 12 });
  assert.deepEqual(parse({ type: 'say', text: ' hey ' }), { type: 'say', text: 'hey' });
  assert.deepEqual(parse({ type: 'typing', active: true }), { type: 'typing', active: true });
  assert.deepEqual(parse({ type: 'typing', active: 'yes' }), { type: 'typing', active: false });
  assert.deepEqual(parse({ type: 'history', beforeId: 40 }), { type: 'history', beforeId: 40 });
});

test('bad frames are rejected with a code', () => {
  assert.equal(code(() => parseClientFrame('not json')), 'bad_frame');
  assert.equal(code(() => parseClientFrame('[1,2]')), 'bad_frame');
  assert.equal(code(() => parseClientFrame('null')), 'bad_frame');
  assert.equal(code(() => parseClientFrame('x'.repeat(MAX_FRAME_BYTES + 1))), 'bad_frame');
  assert.equal(code(() => parse({ type: 'nope' })), 'bad_type');
  assert.equal(code(() => parse({ type: 'hello', nick: 'two words' })), 'bad_nick');
  assert.equal(code(() => parse({ type: 'join', room: '!!' })), 'bad_room');
  assert.equal(code(() => parse({ type: 'say', text: '   ' })), 'empty');
  assert.equal(code(() => parse({ type: 'history', beforeId: 'x' })), 'bad_frame');
  assert.equal(code(() => parse({ type: 'history', beforeId: 0 })), 'bad_frame');
});

test('a negative or non-integer afterId is ignored rather than trusted', () => {
  assert.equal(parse({ type: 'join', room: 'lobby', afterId: -1 }).afterId, null);
  assert.equal(parse({ type: 'join', room: 'lobby', afterId: 1.5 }).afterId, null);
});
