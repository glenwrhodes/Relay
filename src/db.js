// SQLite storage for rooms and message history.
import Database from 'better-sqlite3';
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
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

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
  };

  const createdAt = now();
  db.transaction(() => {
    for (const name of DEFAULT_ROOMS) stmt.insertRoom.run(name, createdAt);
  })();

  return {
    raw: db,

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
      return { messages: rows.slice(0, limit).reverse(), hasMore };
    },

    /** Messages newer than `afterId`, oldest first (used to catch up after a reconnect). */
    since(room, afterId, limit = 200) {
      return stmt.after.all(room, afterId, limit);
    },

    /** Id of the newest message in a room, or 0 if it has none. */
    latestId(room) {
      return stmt.latestId.get(room).id ?? 0;
    },

    close() {
      db.close();
    },
  };
}
