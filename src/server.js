// Entry point: `npm start`.

// Relay uses the SQLite built into Node (node:sqlite), available without a flag from 22.13.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Relay needs Node.js 22.13 or newer. This is Node.js ${process.versions.node}.`);
  process.exit(1);
}
const { createApp } = await import('./app.js');

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.RELAY_DB || 'data/relay.db';

const relay = createApp({ dbPath });

relay
  .listen(port)
  .then((actualPort) => {
    console.log(`Relay is running at http://localhost:${actualPort}  (database: ${dbPath})`);
  })
  .catch((err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Try: PORT=3001 npm start`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  relay.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
