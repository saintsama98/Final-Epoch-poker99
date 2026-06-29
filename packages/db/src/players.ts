import { getPool } from './pool.js';

export async function touchPlayer(walletAddress: string, displayName?: string | null): Promise<void> {
  const addr = walletAddress.toLowerCase();
  await getPool().query(
    `INSERT INTO players (wallet_address, display_name, last_seen_at)
     VALUES ($1, $2, now())
     ON CONFLICT (wallet_address)
     DO UPDATE SET
       display_name = COALESCE(EXCLUDED.display_name, players.display_name),
       last_seen_at = now()`,
    [addr, displayName ?? null],
  );
}

export async function getPlayer(walletAddress: string): Promise<{ walletAddress: string; displayName: string | null } | null> {
  const r = await getPool().query<{ wallet_address: string; display_name: string | null }>(
    'SELECT wallet_address, display_name FROM players WHERE wallet_address = $1',
    [walletAddress.toLowerCase()],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { walletAddress: row.wallet_address, displayName: row.display_name };
}
