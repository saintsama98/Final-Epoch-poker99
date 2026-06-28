// ─────────────────────────────────────────────────────────────────────────────
// LEDGER — the off-chain money source of truth. Value moves ONLY through here.
//
// Denomination: balances are canonical CHIP UNITS = micro-dollars (1e-6 USD), bigint,
// matching @pixelpoker/chain-interface CHIP_DECIMALS=6. The game engine works in whole
// "table chips" (number, 1 chip = $1); the room converts at the buy-in/cash-out boundary
// (chipsToUnits / unitsToChips below).
//
// Accounting model (conserving, double-entry-ready):
//   deposit:   chain      -> player        (creditDeposit)
//   buy-in:    player     -> table         (reserveBuyIn)
//   cash-out:  table      -> player         (cashOut)
//   rake:      table      -> revenue        (recordRake)
//   withdraw:  player     -> chain          (reserveWithdrawal / postWithdrawal / voidWithdrawal)
//
// This in-memory implementation is the dev/default. The production impl swaps in
// TigerBeetle (two-phase pending transfers, u128 idempotency keys, immutable) behind the
// SAME `Ledger` interface — nothing upstream changes. See plan.md §4.
// ─────────────────────────────────────────────────────────────────────────────

// The shared-ledger transport: a one-process HTTP authority (createLedgerService) plus a
// client (RemoteLedger) that every other process uses so they share ONE balance set.
// (remote.ts only type-imports Ledger from here, so this import has no runtime cycle.)
import { RemoteLedger } from './remote.js';
export { RemoteLedger } from './remote.js';
export { createLedgerService } from './service.js';

export const CHIP_DECIMALS = 6;
const SCALE = 1_000_000n; // 1 table chip ($1) = 1e6 chip units

export function chipsToUnits(chips: number): bigint {
  return BigInt(Math.round(chips)) * SCALE;
}
export function unitsToChips(units: bigint): number {
  return Number(units / SCALE);
}

export interface Ledger {
  /** Off-table balance of a player, in chip units. */
  balanceOf(playerId: string): Promise<bigint>;
  /** Credit a confirmed on-chain deposit. `ref` is the idempotency key (txHash:logIndex). */
  creditDeposit(args: { playerId: string; units: bigint; ref: string }): Promise<void>;
  /** Move chips from a player's balance onto a table. Returns false if insufficient. */
  reserveBuyIn(args: { playerId: string; tableId: string; units: bigint; ref: string }): Promise<boolean>;
  /** Move a seat's remaining chips back to the player's balance. */
  cashOut(args: { playerId: string; tableId: string; units: bigint; ref: string }): Promise<void>;
  /** Take rake from a table into revenue. */
  recordRake(args: { tableId: string; units: bigint; ref: string }): Promise<void>;
  /** Reserve a withdrawal (pending debit) before issuing the on-chain voucher. */
  reserveWithdrawal(args: { playerId: string; units: bigint; ref: string }): Promise<boolean>;
  /** Finalize a withdrawal once redeemed on-chain. */
  postWithdrawal(args: { ref: string }): Promise<void>;
  /** Return reserved funds if the withdrawal voucher was never redeemed/expired. */
  voidWithdrawal(args: { ref: string }): Promise<void>;
}

interface PendingWithdrawal {
  playerId: string;
  units: bigint;
}

/** In-memory, single-process Ledger. Conserving; idempotent on `ref`. Not durable. */
export class InMemoryLedger implements Ledger {
  private balances = new Map<string, bigint>();
  private tableAccounts = new Map<string, bigint>();
  private revenue = 0n;
  private seenRefs = new Set<string>();
  private pending = new Map<string, PendingWithdrawal>();

  private get(map: Map<string, bigint>, key: string): bigint {
    return map.get(key) ?? 0n;
  }

  async balanceOf(playerId: string): Promise<bigint> {
    return this.get(this.balances, playerId.toLowerCase());
  }

  async creditDeposit({ playerId, units, ref }: { playerId: string; units: bigint; ref: string }): Promise<void> {
    if (this.seenRefs.has(ref)) return; // idempotent
    this.seenRefs.add(ref);
    const pid = playerId.toLowerCase();
    this.balances.set(pid, this.get(this.balances, pid) + units);
  }

  async reserveBuyIn({ playerId, tableId, units }: { playerId: string; tableId: string; units: bigint; ref: string }): Promise<boolean> {
    const pid = playerId.toLowerCase();
    const bal = this.get(this.balances, pid);
    if (bal < units) return false;
    this.balances.set(pid, bal - units);
    this.tableAccounts.set(tableId, this.get(this.tableAccounts, tableId) + units);
    return true;
  }

  async cashOut({ playerId, tableId, units }: { playerId: string; tableId: string; units: bigint; ref: string }): Promise<void> {
    const pid = playerId.toLowerCase();
    this.tableAccounts.set(tableId, this.get(this.tableAccounts, tableId) - units);
    this.balances.set(pid, this.get(this.balances, pid) + units);
  }

  async recordRake({ tableId, units }: { tableId: string; units: bigint; ref: string }): Promise<void> {
    this.tableAccounts.set(tableId, this.get(this.tableAccounts, tableId) - units);
    this.revenue += units;
  }

  async reserveWithdrawal({ playerId, units, ref }: { playerId: string; units: bigint; ref: string }): Promise<boolean> {
    const pid = playerId.toLowerCase();
    const bal = this.get(this.balances, pid);
    if (bal < units) return false;
    this.balances.set(pid, bal - units);
    this.pending.set(ref, { playerId: pid, units });
    return true;
  }

  async postWithdrawal({ ref }: { ref: string }): Promise<void> {
    this.pending.delete(ref); // funds already left the balance; nothing returns
  }

  async voidWithdrawal({ ref }: { ref: string }): Promise<void> {
    const p = this.pending.get(ref);
    if (!p) return;
    this.balances.set(p.playerId, this.get(this.balances, p.playerId) + p.units);
    this.pending.delete(ref);
  }

  // Test/inspection helpers (not part of the interface).
  _revenue(): bigint { return this.revenue; }
  _tableAccount(tableId: string): bigint { return this.get(this.tableAccounts, tableId); }
}

/** Pick the right Ledger for a process: shared RemoteLedger if LEDGER_URL is set, else local. */
export function resolveLedger(): Ledger {
  const url = process.env.LEDGER_URL;
  if (url) return new RemoteLedger(url);
  return new InMemoryLedger();
}
