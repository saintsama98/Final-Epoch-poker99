#!/usr/bin/env tsx
import { createLedgerBackend } from '../services/ledger/src/ledgerFactory.js';

async function main() {
  const ledger = await createLedgerBackend();
  const player = '0xtest' + Date.now();
  await ledger.creditDeposit({ playerId: player, units: 10_000_000n, ref: `dep:${player}` });
  const bal = await ledger.balanceOf(player);
  const ok = await ledger.reserveBuyIn({
    playerId: player,
    tableId: 'oak-room',
    units: 8_000_000n,
    ref: `buy:${player}`,
  });
  const bal2 = await ledger.balanceOf(player);
  console.log('ledger ok', { bal: bal.toString(), buyIn: ok, balAfter: bal2.toString() });
}
main().catch((e) => { console.error(e); process.exit(1); });
