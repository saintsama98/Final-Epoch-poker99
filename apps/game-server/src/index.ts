import { Server, RedisPresence, RedisDriver } from 'colyseus';
import { WebSocketTransport } from '@colyseus/ws-transport';
import {
  migrate,
  seedCatalogIfEmpty,
  loadCatalog,
} from '@pixelpoker/db';
import { TableRoom } from './rooms/TableRoom.js';
import {
  TABLE_CATALOG,
  TOURNAMENT_CATALOG,
  setCatalogCache,
  type TableConfig,
} from './engine/tableScripts.js';

// ─────────────────────────────────────────────────────────────────────────────
// Game-server entrypoint. One registered room TYPE ('table'); `filterBy(['tableId'])`
// makes each distinct tableId reuse a single room instance. With REDIS_URL set, Colyseus
// uses Redis presence/driver so multiple processes can share room discovery (beta-ready).
// ─────────────────────────────────────────────────────────────────────────────

const PORT = Number(process.env.PORT ?? 2567);
const REDIS_URL = process.env.REDIS_URL;

async function bootstrapCatalog(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    // eslint-disable-next-line no-console
    console.log('[game-server] DATABASE_URL unset — using baked-in table catalog');
    return;
  }
  await migrate();
  const seeded = await seedCatalogIfEmpty(TABLE_CATALOG, TOURNAMENT_CATALOG);
  const rows = await loadCatalog();
  setCatalogCache(rows as unknown as TableConfig[]);
  // eslint-disable-next-line no-console
  console.log(`[game-server] catalog from Postgres (${rows.length} tables${seeded ? ', seeded' : ''})`);
}

async function main(): Promise<void> {
  await bootstrapCatalog();

  const serverOpts: ConstructorParameters<typeof Server>[0] = {
    transport: new WebSocketTransport({}),
  };

  if (REDIS_URL) {
    serverOpts.presence = new RedisPresence(REDIS_URL);
    serverOpts.driver = new RedisDriver(REDIS_URL);
    // eslint-disable-next-line no-console
    console.log(`[game-server] Redis presence/driver @ ${REDIS_URL}`);
  }

  const gameServer = new Server(serverOpts);
  gameServer.define('table', TableRoom).filterBy(['tableId']);

  await gameServer.listen(PORT);
  // eslint-disable-next-line no-console
  console.log(`[game-server] listening on ws://localhost:${PORT}`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[game-server] failed to start', err);
  process.exit(1);
});
