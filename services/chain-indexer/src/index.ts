// @pixelpoker/chain-indexer — entry point.
// Watches PaymentVault Deposit/Withdraw events (viem) and drives a LedgerSink.
// Run directly:  tsx src/index.ts   (env below)
//
// Env:
//   RPC_URL          RPC endpoint               (default http://127.0.0.1:8545)
//   VAULT_ADDRESS    deployed PaymentVault      (REQUIRED)
//   CONFIRMATIONS    blocks behind head = final (default 1 — Anvil; raise for prod)
//   POLL_INTERVAL_MS poll cadence               (default 1500)
//   FROM_BLOCK       first block to scan        (default: current head)
import { resolveLedger } from '@pixelpoker/ledger';
import { startIndexer } from './indexer.js';
import { ConsoleLedgerSink, type LedgerSink } from './sink.js';
import { RemoteLedgerSink } from './ledgerSink.js';

export { startIndexer } from './indexer.js';
export type { StartIndexerOptions, IndexerHandle } from './indexer.js';
export { ConsoleLedgerSink } from './sink.js';
export { RemoteLedgerSink } from './ledgerSink.js';
export type { LedgerSink, DepositCredit, WithdrawalPost } from './sink.js';

async function main(): Promise<void> {
  const vaultAddress = process.env.VAULT_ADDRESS;
  if (!vaultAddress) throw new Error('VAULT_ADDRESS is required');
  const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8545';

  // Drive the SHARED ledger when LEDGER_URL is set; else just log (standalone demo).
  const sink: LedgerSink = process.env.LEDGER_URL
    ? new RemoteLedgerSink(resolveLedger())
    : new ConsoleLedgerSink();

  const handle = await startIndexer({
    rpcUrl,
    vaultAddress: vaultAddress as `0x${string}`,
    sink,
    confirmations: Number(process.env.CONFIRMATIONS ?? 1),
    pollIntervalMs: Number(process.env.POLL_INTERVAL_MS ?? 1500),
    fromBlock: process.env.FROM_BLOCK ? BigInt(process.env.FROM_BLOCK) : undefined,
  });

  console.log(`[chain-indexer] watching ${vaultAddress} on ${rpcUrl}`);
  console.log(`[chain-indexer] confirmations=${process.env.CONFIRMATIONS ?? 1}`);

  const shutdown = () => {
    handle.stop();
    clearInterval(keepAlive);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // The indexer's internal poll timer is unref'd (so tests/CLIs exit cleanly). As a
  // long-running SERVICE we must keep the event loop alive ourselves.
  const keepAlive = setInterval(() => {}, 1 << 30);
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  main().catch((e) => {
    console.error('[chain-indexer] fatal:', e);
    process.exit(1);
  });
}
