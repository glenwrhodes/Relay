import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';

let relay;
let url;

before(async () => {
  relay = createApp({ dbPath: ':memory:', typingTtl: 300 });
  const port = await relay.listen(0, '127.0.0.1');
  url = `ws://127.0.0.1:${port}/ws`;
});

after(async () => {
  await relay.close();
});

// A test client that queues incoming frames and lets you wait for one by type.
async function connect() {
  const ws = new WebSocket(url);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const frame = JSON.parse(raw.toString());
    const i = waiters.findIndex((w) => w.match(frame));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(frame);
    else queue.push(frame);
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const c = {
    ws,
    queue,
    send: (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)),
    next(type, pred = () => true, ms = 2000) {
      const match = (f) => f.type === type && pred(f);
      const i = queue.findIndex(match);
      if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { match, resolve };
        waiters.push(w);
        setTimeout(() => {
          const idx = waiters.indexOf(w);
          if (idx >= 0) {
            waiters.splice(idx, 1);
            reject(new Error(`timed out waiting for ${type}`));
          }
        }, ms);
      });
    },
    /** True if no frame of this type arrives within `ms`. */
    async none(type, ms = 150) {
      try {
        await c.next(type, () => true, ms);
        return false;
      } catch {
        return true;
      }
    },
    close() {
      return new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once('close', resolve);
        ws.close();
      });
    },
  };
  return c;
}

async function login(nick, room) {
  const c = await connect();
  c.send({ type: 'hello', nick });
  await c.next('welcome');
  if (room) {
    c.send({ type: 'join', room });
    c.joined = await c.next('joined');
  }
  return c;
}

test('serves the front end and the room list over HTTP', async () => {
  const base = url.replace('ws://', 'http://').replace('/ws', '');
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Relay/);
  const api = await (await fetch(base + '/api/rooms')).json();
  assert.deepEqual(
    api.rooms.map((r) => r.name),
    ['lobby', 'random', 'retro']
  );
});

test('must say hello before anything else; duplicate nicknames are refused', async () => {
  const a = await connect();
  a.send({ type: 'join', room: 'lobby' });
  assert.equal((await a.next('error')).code, 'no_nick');

  a.send({ type: 'hello', nick: 'Dana' });
  const welcome = await a.next('welcome');
  assert.equal(welcome.nick, 'Dana');
  assert.ok(welcome.rooms.some((r) => r.name === 'lobby'));

  const b = await connect();
  b.send({ type: 'hello', nick: 'dana' });
  assert.equal((await b.next('error')).code, 'nick_taken');

  await a.close();
  // Once Dana disconnects, the name is free again.
  await new Promise((r) => setTimeout(r, 50));
  b.send({ type: 'hello', nick: 'dana' });
  assert.equal((await b.next('welcome')).nick, 'dana');
  await b.close();
});

test('a reconnect with the same session token replaces the stale connection', async () => {
  const token = 'tab-0123456789abcdef';
  const old = await connect();
  old.send({ type: 'hello', nick: 'nora', token });
  await old.next('welcome');
  old.send({ type: 'join', room: 'lobby' });
  await old.next('joined');
  const oldClosed = new Promise((resolve) => old.ws.once('close', resolve));

  const stranger = await connect();
  stranger.send({ type: 'hello', nick: 'nora' });
  assert.equal((await stranger.next('error')).code, 'nick_taken');

  const fresh = await connect();
  fresh.send({ type: 'hello', nick: 'nora', token });
  assert.equal((await fresh.next('welcome')).nick, 'nora');
  await oldClosed;
  fresh.send({ type: 'join', room: 'lobby' });
  assert.deepEqual((await fresh.next('joined')).members.filter((m) => m === 'nora'), ['nora']);
  await Promise.all([fresh.close(), stranger.close()]);
});

test('messages reach everyone in the room, including the sender, and no other room', async () => {
  const alice = await login('alice', 'lobby');
  const bob = await login('bob', 'lobby');
  const carol = await login('carol', 'random');

  alice.send({ type: 'say', text: '  hello\nlobby  ' });
  const atBob = await bob.next('message');
  const atAlice = await alice.next('message');
  assert.equal(atBob.message.text, 'hello lobby');
  assert.equal(atBob.message.nick, 'alice');
  assert.equal(atBob.message.room, 'lobby');
  assert.equal(typeof atBob.message.ts, 'number');
  assert.deepEqual(atAlice, atBob);
  assert.ok(await carol.none('message'));

  await Promise.all([alice.close(), bob.close(), carol.close()]);
});

test('a newcomer gets the history, and can page back through older messages', async () => {
  const writer = await login('writer', 'retro');
  for (let i = 1; i <= 55; i++) {
    relay.db.addMessage('retro', 'writer', `line ${i}`); // bypass the flood limit
  }
  writer.send({ type: 'say', text: 'line 56' });
  await writer.next('message');

  const reader = await login('reader', 'retro');
  const { history, hasMore, mode } = reader.joined;
  assert.equal(mode, 'page');
  assert.equal(history.length, 50);
  assert.equal(history[0].text, 'line 7');
  assert.equal(history.at(-1).text, 'line 56');
  assert.equal(hasMore, true);

  reader.send({ type: 'history', beforeId: history[0].id });
  const older = await reader.next('older');
  assert.deepEqual(older.messages.map((m) => m.text), ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6']);
  assert.equal(older.hasMore, false);

  await Promise.all([writer.close(), reader.close()]);
});

test('rejoining with afterId returns only the messages that were missed', async () => {
  const a = await login('ann', 'lobby');
  a.send({ type: 'say', text: 'before drop' });
  const last = (await a.next('message')).message;
  await a.close();

  const b = await login('ben', 'lobby');
  b.send({ type: 'say', text: 'while ann was away' });
  await b.next('message');

  const back = await login('ann');
  back.send({ type: 'join', room: 'lobby', afterId: last.id });
  const joined = await back.next('joined');
  assert.equal(joined.mode, 'catchup');
  assert.deepEqual(joined.history.map((m) => m.text), ['while ann was away']);

  // A stale id (e.g. from a wiped database) falls back to a normal page.
  const other = await login('stale');
  other.send({ type: 'join', room: 'lobby', afterId: 999999 });
  assert.equal((await other.next('joined')).mode, 'page');

  await Promise.all([b.close(), back.close(), other.close()]);
});

test('presence: member lists, join/leave/quit events and live room counts', async () => {
  const eve = await login('eve', 'lobby');
  assert.deepEqual(eve.joined.members, ['eve']);

  const finn = await login('finn', 'lobby');
  assert.deepEqual(finn.joined.members, ['eve', 'finn']);
  const joinEvt = await eve.next('presence');
  assert.deepEqual(joinEvt.event, { kind: 'join', nick: 'finn' });
  const counts = await eve.next('rooms', (f) => f.rooms.find((r) => r.name === 'lobby').count === 2);
  assert.ok(counts);

  finn.send({ type: 'join', room: '#Retro' });
  const moved = await finn.next('joined');
  assert.equal(moved.room, 'retro');
  assert.deepEqual((await eve.next('presence')).event, { kind: 'leave', nick: 'finn' });

  await finn.close();
  await eve.next('rooms', (f) => f.rooms.find((r) => r.name === 'retro').count === 0);
  await eve.close();
});

test('joining a new room creates it and tells everyone about it', async () => {
  const gus = await login('gus', 'lobby');
  const hal = await login('hal', 'lobby');
  hal.send({ type: 'join', room: 'board-games' });
  assert.equal((await hal.next('joined')).room, 'board-games');
  const list = await gus.next('rooms', (f) => f.rooms.some((r) => r.name === 'board-games'));
  assert.equal(list.rooms.find((r) => r.name === 'board-games').count, 1);
  assert.ok(relay.db.hasRoom('board-games'));
  await Promise.all([gus.close(), hal.close()]);
});

test('typing indicators: shown to the room, cleared on send, expired after the TTL, cleared on quit', async () => {
  const ivy = await login('ivy', 'random');
  const jon = await login('jon', 'random');

  jon.send({ type: 'typing', active: true });
  assert.deepEqual((await ivy.next('typing')).nicks, ['jon']);
  // A newcomer sees who is already typing.
  const kim = await login('kim', 'random');
  assert.deepEqual(kim.joined.typing, ['jon']);

  jon.send({ type: 'say', text: 'done typing' });
  assert.deepEqual((await ivy.next('typing')).nicks, []);

  jon.send({ type: 'typing', active: true });
  assert.deepEqual((await ivy.next('typing')).nicks, ['jon']);
  const expired = await ivy.next('typing', () => true, 1000); // TTL is 300ms in tests
  assert.deepEqual(expired.nicks, []);

  jon.send({ type: 'typing', active: true });
  await ivy.next('typing', (f) => f.nicks.length === 1);
  await jon.close();
  assert.deepEqual((await ivy.next('typing')).nicks, []);

  await Promise.all([ivy.close(), kim.close()]);
});

test('bad input gets an error and the connection stays usable', async () => {
  const lee = await login('lee', 'lobby');
  lee.send('{nope');
  assert.equal((await lee.next('error')).code, 'bad_frame');
  lee.send({ type: 'say', text: 'x'.repeat(501) });
  assert.equal((await lee.next('error')).code, 'too_long');
  lee.send({ type: 'join', room: 'Has Spaces' });
  assert.equal((await lee.next('error')).code, 'bad_room');
  lee.send({ type: 'say', text: '<script>alert(1)</script>' });
  assert.equal((await lee.next('message')).message.text, '<script>alert(1)</script>'); // stored as plain text
  await lee.close();
});

test('message flooding is limited', async () => {
  const max = await login('max', 'retro');
  for (let i = 0; i < 12; i++) max.send({ type: 'say', text: `spam ${i}` });
  const err = await max.next('error', (f) => f.code === 'slow_down');
  assert.ok(err);
  await new Promise((r) => setTimeout(r, 100));
  const delivered = max.queue.filter((f) => f.type === 'message').length;
  assert.ok(delivered >= 6 && delivered < 12, `delivered ${delivered}`);
  await max.close();
});

test('a frame larger than the limit closes the connection', async () => {
  const c = await login('big');
  const closed = new Promise((resolve) => c.ws.once('close', (code) => resolve(code)));
  c.send('x'.repeat(10_000));
  assert.equal(await closed, 1009);
});
