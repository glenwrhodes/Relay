import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../src/hub.js';
import { createBucket } from '../src/rate.js';

// A fake clock: timers fire only when advance() passes their due time.
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimer(fn, ms) {
      const id = ++seq;
      timers.set(id, { fn, due: now + ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].due - b[1].due)) {
        if (t.due <= now && timers.has(id)) {
          timers.delete(id);
          t.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

function setup() {
  const clock = fakeTimers();
  const hub = new Hub({ typingTtl: 5000, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const inbox = new Map();
  const connect = (id, nick) => {
    inbox.set(id, []);
    hub.add(id, (f) => inbox.get(id).push(f));
    if (nick) assert.equal(hub.claimNick(id, nick).ok, true);
    return inbox.get(id);
  };
  const ofType = (id, type) => inbox.get(id).filter((f) => f.type === type);
  const clear = () => inbox.forEach((list) => (list.length = 0));
  return { hub, clock, connect, ofType, clear };
}

test('nicknames are unique ignoring case, and freed on disconnect', () => {
  const { hub, connect } = setup();
  connect(1, 'Alice');
  connect(2);
  assert.equal(hub.claimNick(2, 'alice').code, 'nick_taken');
  assert.equal(hub.claimNick(1, 'Alicia').code, 'already_named');
  hub.remove(1);
  assert.equal(hub.claimNick(2, 'alice').ok, true);
});

test('joining a room: others get a presence event, the joiner does not', () => {
  const { hub, connect, ofType } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  hub.join(1, 'lobby');
  hub.join(2, 'lobby');
  assert.deepEqual(hub.members('lobby'), ['alice', 'bob']);
  assert.deepEqual(ofType(1, 'presence').at(-1), {
    type: 'presence',
    room: 'lobby',
    members: ['alice', 'bob'],
    event: { kind: 'join', nick: 'bob' },
  });
  assert.equal(ofType(2, 'presence').length, 0);
});

test('one room at a time: joining another room leaves the first', () => {
  const { hub, connect, ofType, clear } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  hub.join(1, 'lobby');
  hub.join(2, 'lobby');
  clear();
  assert.equal(hub.join(2, 'retro'), 'lobby');
  assert.deepEqual(hub.members('lobby'), ['alice']);
  assert.deepEqual(hub.members('retro'), ['bob']);
  assert.deepEqual(ofType(1, 'presence')[0].event, { kind: 'leave', nick: 'bob' });
  assert.deepEqual(hub.counts(), { lobby: 1, retro: 1 });
});

test('a client without a nickname cannot join', () => {
  const { hub, connect } = setup();
  connect(1);
  hub.join(1, 'lobby');
  assert.deepEqual(hub.members('lobby'), []);
});

test('rejoining the same room does nothing', () => {
  const { hub, connect, ofType, clear } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  hub.join(1, 'lobby');
  hub.join(2, 'lobby');
  clear();
  assert.equal(hub.join(2, 'lobby'), null);
  assert.equal(ofType(1, 'presence').length, 0);
});

test('disconnect sends a quit event and empties the room', () => {
  const { hub, connect, ofType } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  hub.join(1, 'lobby');
  hub.join(2, 'lobby');
  hub.remove(2);
  assert.deepEqual(ofType(1, 'presence').at(-1).event, { kind: 'quit', nick: 'bob' });
  hub.remove(1);
  assert.deepEqual(hub.counts(), {});
});

test('typing is broadcast to the room once, refreshed silently, and expires after the TTL', () => {
  const { hub, clock, connect, ofType } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  connect(3, 'carol');
  hub.join(1, 'lobby');
  hub.join(2, 'lobby');
  hub.join(3, 'retro');

  hub.setTyping(2, true);
  assert.deepEqual(ofType(1, 'typing'), [{ type: 'typing', room: 'lobby', nicks: ['bob'] }]);
  assert.equal(ofType(3, 'typing').length, 0, 'other rooms do not hear it');

  clock.advance(4000);
  hub.setTyping(2, true); // refresh: no new broadcast
  assert.equal(ofType(1, 'typing').length, 1);

  clock.advance(4000); // 8s since start, 4s since refresh: still typing
  assert.deepEqual(hub.typingIn('lobby'), ['bob']);

  clock.advance(1000); // 5s since refresh: expired
  assert.deepEqual(hub.typingIn('lobby'), []);
  assert.deepEqual(ofType(1, 'typing').at(-1).nicks, []);
  assert.equal(clock.pending(), 0);
});

test('typing: several people, explicit stop, and stop when not typing is a no-op', () => {
  const { hub, connect, ofType } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  connect(3, 'carol');
  for (const id of [1, 2, 3]) hub.join(id, 'lobby');

  hub.setTyping(3, true);
  hub.setTyping(2, true);
  assert.deepEqual(hub.typingIn('lobby'), ['bob', 'carol']);
  assert.equal(hub.setTyping(3, false), true);
  assert.deepEqual(ofType(1, 'typing').at(-1).nicks, ['bob']);
  assert.equal(hub.setTyping(3, false), false);
});

test('typing is cleared when the typist leaves or disconnects, and timers are cancelled', () => {
  const { hub, clock, connect, ofType } = setup();
  connect(1, 'alice');
  connect(2, 'bob');
  hub.join(1, 'lobby');
  hub.join(2, 'lobby');

  hub.setTyping(2, true);
  hub.join(2, 'retro');
  assert.deepEqual(ofType(1, 'typing').at(-1).nicks, []);
  assert.equal(clock.pending(), 0);

  hub.join(2, 'lobby');
  hub.setTyping(2, true);
  hub.remove(2);
  assert.deepEqual(hub.typingIn('lobby'), []);
  assert.equal(clock.pending(), 0);
  clock.advance(10000); // nothing fires for the departed client
});

test('typing outside a room is ignored', () => {
  const { hub, connect } = setup();
  connect(1, 'alice');
  assert.equal(hub.setTyping(1, true), false);
});

test('rate bucket allows a burst then refills over time', () => {
  let t = 0;
  const bucket = createBucket({ capacity: 3, perSecond: 1, now: () => t });
  assert.deepEqual([bucket.take(), bucket.take(), bucket.take(), bucket.take()], [true, true, true, false]);
  t += 999;
  assert.equal(bucket.take(), false);
  t += 1;
  assert.equal(bucket.take(), true);
  t += 60_000;
  assert.deepEqual([bucket.take(), bucket.take(), bucket.take(), bucket.take()], [true, true, true, false]);
});

test('a reconnect with the same session token takes over the stale connection', () => {
  const { hub, connect, ofType } = setup();
  let kicked = false;
  hub.add(1, () => {}, () => (kicked = true));
  hub.claimNick(1, 'alice', 'token-aaaaaaaaaaaaaaaa');
  hub.join(1, 'lobby');
  connect(2, 'bob');
  hub.join(2, 'lobby');

  connect(3);
  assert.equal(hub.claimNick(3, 'alice').code, 'nick_taken', 'no token: refused');
  assert.equal(hub.claimNick(3, 'alice', 'token-bbbbbbbbbbbbbbbb').code, 'nick_taken', 'wrong token: refused');
  assert.equal(kicked, false);

  const result = hub.claimNick(3, 'alice', 'token-aaaaaaaaaaaaaaaa');
  assert.deepEqual(result, { ok: true, replaced: true });
  assert.equal(kicked, true);
  assert.equal(hub.get(1), undefined);
  assert.deepEqual(hub.members('lobby'), ['bob']);
  assert.deepEqual(ofType(2, 'presence').at(-1).event, { kind: 'quit', nick: 'alice' });
});
