import { createHash } from 'node:crypto';
import {
  createClient,
  AccountFlags,
  TransferFlags,
  CreateAccountError,
  CreateTransferError,
  type Client,
} from 'tigerbeetle-node';
import type { Ledger } from './index.js';

// ─────────────────────────────────────────────────────────────────────────────
// TigerBeetleLedger — durable double-entry chip ledger behind the shared Ledger interface.
// System accounts: EXTERNAL (deposits/withdrawals), REVENUE (rake). Player and table
// accounts are created lazily from wallet/table ids. Transfer ids are derived from `ref`
// for idempotency. Withdrawals use two-phase pending → post/void.
// ─────────────────────────────────────────────────────────────────────────────

const LEDGER = 1;
const CODE_EXTERNAL = 10;
const CODE_REVENUE = 11;
const CODE_PLAYER = 1;
const CODE_TABLE = 2;

const ACCOUNT_EXTERNAL = 1n;
const ACCOUNT_REVENUE = 2n;

function accountId(namespace: string, key: string): bigint {
  const h = createHash('sha256').update(`${namespace}:${key.toLowerCase()}`).digest();
  let id = 0n;
  for (let i = 0; i < 16; i++) id = (id << 8n) | BigInt(h[i]!);
  if (id <= 100n) id += 101n;
  return id;
}

function transferId(ref: string, suffix = ''): bigint {
  const h = createHash('sha256').update(`xfer:${ref}${suffix}`).digest();
  let id = 0n;
  for (let i = 0; i < 16; i++) id = (id << 8n) | BigInt(h[i]!);
  return id;
}

function playerIdOf(wallet: string): bigint {
  return accountId('player', wallet);
}

function tableIdOf(tableId: string): bigint {
  return accountId('table', tableId);
}

function availableBalance(acct: {
  debits_posted: bigint;
  credits_posted: bigint;
  debits_pending: bigint;
}): bigint {
  return acct.credits_posted - acct.debits_posted - acct.debits_pending;
}

export class TigerBeetleLedger implements Ledger {
  private client: Client;
  private ready = false;

  constructor(addresses: string | string[]) {
    const replica_addresses = Array.isArray(addresses) ? addresses : [addresses];
    this.client = createClient({ cluster_id: 0n, replica_addresses });
  }

  async init(): Promise<void> {
    if (this.ready) return;
    await this.ensureSystemAccounts();
    this.ready = true;
  }

  destroy(): void {
    this.client.destroy();
  }

  private accountTemplate(id: bigint, code: number, flags: number) {
    return {
      id,
      ledger: LEDGER,
      code,
      flags,
      reserved: 0,
      debits_pending: 0n,
      debits_posted: 0n,
      credits_pending: 0n,
      credits_posted: 0n,
      user_data_128: 0n,
      user_data_64: 0n,
      user_data_32: 0,
      timestamp: 0n,
    };
  }

  private async ensureSystemAccounts(): Promise<void> {
    const accounts = [
      this.accountTemplate(ACCOUNT_EXTERNAL, CODE_EXTERNAL, AccountFlags.history),
      this.accountTemplate(
        ACCOUNT_REVENUE,
        CODE_REVENUE,
        AccountFlags.debits_must_not_exceed_credits | AccountFlags.history,
      ),
    ];
    const results = await this.client.createAccounts(accounts);
    for (const r of results) {
      if (r.result !== CreateAccountError.ok && r.result !== CreateAccountError.exists) {
        throw new Error(`TigerBeetle system account failed: ${r.result}`);
      }
    }
  }

  private async ensurePlayerAccount(playerId: string): Promise<bigint> {
    const id = playerIdOf(playerId);
    const results = await this.client.createAccounts([
      this.accountTemplate(
        id,
        CODE_PLAYER,
        AccountFlags.debits_must_not_exceed_credits | AccountFlags.history,
      ),
    ]);
    for (const r of results) {
      if (r.result !== CreateAccountError.ok && r.result !== CreateAccountError.exists) {
        throw new Error(`TigerBeetle player account failed: ${r.result}`);
      }
    }
    return id;
  }

  private async ensureTableAccount(tableId: string): Promise<bigint> {
    const id = tableIdOf(tableId);
    const results = await this.client.createAccounts([
      this.accountTemplate(
        id,
        CODE_TABLE,
        AccountFlags.debits_must_not_exceed_credits | AccountFlags.history,
      ),
    ]);
    for (const r of results) {
      if (r.result !== CreateAccountError.ok && r.result !== CreateAccountError.exists) {
        throw new Error(`TigerBeetle table account failed: ${r.result}`);
      }
    }
    return id;
  }

  private async transfer(
    ref: string,
    debitId: bigint,
    creditId: bigint,
    amount: bigint,
    flags = 0,
    pendingId = 0n,
    suffix = '',
  ): Promise<boolean> {
    if (amount <= 0n) return true;
    const results = await this.client.createTransfers([
      {
        id: transferId(ref, suffix),
        debit_account_id: debitId,
        credit_account_id: creditId,
        amount,
        pending_id: pendingId,
        user_data_128: 0n,
        user_data_64: 0n,
        user_data_32: 0,
        timeout: 0,
        ledger: LEDGER,
        code: 1,
        flags,
        timestamp: 0n,
      },
    ]);
    if (results.length === 0) return true;
    const r = results[0];
    if (!r) return true;
    if (r.result === CreateTransferError.ok || r.result === CreateTransferError.exists) return true;
    if (
      r.result === CreateTransferError.exceeds_credits ||
      r.result === CreateTransferError.exceeds_debits
    ) {
      return false;
    }
    throw new Error(`TigerBeetle transfer failed (${ref}): ${r.result}`);
  }

  async balanceOf(playerId: string): Promise<bigint> {
    const id = await this.ensurePlayerAccount(playerId);
    const [acct] = await this.client.lookupAccounts([id]);
    if (!acct || acct.id === 0n) return 0n;
    return availableBalance(acct);
  }

  async creditDeposit({ playerId, units, ref }: { playerId: string; units: bigint; ref: string }): Promise<void> {
    const credit = await this.ensurePlayerAccount(playerId);
    await this.transfer(ref, ACCOUNT_EXTERNAL, credit, units);
  }

  async reserveBuyIn({
    playerId,
    tableId,
    units,
    ref,
  }: {
    playerId: string;
    tableId: string;
    units: bigint;
    ref: string;
  }): Promise<boolean> {
    const debit = await this.ensurePlayerAccount(playerId);
    const [acct] = await this.client.lookupAccounts([debit]);
    if (!acct || availableBalance(acct) < units) return false;
    const credit = await this.ensureTableAccount(tableId);
    return this.transfer(ref, debit, credit, units);
  }

  async cashOut({
    playerId,
    tableId,
    units,
    ref,
  }: {
    playerId: string;
    tableId: string;
    units: bigint;
    ref: string;
  }): Promise<void> {
    const credit = await this.ensurePlayerAccount(playerId);
    const debit = await this.ensureTableAccount(tableId);
    await this.transfer(ref, debit, credit, units);
  }

  async recordRake({ tableId, units, ref }: { tableId: string; units: bigint; ref: string }): Promise<void> {
    const debit = await this.ensureTableAccount(tableId);
    await this.transfer(ref, debit, ACCOUNT_REVENUE, units);
  }

  async reserveWithdrawal({
    playerId,
    units,
    ref,
  }: {
    playerId: string;
    units: bigint;
    ref: string;
  }): Promise<boolean> {
    const debit = await this.ensurePlayerAccount(playerId);
    const [acct] = await this.client.lookupAccounts([debit]);
    if (!acct || availableBalance(acct) < units) return false;
    return this.transfer(ref, debit, ACCOUNT_EXTERNAL, units, TransferFlags.pending);
  }

  async postWithdrawal({ ref }: { ref: string }): Promise<void> {
    const pending = transferId(ref);
    await this.transfer(ref, 0n, 0n, 0n, TransferFlags.post_pending_transfer, pending, ':post');
  }

  async voidWithdrawal({ ref }: { ref: string }): Promise<void> {
    const pending = transferId(ref);
    await this.transfer(ref, 0n, 0n, 0n, TransferFlags.void_pending_transfer, pending, ':void');
  }
}
