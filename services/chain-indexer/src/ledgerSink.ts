import type { Ledger } from '@pixelpoker/ledger';
import type { DepositCredit, LedgerSink, WithdrawalPost } from './sink.js';

// ─────────────────────────────────────────────────────────────────────────────
// RemoteLedgerSink — bridges the indexer to the shared ledger. A confirmed on-chain
// Deposit becomes a chip credit; a confirmed Withdraw posts (finalizes) the pending debit
// the API created at request time (keyed by the voucher nonce → ref `wd:${nonce}`).
// Idempotency is enforced by the ledger on the `${txHash}:${logIndex}` ref.
// ─────────────────────────────────────────────────────────────────────────────
export class RemoteLedgerSink implements LedgerSink {
  constructor(private readonly ledger: Ledger) {}

  async creditDeposit(c: DepositCredit): Promise<void> {
    await this.ledger.creditDeposit({
      playerId: c.user, // the depositing wallet == the player id used everywhere
      units: c.chipUnits,
      ref: `${c.txHash}:${c.logIndex}`,
    });
  }

  async postWithdrawal(w: WithdrawalPost): Promise<void> {
    await this.ledger.postWithdrawal({ ref: `wd:${w.nonce}` });
  }
}
