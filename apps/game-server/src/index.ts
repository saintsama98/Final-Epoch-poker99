import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { TableRoom } from './rooms/TableRoom.js';

// ─────────────────────────────────────────────────────────────────────────────
// Game-server entrypoint. One registered room TYPE ('table'); `filterBy(['tableId'])`
// makes each distinct tableId reuse a single room instance (so all players choosing the
// same lobby table land at the same felt). Horizontal scale (plan.md §3): add processes
// + a Redis presence/driver so rooms distribute across nodes:
//   new Server({ transport, presence: new RedisPresence(), driver: new RedisDriver() })
// ─────────────────────────────────────────────────────────────────────────────

const PORT = Number(process.env.PORT ?? 2567);

const gameServer = new Server({
  transport: new WebSocketTransport({}),
});

gameServer.define('table', TableRoom).filterBy(['tableId']);

gameServer
  .listen(PORT)
  .then(() => {
    // eslint-disable-next-line no-console
    console.log(`[game-server] listening on ws://localhost:${PORT}`);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[game-server] failed to start', err);
    process.exit(1);
  });
