#!/usr/bin/env tsx
import { migrate, seedCatalogIfEmpty, catalogCount, loadCatalog } from '../packages/db/src/index.js';
import { TABLE_CATALOG, TOURNAMENT_CATALOG } from '../apps/game-server/src/engine/tableScripts.js';

async function main() {
  await migrate();
  const seeded = await seedCatalogIfEmpty(TABLE_CATALOG, TOURNAMENT_CATALOG);
  const n = await catalogCount();
  const rows = await loadCatalog();
  console.log('postgres ok', { seeded, n, sample: (rows[0] as { id?: string })?.id });
}
main().catch((e) => { console.error(e); process.exit(1); });
