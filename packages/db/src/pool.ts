import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? 'postgresql://poker:poker@127.0.0.1:5432/poker';
}

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl() });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
