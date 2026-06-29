import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Ledger } from './index.js';
import { createLedgerBackend } from './ledgerFactory.js';

// ─────────────────────────────────────────────────────────────────────────────
// LedgerService — wraps a single authoritative Ledger impl behind an HTTP API so that
// every process (game-server, api, chain-indexer) shares ONE source of truth. Each method
// of the Ledger interface maps to a POST endpoint; bigints cross the wire as decimal
// strings. Backend: TigerBeetle when TIGERBEETLE_ADDRESS is set, else InMemoryLedger.
// Clients use RemoteLedger (./remote.ts).
// ─────────────────────────────────────────────────────────────────────────────

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

function send(res: ServerResponse, code: number, body: unknown): void {
  const s = JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(s);
}

const u = (v: unknown): bigint => BigInt(String(v ?? '0'));
const s = (v: unknown): string => String(v ?? '');

export function createLedgerService(ledger: Ledger, port: number) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', `http://localhost:${port}`).pathname;
    try {
      if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });
      if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
      const b = await readJson(req);

      switch (path) {
        case '/balanceOf':
          return send(res, 200, { units: await ledger.balanceOf(s(b.playerId)) });
        case '/creditDeposit':
          await ledger.creditDeposit({ playerId: s(b.playerId), units: u(b.units), ref: s(b.ref) });
          return send(res, 200, { ok: true });
        case '/reserveBuyIn':
          return send(res, 200, {
            ok: await ledger.reserveBuyIn({ playerId: s(b.playerId), tableId: s(b.tableId), units: u(b.units), ref: s(b.ref) }),
          });
        case '/cashOut':
          await ledger.cashOut({ playerId: s(b.playerId), tableId: s(b.tableId), units: u(b.units), ref: s(b.ref) });
          return send(res, 200, { ok: true });
        case '/recordRake':
          await ledger.recordRake({ tableId: s(b.tableId), units: u(b.units), ref: s(b.ref) });
          return send(res, 200, { ok: true });
        case '/reserveWithdrawal':
          return send(res, 200, {
            ok: await ledger.reserveWithdrawal({ playerId: s(b.playerId), units: u(b.units), ref: s(b.ref) }),
          });
        case '/postWithdrawal':
          await ledger.postWithdrawal({ ref: s(b.ref) });
          return send(res, 200, { ok: true });
        case '/voidWithdrawal':
          await ledger.voidWithdrawal({ ref: s(b.ref) });
          return send(res, 200, { ok: true });
        default:
          return send(res, 404, { error: 'not found' });
      }
    } catch (err) {
      return send(res, 500, { error: String(err) });
    }
  });
  server.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`[ledger-service] listening on http://localhost:${port}`);
  });
  return server;
}

// Run directly: `tsx src/service.ts` (or via the package start script).
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  const port = Number(process.env.LEDGER_PORT ?? 4100);
  void createLedgerBackend().then((ledger) => createLedgerService(ledger, port));
}
