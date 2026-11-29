// Glue between WebSocket connections, the protocol, the hub and the database.
import { WebSocketServer } from 'ws';
import { parseClientFrame, ProtocolError, MAX_FRAME_BYTES } from './protocol.js';
import { createBucket } from './rate.js';
import { HISTORY_PAGE } from './db.js';

export const MAX_ROOMS = 100;
const CATCHUP_LIMIT = 200;

export function attachSockets(server, { db, hub, heartbeatMs = 30000, now = Date.now }) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_FRAME_BYTES });
  let nextId = 1;

  const roomList = () => {
    const counts = hub.counts();
    return db.listRooms().map((name) => ({ name, count: counts[name] ?? 0 }));
  };
  const broadcastRooms = () => hub.broadcastAll({ type: 'rooms', rooms: roomList() });

  wss.on('connection', (ws) => {
    const id = nextId++;
    const send = (frame) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
    };
    const error = (code, message) => send({ type: 'error', code, message });
    const client = hub.add(id, send, () => ws.terminate());
    const frames = createBucket({ capacity: 30, perSecond: 10, now });
    const says = createBucket({ capacity: 6, perSecond: 1.5, now });

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw, isBinary) => {
      try {
        handle(raw, isBinary);
      } catch (err) {
        console.error('[relay] error handling frame:', err);
        error('server_error', 'Something went wrong on the server.');
      }
    });

    function handle(raw, isBinary) {
      if (!frames.take()) return error('slow_down', 'Too many messages. Slow down a little.');
      let cmd;
      try {
        if (isBinary) throw new ProtocolError('bad_frame', 'Frames must be text.');
        cmd = parseClientFrame(raw);
      } catch (err) {
        if (err instanceof ProtocolError) return error(err.code, err.message);
        throw err;
      }

      if (cmd.type === 'hello') {
        const result = hub.claimNick(id, cmd.nick, cmd.token);
        if (!result.ok) return error(result.code, result.message);
        send({ type: 'welcome', nick: cmd.nick, rooms: roomList() });
        if (result.replaced) broadcastRooms();
        return;
      }
      if (!client.nick) return error('no_nick', 'Say hello with a nickname first.');

      switch (cmd.type) {
        case 'join': {
          const isNew = !db.hasRoom(cmd.room);
          if (isNew && db.listRooms().length >= MAX_ROOMS) {
            return error('too_many_rooms', 'No more rooms can be created right now.');
          }
          if (isNew) db.createRoom(cmd.room);
          hub.join(id, cmd.room);

          let history;
          let mode = 'page';
          let hasMore = false;
          if (cmd.afterId != null && cmd.afterId <= db.latestId(cmd.room)) {
            const missed = db.since(cmd.room, cmd.afterId, CATCHUP_LIMIT + 1);
            if (missed.length <= CATCHUP_LIMIT) {
              history = missed;
              mode = 'catchup';
            }
          }
          if (!history) {
            ({ messages: history, hasMore } = db.history(cmd.room, { limit: HISTORY_PAGE }));
          }
          send({
            type: 'joined',
            room: cmd.room,
            members: hub.members(cmd.room),
            typing: hub.typingIn(cmd.room).filter((n) => n !== client.nick),
            history,
            hasMore,
            mode,
          });
          broadcastRooms();
          return;
        }
        case 'say': {
          if (!client.room) return error('no_room', 'Join a room first.');
          if (!says.take()) return error('slow_down', 'You are sending messages too quickly.');
          const message = db.addMessage(client.room, client.nick, cmd.text);
          hub.setTyping(id, false);
          hub.broadcast(client.room, { type: 'message', message });
          return;
        }
        case 'typing': {
          hub.setTyping(id, cmd.active);
          return;
        }
        case 'history': {
          if (!client.room) return error('no_room', 'Join a room first.');
          const page = db.history(client.room, { beforeId: cmd.beforeId, limit: HISTORY_PAGE });
          send({ type: 'older', room: client.room, messages: page.messages, hasMore: page.hasMore });
          return;
        }
      }
    }

    ws.on('close', () => {
      const hadRoom = Boolean(client.room);
      hub.remove(id);
      if (hadRoom) broadcastRooms();
    });
    ws.on('error', () => ws.terminate());
  });

  // Drop connections that stop answering pings, so presence doesn't go stale.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    wss,
    roomList,
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}
