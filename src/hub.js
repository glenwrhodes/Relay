// In-memory live state: connected clients, who is in which room, and who is typing.
// No network or database code here; each client is just { id, send(frame) }.

export const TYPING_TTL_MS = 5000;

export class Hub {
  constructor({ typingTtl = TYPING_TTL_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.typingTtl = typingTtl;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.clients = new Map(); // id -> { id, send, nick, room }
    this.nicks = new Map(); // lowercased nick -> id
    this.rooms = new Map(); // room -> Set<id>
    this.typing = new Map(); // room -> Map<id, timer>
  }

  /** `kick` is called if a reconnecting session takes this client's place. */
  add(id, send, kick = () => {}) {
    const client = { id, send, kick, nick: null, room: null, token: null };
    this.clients.set(id, client);
    return client;
  }

  get(id) {
    return this.clients.get(id);
  }

  /**
   * Give a client its nickname. Nicknames are unique among connected clients, ignoring case.
   * If the name is held by a stale connection from the same browser session (same token),
   * that old connection is dropped and this one takes over.
   */
  claimNick(id, nick, token = null) {
    const client = this.clients.get(id);
    if (!client) return { ok: false, code: 'gone' };
    if (client.nick) return { ok: false, code: 'already_named', message: 'You already have a nickname.' };
    const key = nick.toLowerCase();
    let replaced = false;
    const holderId = this.nicks.get(key);
    if (holderId !== undefined) {
      const holder = this.clients.get(holderId);
      if (!token || holder.token !== token) {
        return { ok: false, code: 'nick_taken', message: `The nickname ${nick} is already in use.` };
      }
      this.remove(holderId);
      holder.kick();
      replaced = true;
    }
    this.nicks.set(key, id);
    client.nick = nick;
    client.token = token;
    return { ok: true, replaced };
  }

  /** Sorted nicknames of everyone in a room. */
  members(room) {
    const ids = this.rooms.get(room);
    if (!ids) return [];
    return [...ids]
      .map((id) => this.clients.get(id).nick)
      .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  }

  /** Live member count per room name. */
  counts() {
    const out = {};
    for (const [room, ids] of this.rooms) out[room] = ids.size;
    return out;
  }

  /**
   * Move a client into `room`, leaving its current room (one room at a time).
   * Broadcasts presence to both rooms. Returns the room it left, if any.
   */
  join(id, room) {
    const client = this.clients.get(id);
    if (!client || !client.nick) return null;
    if (client.room === room) return null;
    const left = client.room;
    if (left) this.#leaveRoom(client, 'leave');

    if (!this.rooms.has(room)) this.rooms.set(room, new Set());
    this.rooms.get(room).add(id);
    client.room = room;
    this.#presence(room, { kind: 'join', nick: client.nick }, id);
    return left;
  }

  /** Forget a client entirely (socket closed). */
  remove(id) {
    const client = this.clients.get(id);
    if (!client) return;
    if (client.room) this.#leaveRoom(client, 'quit');
    if (client.nick) this.nicks.delete(client.nick.toLowerCase());
    this.clients.delete(id);
  }

  /**
   * Mark a client as typing (refreshing its expiry) or not typing.
   * Broadcasts the room's typing list only when it actually changes.
   */
  setTyping(id, active) {
    const client = this.clients.get(id);
    if (!client || !client.room) return false;
    const room = client.room;
    let roomTyping = this.typing.get(room);
    const existing = roomTyping?.get(id);

    if (!active) {
      if (existing === undefined) return false;
      this.clearTimer(existing);
      roomTyping.delete(id);
      if (roomTyping.size === 0) this.typing.delete(room);
      this.#broadcastTyping(room);
      return true;
    }

    if (!roomTyping) {
      roomTyping = new Map();
      this.typing.set(room, roomTyping);
    }
    if (existing !== undefined) this.clearTimer(existing);
    const timer = this.setTimer(() => this.setTyping(id, false), this.typingTtl);
    timer?.unref?.();
    roomTyping.set(id, timer);
    if (existing === undefined) {
      this.#broadcastTyping(room);
      return true;
    }
    return false;
  }

  /** Nicknames currently typing in a room, sorted. */
  typingIn(room) {
    const roomTyping = this.typing.get(room);
    if (!roomTyping) return [];
    return [...roomTyping.keys()].map((id) => this.clients.get(id).nick).sort();
  }

  /** Send a frame to everyone in a room (optionally skipping one client id). */
  broadcast(room, frame, exceptId = null) {
    const ids = this.rooms.get(room);
    if (!ids) return;
    for (const id of ids) if (id !== exceptId) this.clients.get(id).send(frame);
  }

  /** Send a frame to every client that has a nickname. */
  broadcastAll(frame) {
    for (const client of this.clients.values()) if (client.nick) client.send(frame);
  }

  /** Clear all typing timers (shutdown). */
  dispose() {
    for (const roomTyping of this.typing.values()) for (const t of roomTyping.values()) this.clearTimer(t);
    this.typing.clear();
  }

  #leaveRoom(client, kind) {
    const room = client.room;
    const roomTyping = this.typing.get(room);
    if (roomTyping?.has(client.id)) {
      this.clearTimer(roomTyping.get(client.id));
      roomTyping.delete(client.id);
      if (roomTyping.size === 0) this.typing.delete(room);
      this.#broadcastTyping(room, client.id);
    }
    const ids = this.rooms.get(room);
    ids.delete(client.id);
    if (ids.size === 0) this.rooms.delete(room);
    client.room = null;
    this.#presence(room, { kind, nick: client.nick });
  }

  #presence(room, event, exceptId = null) {
    this.broadcast(room, { type: 'presence', room, members: this.members(room), event }, exceptId);
  }

  #broadcastTyping(room, exceptId = null) {
    this.broadcast(room, { type: 'typing', room, nicks: this.typingIn(room) }, exceptId);
  }
}
