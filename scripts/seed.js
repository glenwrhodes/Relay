// Fills the rooms with a short, ordinary-looking backlog so history is visible on first load.
//   npm run seed               seeds data/relay.db if it has no messages yet
//   npm run seed -- --reset    deletes all existing messages first
import { pathToFileURL } from 'node:url';
import { openDb } from '../src/db.js';

// [room, nick, text, day, "HH:MM"]  day 0 is today once it's past 11:00, otherwise
// yesterday, so every line is in the past; day -1 is the evening before day 0.
export const BACKLOG = [
  ['lobby', 'tom', 'anyone around?', -1, '19:40'],
  ['lobby', 'maya', 'yep, just finished dinner', -1, '19:42'],
  ['lobby', 'tom', 'did the update go out today?', -1, '19:43'],
  ['lobby', 'maya', 'it did, around 4. no complaints so far', -1, '19:45'],
  ['lobby', 'priya', 'nice work, both of you', -1, '19:49'],
  ['lobby', 'tom', 'going to call it a night. see you tomorrow', -1, '20:02'],

  ['retro', 'jordan', 'found my old cd binder in the attic', -1, '21:15'],
  ['retro', 'maya', "what's in it?", -1, '21:17'],
  ['retro', 'jordan', 'mostly burned mixes with sharpie labels', -1, '21:18'],
  ['retro', 'maya', "that's a time capsule", -1, '21:19'],
  ['retro', 'jordan', 'one is just labelled "summer" and nothing else', -1, '21:21'],

  ['lobby', 'sam', 'morning all', 0, '09:02'],
  ['lobby', 'priya', 'morning sam', 0, '09:04'],
  ['lobby', 'sam', 'coffee machine on 3 is broken again', 0, '09:05'],
  ['lobby', 'priya', 'of course it is', 0, '09:05'],
  ['lobby', 'jordan', "there's a kettle in the kitchen on 2", 0, '09:08'],

  ['random', 'lena', 'anyone watched anything good lately?', 0, '10:31'],
  ['random', 'sam', 'started a documentary about lighthouses last night. weirdly gripping', 0, '10:36'],
  ['random', 'lena', 'ha, send me the name', 0, '10:37'],
  ['random', 'sam', 'will do when I find it', 0, '10:39'],
];

/** Local midnight of "day 0": today if it's past 11:00, otherwise yesterday. */
export function anchorDay(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (now < d.getTime() + 11 * 60 * 60 * 1000) d.setDate(d.getDate() - 1);
  return d;
}

export function backlogTimes(now) {
  const day0 = anchorDay(now);
  return BACKLOG.map(([room, nick, text, day, hhmm]) => {
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(day0);
    d.setDate(d.getDate() + day);
    d.setHours(h, m, 0, 0);
    return { room, nick, text, ts: d.getTime() };
  });
}

export function seed(db, { now = Date.now(), reset = false } = {}) {
  const count = db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
  if (count > 0 && !reset) return { seeded: 0, existing: count };
  db.raw.transaction(() => {
    if (reset) db.raw.exec('DELETE FROM messages');
    for (const { room, nick, text, ts } of backlogTimes(now)) {
      db.createRoom(room);
      db.addMessage(room, nick, text, ts);
    }
  })();
  return { seeded: BACKLOG.length, existing: 0 };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dbPath = process.env.RELAY_DB || 'data/relay.db';
  const reset = process.argv.includes('--reset');
  const db = openDb(dbPath);
  const result = seed(db, { reset });
  db.close();
  if (result.seeded) {
    console.log(`Seeded ${result.seeded} messages into ${dbPath}.`);
  } else {
    console.log(`${dbPath} already has ${result.existing} messages; nothing changed.`);
    console.log('To replace them with the demo backlog: npm run seed -- --reset');
  }
}
