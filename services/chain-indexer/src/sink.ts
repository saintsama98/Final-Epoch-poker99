// ─────────────────────────────────────────────────────────────────────────────
// LedgerSink — the pluggable boundary between the chain-indexer and the chip ledger.
// The indexer decodes/normalizes on-chain events; the sink is where they become ledger
// movements. Keeping this an interface means the indexer is testable in isolation and
// the real implementation (TigerBeetle, in services/ledger) can be swapped in without
// touching event-decoding logic. Both methods must be IDEMPOTENT on (txHash, logIndex):
// the indexer dedupes in-memory, but a restart can replay, so the ledger must no-op on
// a duplicate idempotency key.
// ─────────────────────────────────────────────────────────────────────────────

/** A confirmed Deposit, normalized to canonical 6-decimal chip units. */
export interface DepositCredit {
  user: `0x${string}`;
  token: `0x${string}`;
  /** Amount in canonical CHIP_DECIMALS (6) units — what the ledger credits. */
  chipUnits: bigint;
  /** Raw on-chain token amount (token-native decimals), for audit/reconciliation. */
  rawAmount: bigint;
  txHash: `0x${string}`;
  logIndex: number;
  blockNumber: number;
}

/** A confirmed Withdraw — posts (finalizes) the pending ledger debit made at request time. */
export interface WithdrawalPost {
  user: `0x${string}`;
  token: `0x${string}`;
  chipUnits: bigint;
  rawAmount: bigint;
  /** Voucher nonce — the ledger correlates this to the pending withdrawal it created. */
  nonce: bigint;
  txHash: `0x${string}`;
  logIndex: number;
  blockNumber: number;
}

export interface LedgerSink {
  /** Credit chips for a confirmed deposit. Must be idempotent on (txHash, logIndex). */
  creditDeposit(credit: DepositCredit): Promise<void> | void;
  /** Post the pending debit for a confirmed withdrawal. Must be idempotent on (txHash, logIndex). */
  postWithdrawal(post: WithdrawalPost): Promise<void> | void;
}

/** Default sink: logs to the console. Replace with the TigerBeetle-backed ledger sink. */
export class ConsoleLedgerSink implements LedgerSink {
  creditDeposit(c: DepositCredit): void {
    console.log(
      `[ledger] CREDIT  user=${c.user} token=${c.token} chips=${c.chipUnits} ` +
        `(raw=${c.rawAmount}) @ block ${c.blockNumber} key=${c.txHash}:${c.logIndex}`,
    );
  }

  postWithdrawal(w: WithdrawalPost): void {
    console.log(
      `[ledger] POST    user=${w.user} token=${w.token} chips=${w.chipUnits} ` +
        `(raw=${w.rawAmount}) nonce=${w.nonce} @ block ${w.blockNumber} key=${w.txHash}:${w.logIndex}`,
    );
  }
}
