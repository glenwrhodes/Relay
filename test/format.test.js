import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typingLine, nickColor, NICK_COLORS, timeStamp, dayKey, parseInput } from '../public/js/format.js';

test('typing line wording for 0, 1, 2 and 3+ people', () => {
  assert.equal(typingLine([]), '');
  assert.equal(typingLine(['alice']), 'alice is typing…');
  assert.equal(typingLine(['alice', 'bob']), 'alice and bob are typing…');
  assert.equal(typingLine(['alice', 'bob', 'carol']), 'Several people are typing…');
});

test('nick colours are stable, case-insensitive and from the palette', () => {
  assert.equal(nickColor('alice'), nickColor('alice'));
  assert.equal(nickColor('Alice'), nickColor('alice'));
  for (const n of ['alice', 'bob', 'carol', 'dave', 'x']) assert.ok(NICK_COLORS.includes(nickColor(n)));
  const spread = new Set(['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace', 'heidi'].map(nickColor));
  assert.ok(spread.size >= 4, 'different nicks mostly get different colours');
});

test('timestamps and day keys use local time', () => {
  const ts = new Date(2026, 10, 28, 9, 5).getTime();
  assert.equal(timeStamp(ts), '[09:05]');
  assert.equal(dayKey(ts), '2026-11-28');
});

test('input parsing: messages, /join, /help, escapes and unknown commands', () => {
  assert.deepEqual(parseInput('  '), { kind: 'empty' });
  assert.deepEqual(parseInput('hello'), { kind: 'say', text: 'hello' });
  assert.deepEqual(parseInput('/join #retro'), { kind: 'join', room: '#retro' });
  assert.deepEqual(parseInput('/J games'), { kind: 'join', room: 'games' });
  assert.equal(parseInput('/join').kind, 'error');
  assert.deepEqual(parseInput('/help'), { kind: 'help' });
  assert.deepEqual(parseInput('//shrug'), { kind: 'say', text: '/shrug' });
  assert.equal(parseInput('/dance').kind, 'error');
});
