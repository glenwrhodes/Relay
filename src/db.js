// SQLite storage for rooms and message history.
// Uses the SQLite built into Node (node:sqlite, Node 22.13+), so there is no native
// module to download or compile on install.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_ROOMS = ['lobby', 'random', 'retro'];
export const HISTORY_PAGE = 50;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS rooms (
    name       TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    room  TEXT    NOT NULL REFERENCES rooms(name),
    nick  TEXT    NOT NULL,
    text  TEXT    NOT NULL,
    ts    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_room_id ON messages(room, id);
`;

/**
 * Open (or create) the database and return a small storage API.
 * Pass ':memory:' for a throwaway database (tests).
 */
export function openDb(dbPath = ':memory:', { now = Date.now } = {}) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);

  /** Run fn inside one transaction; roll back if it throws. */
  function transaction(fn) {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const stmt = {
    insertRoom: db.prepare('INSERT OR IGNORE INTO rooms (name, created_at) VALUES (?, ?)'),
    hasRoom: db.prepare('SELECT 1 FROM rooms WHERE name = ?'),
    listRooms: db.prepare('SELECT name FROM rooms ORDER BY rowid'),
    insertMessage: db.prepare('INSERT INTO messages (room, nick, text, ts) VALUES (?, ?, ?, ?)'),
    latest: db.prepare('SELECT id, room, nick, text, ts FROM messages WHERE room = ? ORDER BY id DESC LIMIT ?'),
    before: db.prepare(
      'SELECT id, room, nick, text, ts FROM messages WHERE room = ? AND id < ? ORDER BY id DESC LIMIT ?'
    ),
    after: db.prepare(
      'SELECT id, room, nick, text, ts FROM messages WHERE room = ? AND id > ? ORDER BY id ASC LIMIT ?'
    ),
    latestId: db.prepare('SELECT MAX(id) AS id FROM messages WHERE room = ?'),
    countMessages: db.prepare('SELECT COUNT(*) AS n FROM messages'),
  };

  // node:sqlite rows have a null prototype; hand out ordinary objects.
  const toMessage = (r) => ({ id: r.id, room: r.room, nick: r.nick, text: r.text, ts: r.ts });

  const createdAt = now();
  transaction(() => {
    for (const name of DEFAULT_ROOMS) stmt.insertRoom.run(name, createdAt);
  });

  return {
    transaction,

    /** Create a room if it doesn't exist. Returns true if it was newly created. */
    createRoom(name) {
      return stmt.insertRoom.run(name, now()).changes === 1;
    },

    hasRoom(name) {
      return Boolean(stmt.hasRoom.get(name));
    },

    listRooms() {
      return stmt.listRooms.all().map((r) => r.name);
    },

    /** Store a message and return it as saved (with id and server timestamp). */
    addMessage(room, nick, text, ts = now()) {
      const info = stmt.insertMessage.run(room, nick, text, ts);
      return { id: Number(info.lastInsertRowid), room, nick, text, ts };
    },

    /**
     * A page of history, oldest first.
     * - no beforeId: the newest `limit` messages
     * - beforeId:    the `limit` messages just older than that id
     * `hasMore` says whether anything older exists beyond this page.
     */
    history(room, { beforeId = null, limit = HISTORY_PAGE } = {}) {
      const rows =
        beforeId == null ? stmt.latest.all(room, limit + 1) : stmt.before.all(room, beforeId, limit + 1);
      const hasMore = rows.length > limit;
      return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore };
    },

    /** Messages newer than `afterId`, oldest first (used to catch up after a reconnect). */
    since(room, afterId, limit = 200) {
      return stmt.after.all(room, afterId, limit).map(toMessage);
    },

    /** Id of the newest message in a room, or 0 if it has none. */
    latestId(room) {
      return stmt.latestId.get(room).id ?? 0;
    },

    countMessages() {
      return stmt.countMessages.get().n;
    },

    /** Delete every message (used by `npm run seed -- --reset`). */
    clearMessages() {
      db.exec('DELETE FROM messages');
    },

    close() {
      db.close();
    },
  };
}
