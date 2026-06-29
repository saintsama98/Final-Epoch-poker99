import { getPool } from './pool.js';

export interface HandHistoryRow {
  handId: string;
  tableId: string;
  handNumber: number;
  result: unknown;
  serverSeed: string | null;
  recordedAt: string;
}

export async function recordHand(args: {
  handId: string;
  tableId: string;
  handNumber: number;
  result: unknown;
  serverSeed?: string | null;
}): Promise<void> {
  await getPool().query(
    `INSERT INTO hand_history (hand_id, table_id, hand_number, result, server_seed)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (hand_id) DO NOTHING`,
    [args.handId, args.tableId, args.handNumber, JSON.stringify(args.result), args.serverSeed ?? null],
  );
}

export async function recentHands(limit = 20): Promise<HandHistoryRow[]> {
  const r = await getPool().query<{
    hand_id: string;
    table_id: string;
    hand_number: number;
    result: unknown;
    server_seed: string | null;
    recorded_at: Date;
  }>(
    `SELECT hand_id, table_id, hand_number, result, server_seed, recorded_at
     FROM hand_history
     ORDER BY recorded_at DESC
     LIMIT $1`,
    [limit],
  );
  return r.rows.map((row) => ({
    handId: row.hand_id,
    tableId: row.table_id,
    handNumber: row.hand_number,
    result: row.result,
    serverSeed: row.server_seed,
    recordedAt: row.recorded_at.toISOString(),
  }));
}

export async function getHand(handId: string): Promise<HandHistoryRow | null> {
  const r = await getPool().query<{
    hand_id: string;
    table_id: string;
    hand_number: number;
    result: unknown;
    server_seed: string | null;
    recorded_at: Date;
  }>(
    `SELECT hand_id, table_id, hand_number, result, server_seed, recorded_at
     FROM hand_history WHERE hand_id = $1`,
    [handId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    handId: row.hand_id,
    tableId: row.table_id,
    handNumber: row.hand_number,
    result: row.result,
    serverSeed: row.server_seed,
    recordedAt: row.recorded_at.toISOString(),
  };
}
