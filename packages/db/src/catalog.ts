import { getPool } from './pool.js';

/** Lobby table JSON — stored as jsonb; shape matches game-server TableConfig. */
export type CatalogConfig = object;

export async function catalogCount(): Promise<number> {
  const r = await getPool().query<{ count: string }>('SELECT COUNT(*)::text AS count FROM table_catalog');
  return Number(r.rows[0]?.count ?? 0);
}

export async function seedCatalog(tables: CatalogConfig[], kind: 'cash' | 'tournament'): Promise<void> {
  const pool = getPool();
  for (const t of tables) {
    const row = t as { id: string };
    await pool.query(
      `INSERT INTO table_catalog (id, kind, config)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, kind = EXCLUDED.kind, updated_at = now()`,
      [row.id, kind, JSON.stringify(t)],
    );
  }
}

export async function seedCatalogIfEmpty(
  cash: CatalogConfig[],
  tournaments: CatalogConfig[],
): Promise<boolean> {
  if ((await catalogCount()) > 0) return false;
  await seedCatalog(cash, 'cash');
  await seedCatalog(tournaments, 'tournament');
  return true;
}

export async function loadCatalog(): Promise<CatalogConfig[]> {
  const r = await getPool().query<{ config: CatalogConfig }>(
    'SELECT config FROM table_catalog WHERE active = true ORDER BY id',
  );
  return r.rows.map((row) => row.config);
}

export async function loadCatalogByKind(kind: 'cash' | 'tournament'): Promise<CatalogConfig[]> {
  const r = await getPool().query<{ config: CatalogConfig }>(
    'SELECT config FROM table_catalog WHERE active = true AND kind = $1 ORDER BY id',
    [kind],
  );
  return r.rows.map((row) => row.config);
}
