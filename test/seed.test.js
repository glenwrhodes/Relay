import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { seed, backlogTimes, BACKLOG } from '../scripts/seed.js';

const at = (h, m) => new Date(2026, 10, 29, h, m).getTime();

test('backlog is always in the past and in order within each room, at any time of day', () => {
  for (const now of [at(0, 5), at(1, 1), at(9, 0), at(11, 0), at(13, 30), at(23, 59)]) {
    const rows = backlogTimes(now);
    assert.ok(rows.every((r) => r.ts < now), `all in the past at ${new Date(now).toTimeString()}`);
    for (const room of ['lobby', 'random', 'retro']) {
      const ts = rows.filter((r) => r.room === room).map((r) => r.ts);
      assert.deepEqual(ts, [...ts].sort((a, b) => a - b), `${room} in order`);
    }
  }
});

test('"morning" lines land in the morning even just after midnight', () => {
  const morning = backlogTimes(at(1, 1)).find((r) => r.text === 'morning all');
  assert.equal(new Date(morning.ts).getHours(), 9);
});

test('seed fills an empty database once, and only replaces messages with reset', () => {
  const db = openDb(':memory:');
  assert.equal(seed(db).seeded, BACKLOG.length);
  db.addMessage('lobby', 'alice', 'real message');
  assert.deepEqual(seed(db), { seeded: 0, existing: BACKLOG.length + 1 });
  assert.equal(seed(db, { reset: true }).seeded, BACKLOG.length);
  const lobby = db.history('lobby').messages.map((m) => m.text);
  assert.ok(!lobby.includes('real message'));
  assert.equal(lobby[0], 'anyone around?');
  db.close();
});
