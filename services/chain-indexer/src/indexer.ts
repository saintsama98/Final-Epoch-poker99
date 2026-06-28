// ─────────────────────────────────────────────────────────────────────────────
// chain-indexer core. Watches PaymentVault Deposit/Withdraw events with viem and
// drives a pluggable LedgerSink. Built so it can run against a local Anvil vault with
// zero dependency on the production stack (per INTEGRATION.md "parallel is safe").
//
// ── FINALITY / REORG MODEL ──────────────────────────────────────────────────────
// On Anvil this polls and treats `head - CONFIRMATIONS` as final (CONFIRMATIONS=1 is
// plenty for a single-node devchain). On Polygon PoS PRODUCTION this is NOT enough:
//   • Real finality = Polygon "milestone" (Heimdall/bor checkpoint) finality, ~hundreds
//     of blocks. The production deployment subscribes to Alchemy Address Activity
//     webhooks and only credits/posts once the event reaches milestone finality.
//   • Reorgs: Alchemy re-fires a previously-delivered event with `removed:true`. The
//     indexer MUST reverse the corresponding ledger movement keyed on (txHash, logIndex).
//     The polling path below is a deterministic fallback for local/test; the webhook +
//     `removed:true` reversal path lives in the production deployment of this same sink.
// The idempotency key is `${txHash}:${logIndex}` — deduped here AND (must be) in the sink.
// ─────────────────────────────────────────────────────────────────────────────
import {
  createPublicClient,
  http,
  parseAbi,
  getAddress,
  type PublicClient,
  type Log,
} from 'viem';
import { PAYMENT_VAULT_ABI, toChipUnits } from '@pixelpoker/chain-interface';
import { ConsoleLedgerSink, type LedgerSink } from './sink.js';

// viem parses the human-readable ABI shared on the boundary — single source of truth.
const VAULT_ABI = parseAbi(PAYMENT_VAULT_ABI);
const ERC20_ABI = parseAbi(['function decimals() view returns (uint8)']);

const DEPOSIT_EVENT = VAULT_ABI.find((a) => a.type === 'event' && a.name === 'Deposit')!;
const WITHDRAW_EVENT = VAULT_ABI.find((a) => a.type === 'event' && a.name === 'Withdraw')!;

export interface StartIndexerOptions {
  /** RPC endpoint. Default http://127.0.0.1:8545 (Anvil). */
  rpcUrl?: string;
  /** The deployed PaymentVault address. */
  vaultAddress: `0x${string}`;
  /** Where confirmed events land. Default: ConsoleLedgerSink. */
  sink?: LedgerSink;
  /** Blocks behind head treated as final. Default 1 (Anvil). */
  confirmations?: number;
  /** Poll cadence in ms. Default 1500. */
  pollIntervalMs?: number;
  /** First block to scan. Default: current head (only index new activity). */
  fromBlock?: bigint;
  /** Inject a client (tests). If omitted, one is built from rpcUrl. */
  client?: PublicClient;
}

export interface IndexerHandle {
  /** Run one poll cycle (exposed for deterministic tests). */
  tick(): Promise<void>;
  /** Stop the polling loop. */
  stop(): void;
  /** The (txHash:logIndex) keys processed so far — for assertions/observability. */
  processedKeys(): ReadonlySet<string>;
}

export async function startIndexer(opts: StartIndexerOptions): Promise<IndexerHandle> {
  const vaultAddress = getAddress(opts.vaultAddress);
  const sink = opts.sink ?? new ConsoleLedgerSink();
  const confirmations = BigInt(opts.confirmations ?? 1);
  const pollIntervalMs = opts.pollIntervalMs ?? 1500;

  const client: PublicClient =
    opts.client ??
    createPublicClient({
      transport: http(opts.rpcUrl ?? 'http://127.0.0.1:8545'),
    });

  const processed = new Set<string>();
  const decimalsCache = new Map<string, number>();

  const head = await client.getBlockNumber();
  // Start scanning AT fromBlock (inclusive). lastScanned is the last block already done.
  let lastScanned: bigint = opts.fromBlock !== undefined ? opts.fromBlock - 1n : head;

  async function tokenDecimals(token: `0x${string}`): Promise<number> {
    const key = token.toLowerCase();
    const cached = decimalsCache.get(key);
    if (cached !== undefined) return cached;
    const d = await client.readContract({
      address: token,
      abi: ERC20_ABI,
      functionName: 'decimals',
    });
    const n = Number(d);
    decimalsCache.set(key, n);
    return n;
  }

  function idemKey(log: { transactionHash: `0x${string}` | null; logIndex: number | null }): string {
    return `${log.transactionHash}:${log.logIndex}`;
  }

  async function handleDeposit(log: Log<bigint, number, false, typeof DEPOSIT_EVENT>): Promise<void> {
    const key = idemKey(log);
    if (processed.has(key)) return;
    const { user, token, amount } = log.args as {
      user: `0x${string}`;
      token: `0x${string}`;
      amount: bigint;
    };
    const decimals = await tokenDecimals(token);
    const chipUnits = toChipUnits(amount, decimals);
    await sink.creditDeposit({
      user,
      token,
      chipUnits,
      rawAmount: amount,
      txHash: log.transactionHash!,
      logIndex: log.logIndex!,
      blockNumber: Number(log.blockNumber),
    });
    processed.add(key);
  }

  async function handleWithdraw(log: Log<bigint, number, false, typeof WITHDRAW_EVENT>): Promise<void> {
    const key = idemKey(log);
    if (processed.has(key)) return;
    const { user, token, amount, nonce } = log.args as {
      user: `0x${string}`;
      token: `0x${string}`;
      amount: bigint;
      nonce: bigint;
    };
    const decimals = await tokenDecimals(token);
    const chipUnits = toChipUnits(amount, decimals);
    await sink.postWithdrawal({
      user,
      token,
      chipUnits,
      rawAmount: amount,
      nonce,
      txHash: log.transactionHash!,
      logIndex: log.logIndex!,
      blockNumber: Number(log.blockNumber),
    });
    processed.add(key);
  }

  async function tick(): Promise<void> {
    const currentHead = await client.getBlockNumber();
    const safe = currentHead - confirmations; // confirmed (final-enough) tip
    const from = lastScanned + 1n;
    if (safe < from) return; // nothing newly confirmed

    const [deposits, withdrawals] = await Promise.all([
      client.getLogs({ address: vaultAddress, event: DEPOSIT_EVENT, fromBlock: from, toBlock: safe }),
      client.getLogs({ address: vaultAddress, event: WITHDRAW_EVENT, fromBlock: from, toBlock: safe }),
    ]);

    // Order by (block, logIndex) so credits/posts apply in chain order.
    const ordered = [
      ...deposits.map((l) => ({ kind: 'deposit' as const, log: l })),
      ...withdrawals.map((l) => ({ kind: 'withdraw' as const, log: l })),
    ].sort((a, b) => {
      const bd = Number(a.log.blockNumber! - b.log.blockNumber!);
      return bd !== 0 ? bd : (a.log.logIndex ?? 0) - (b.log.logIndex ?? 0);
    });

    for (const item of ordered) {
      if (item.kind === 'deposit') await handleDeposit(item.log as never);
      else await handleWithdraw(item.log as never);
    }

    lastScanned = safe;
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  if (pollIntervalMs > 0) {
    timer = setInterval(() => {
      if (running) return;
      running = true;
      tick()
        .catch((e) => console.error('[chain-indexer] tick error:', e))
        .finally(() => {
          running = false;
        });
    }, pollIntervalMs);
    // Don't keep the event loop alive solely for polling (lets tests/CLIs exit cleanly).
    if (typeof timer === 'object' && 'unref' in timer) (timer as { unref(): void }).unref();
  }

  return {
    tick,
    stop() {
      if (timer) clearInterval(timer);
    },
    processedKeys: () => processed,
  };
}
