import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool } from './pool.js';

const SQL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'sql');

export async function migrate(): Promise<void> {
  const sql = readFileSync(join(SQL_DIR, '001_init.sql'), 'utf8');
  await getPool().query(sql);
}
