import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typingLine, nickColor, NICK_COLORS, timeStamp, dayKey, parseInput, nickProblem, checkRoom, NICK_RULE, ROOM_RULE } from '../public/js/format.js';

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

test('nickname check explains what is wrong and always repeats the rule', () => {
  for (const ok of ['tom', 'Lena_2', 'night-owl', '  sam  ', 'a234567890123456']) assert.equal(nickProblem(ok), null, ok);
  assert.equal(nickProblem('bad name!'), `Spaces and "!" aren't allowed. ${NICK_RULE}`);
  assert.equal(nickProblem('tom!'), `"!" isn't allowed. ${NICK_RULE}`);
  assert.equal(nickProblem('two words'), `Spaces aren't allowed. ${NICK_RULE}`);
  assert.equal(nickProblem('a.b@c'), `"." and "@" aren't allowed. ${NICK_RULE}`);
  assert.equal(nickProblem('élan'), `"é" isn't allowed. ${NICK_RULE}`);
  assert.equal(nickProblem('   '), `Type a nickname. ${NICK_RULE}`);
  assert.equal(nickProblem('a2345678901234567'), `That's too long. ${NICK_RULE}`);
});

test('room check normalizes the name and explains problems with the rule', () => {
  assert.deepEqual(checkRoom(' #Book-Club '), { name: 'book-club', problem: null });
  assert.deepEqual(checkRoom('board games'), { name: 'board games', problem: `Spaces aren't allowed. ${ROOM_RULE}` });
  assert.equal(checkRoom('under_score').problem, `"_" isn't allowed. ${ROOM_RULE}`);
  assert.equal(checkRoom('#').problem, `Type a room name. ${ROOM_RULE}`);
  assert.equal(checkRoom('a'.repeat(25)).problem, `That's too long. ${ROOM_RULE}`);
});

test('the client checks agree with the server rules', async () => {
  const { isValidNick, normalizeRoom } = await import('../src/protocol.js');
  for (const nick of ['tom', 'bad name!', '', 'x'.repeat(17), 'a_b-c', 'é', 'tab	here']) {
    assert.equal(nickProblem(nick) === null, isValidNick(nick.trim()), JSON.stringify(nick));
  }
  for (const room of ['lobby', '#Retro', 'a b', 'x'.repeat(25), 'under_score', '#', 'book-club']) {
    assert.equal(checkRoom(room).problem === null, normalizeRoom(room) !== null, JSON.stringify(room));
  }
});
