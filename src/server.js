// Entry point: `npm start`.
import { createApp } from './app.js';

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
