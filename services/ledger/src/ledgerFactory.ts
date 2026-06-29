import { InMemoryLedger, type Ledger } from './index.js';
import { TigerBeetleLedger } from './tigerbeetleLedger.js';

/** Build the authoritative ledger impl for the ledger service process. */
export async function createLedgerBackend(): Promise<Ledger> {
  const addr = process.env.TIGERBEETLE_ADDRESS;
  if (addr) {
    const tb = new TigerBeetleLedger(addr);
    await tb.init();
    // eslint-disable-next-line no-console
    console.log(`[ledger] TigerBeetle @ ${addr}`);
    return tb;
  }
  // eslint-disable-next-line no-console
  console.log('[ledger] InMemoryLedger (set TIGERBEETLE_ADDRESS for durable storage)');
  return new InMemoryLedger();
}
