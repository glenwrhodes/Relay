# Relay

[![CI](https://github.com/glenwrhodes/Relay/actions/workflows/ci.yml/badge.svg)](https://github.com/glenwrhodes/Relay/actions/workflows/ci.yml)

Real-time chat with rooms, typing indicators and history, in a late-90s desktop chat client look.

Node + Express + WebSockets (`ws`) + SQLite (Node's built-in `node:sqlite`), with a plain HTML/CSS/JS front end. There's no build step and no native module, so `npm install` never compiles anything and needs no build tools on any OS.

Repository: https://github.com/glenwrhodes/Relay

## Run it

Needs Node.js 22.13 or newer.

```sh
git clone https://github.com/glenwrhodes/Relay.git
cd Relay
npm install
npm start
```

Open http://localhost:3000, pick a nickname, and you're in `#lobby`. Open a second browser window (or a private window) with another nickname to chat with yourself.

- `PORT=3001 npm start` uses another port.
- `RELAY_DB=path/to/file.db npm start` uses another database file (default `data/relay.db`).

### Demo backlog (for recordings)

```sh
npm run seed              # adds a short backlog to an empty database
npm run seed -- --reset   # replaces all existing messages with the backlog
```

Handy for recording: `http://localhost:3000/?nick=kate#retro` connects as `kate` straight into `#retro` with no dialog. Each browser tab remembers its own nickname until the tab is closed.

## Using it

- Click a room on the left to switch to it. You're in one room at a time.
- **Join Room…** or `/join #name` switches to a room, creating it if it's new. Room names are 1–24 lowercase letters, digits or `-`.
- Scroll to the top of the chat to load older messages.
- `/help` lists commands. Start a message with `//` to send a literal `/`.
- If the connection drops, Relay reconnects by itself and shows what you missed.

## Tests

```sh
npm test                 # unit + integration tests (node:test)
npm run check:browser    # two headless browsers driving a real server
```

`check:browser` starts its own server on a free port with a throwaway seeded database in the temp folder. It saves screenshots there and stops the server when it's done. It uses Playwright's Chromium if that's installed, otherwise the newest headless Chromium already in `%LOCALAPPDATA%\ms-playwright` (or set `RELAY_CHROMIUM` to a browser path).

[GitHub Actions](https://github.com/glenwrhodes/Relay/actions/workflows/ci.yml) runs `npm ci` and `npm test` on Ubuntu and Windows (Node 22) for every push and pull request. It's a check only: nothing is released or deployed. The browser check is not part of CI.

## How it's built

```
src/
  server.js    entry point (npm start)
  app.js       createApp({ dbPath }): Express, static files, /api/rooms, /healthz
  socket.js    WebSocket glue: frames -> protocol -> hub/db -> broadcasts
  protocol.js  parses and validates client frames (pure)
  hub.js       live state: connections, rooms, presence, typing timers (pure)
  db.js        SQLite schema and queries: rooms, messages, paged history
  rate.js      per-connection flood limit
public/
  index.html  style.css  favicon.svg
  js/client.js   the browser client
  js/format.js   display helpers (typing line, nick colours, input parsing)
scripts/
  seed.js  browser-check.js
test/
```

### Wire protocol (JSON over `/ws`)

| Client → server | |
| --- | --- |
| `hello {nick, token?}` | Claim a nickname. `token` is a per-tab session id, so a reconnect can take over its own stale connection. |
| `join {room, afterId?}` | Switch rooms. With `afterId`, get only the messages after it (catch-up after a reconnect). |
| `say {text}` | Send a message (500 characters max). |
| `typing {active}` | Typing started or stopped. The server expires it after 5s without a refresh. |
| `history {beforeId}` | Load the 50 messages before this id. |

| Server → client | |
| --- | --- |
| `welcome {nick, rooms}` | Nickname accepted. |
| `joined {room, members, typing, history, hasMore, mode}` | Now in a room. `mode` is `page` or `catchup`. |
| `message {message}` | A new message in your room. |
| `older {room, messages, hasMore}` | A page of older history. |
| `presence {room, members, event}` | Someone joined, left or quit. |
| `typing {room, nicks}` | Who is typing in your room. |
| `rooms {rooms}` | Room list with live member counts. |
| `error {code, message}` | Something was refused. The connection stays open. |

---

© 2026 Tiny Moosh Games Inc. All rights reserved.
