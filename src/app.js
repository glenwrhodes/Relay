// Builds the HTTP server, static front end, JSON API and WebSocket endpoint.
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { Hub } from './hub.js';
import { attachSockets } from './socket.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp({ dbPath = ':memory:', typingTtl, heartbeatMs } = {}) {
  const db = openDb(dbPath);
  const hub = new Hub({ typingTtl });
  const app = express();
  app.disable('x-powered-by');

  const server = http.createServer(app);
  const sockets = attachSockets(server, { db, hub, heartbeatMs });

  app.get('/api/rooms', (_req, res) => res.json({ rooms: sockets.roomList() }));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.use(
    express.static(PUBLIC_DIR, {
      setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
    })
  );

  return {
    app,
    server,
    db,
    hub,
    listen(port = 0, host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address().port));
      });
    },
    async close() {
      await sockets.close();
      hub.dispose();
      await new Promise((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
