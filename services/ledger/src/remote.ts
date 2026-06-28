import type { Ledger } from './index.js';

// ─────────────────────────────────────────────────────────────────────────────
// RemoteLedger — a Ledger client that forwards every call to a LedgerService over HTTP.
// All processes that need the ledger (game-server, api, chain-indexer) use this so they
// share ONE authoritative balance set. Implements the exact same Ledger interface as the
// in-process InMemoryLedger, so call sites are identical (the swap is one line of wiring).
// ─────────────────────────────────────────────────────────────────────────────

export class RemoteLedger implements Ledger {
  constructor(private readonly baseUrl: string) {}

  private async post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    });
    if (!res.ok) throw new Error(`ledger ${path} -> ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async balanceOf(playerId: string): Promise<bigint> {
    const r = await this.post('/balanceOf', { playerId });
    return BigInt(String(r.units ?? '0'));
  }
  async creditDeposit(a: { playerId: string; units: bigint; ref: string }): Promise<void> {
    await this.post('/creditDeposit', a);
  }
  async reserveBuyIn(a: { playerId: string; tableId: string; units: bigint; ref: string }): Promise<boolean> {
    const r = await this.post('/reserveBuyIn', a);
    return Boolean(r.ok);
  }
  async cashOut(a: { playerId: string; tableId: string; units: bigint; ref: string }): Promise<void> {
    await this.post('/cashOut', a);
  }
  async recordRake(a: { tableId: string; units: bigint; ref: string }): Promise<void> {
    await this.post('/recordRake', a);
  }
  async reserveWithdrawal(a: { playerId: string; units: bigint; ref: string }): Promise<boolean> {
    const r = await this.post('/reserveWithdrawal', a);
    return Boolean(r.ok);
  }
  async postWithdrawal(a: { ref: string }): Promise<void> {
    await this.post('/postWithdrawal', a);
  }
  async voidWithdrawal(a: { ref: string }): Promise<void> {
    await this.post('/voidWithdrawal', a);
  }
}
