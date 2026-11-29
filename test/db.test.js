import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, DEFAULT_ROOMS } from '../src/db.js';

test('default rooms exist on first open, in order', () => {
  const db = openDb(':memory:');
  assert.deepEqual(db.listRooms(), DEFAULT_ROOMS);
  db.close();
});

test('createRoom adds a room once', () => {
  const db = openDb(':memory:');
  assert.equal(db.createRoom('games'), true);
  assert.equal(db.createRoom('games'), false);
  assert.ok(db.hasRoom('games'));
  assert.equal(db.hasRoom('nowhere'), false);
  assert.deepEqual(db.listRooms(), [...DEFAULT_ROOMS, 'games']);
  db.close();
});

test('addMessage returns the stored message with id and timestamp', () => {
  const db = openDb(':memory:', { now: () => 1_700_000_000_000 });
  const m = db.addMessage('lobby', 'alice', 'hello');
  assert.deepEqual(m, { id: 1, room: 'lobby', nick: 'alice', text: 'hello', ts: 1_700_000_000_000 });
  db.close();
});

test('messages cannot go to a room that does not exist', () => {
  const db = openDb(':memory:');
  assert.throws(() => db.addMessage('nowhere', 'alice', 'hi'));
  db.close();
});

test('history returns the newest page oldest-first, and pages back without gaps or repeats', () => {
  const db = openDb(':memory:');
  for (let i = 1; i <= 12; i++) db.addMessage('lobby', 'alice', `m${i}`);
  db.addMessage('random', 'bob', 'elsewhere');

  const first = db.history('lobby', { limit: 5 });
  assert.deepEqual(first.messages.map((m) => m.text), ['m8', 'm9', 'm10', 'm11', 'm12']);
  assert.equal(first.hasMore, true);

  const second = db.history('lobby', { beforeId: first.messages[0].id, limit: 5 });
  assert.deepEqual(second.messages.map((m) => m.text), ['m3', 'm4', 'm5', 'm6', 'm7']);
  assert.equal(second.hasMore, true);

  const third = db.history('lobby', { beforeId: second.messages[0].id, limit: 5 });
  assert.deepEqual(third.messages.map((m) => m.text), ['m1', 'm2']);
  assert.equal(third.hasMore, false);
  db.close();
});

test('a page that exactly empties the room says hasMore: false', () => {
  const db = openDb(':memory:');
  for (let i = 1; i <= 5; i++) db.addMessage('lobby', 'alice', `m${i}`);
  assert.equal(db.history('lobby', { limit: 5 }).hasMore, false);
  assert.deepEqual(db.history('retro'), { messages: [], hasMore: false });
  db.close();
});

test('since and latestId support catching up after a reconnect', () => {
  const db = openDb(':memory:');
  const a = db.addMessage('lobby', 'alice', 'one');
  db.addMessage('random', 'bob', 'other room');
  db.addMessage('lobby', 'bob', 'two');
  db.addMessage('lobby', 'carol', 'three');
  assert.deepEqual(db.since('lobby', a.id).map((m) => m.text), ['two', 'three']);
  assert.equal(db.latestId('lobby'), 4);
  assert.equal(db.latestId('retro'), 0);
  db.close();
});

test('rooms and messages survive closing and reopening the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-db-'));
  const file = path.join(dir, 'nested', 'relay.db');
  try {
    const db1 = openDb(file);
    db1.createRoom('games');
    db1.addMessage('games', 'alice', 'still here?');
    db1.close();

    const db2 = openDb(file);
    assert.ok(db2.hasRoom('games'));
    assert.deepEqual(db2.history('games').messages.map((m) => m.text), ['still here?']);
    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a transaction that throws is rolled back completely', () => {
  const db = openDb(':memory:');
  assert.throws(() =>
    db.transaction(() => {
      db.addMessage('lobby', 'alice', 'kept?');
      db.addMessage('nowhere', 'alice', 'fails: no such room');
    })
  );
  assert.equal(db.countMessages(), 0);
  db.transaction(() => db.addMessage('lobby', 'alice', 'committed'));
  assert.equal(db.countMessages(), 1);
  db.clearMessages();
  assert.equal(db.countMessages(), 0);
  db.close();
});

test('rows come back as ordinary objects', () => {
  const db = openDb(':memory:');
  db.addMessage('lobby', 'alice', 'hi', 5);
  const [m] = db.history('lobby').messages;
  assert.deepStrictEqual(m, { id: 1, room: 'lobby', nick: 'alice', text: 'hi', ts: 5 });
  assert.deepStrictEqual(db.since('lobby', 0), [m]);
  db.close();
});
