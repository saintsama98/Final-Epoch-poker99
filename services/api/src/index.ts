import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolveLedger, chipsToUnits, unitsToChips, type Ledger } from '@pixelpoker/ledger';
import { fromChipUnits } from '@pixelpoker/chain-interface';
import {
  migrate,
  seedCatalogIfEmpty,
  loadCatalogByKind,
  touchPlayer,
  getPlayer,
  recentHands,
  getHand,
} from '@pixelpoker/db';
import {
  TABLE_CATALOG,
  TOURNAMENT_CATALOG,
  type TableConfig,
} from '@pixelpoker/game-server/catalog';

// ─────────────────────────────────────────────────────────────────────────────
// API — REST surface (zero-framework, node:http). Lobby catalog + cashier
// (balance / deposit-info / withdrawal-request). Real-money entry would be gated by
// KYC/geo here (the client's account.ts models the gates; the server must verify them).
//
// Shared state: with LEDGER_URL set, this process and the game-server + chain-indexer all
// talk to the SAME LedgerService, so a deposit credited by the indexer is immediately
// spendable as a buy-in and reflected in /cashier/balance here.
// ─────────────────────────────────────────────────────────────────────────────

const PORT = Number(process.env.API_PORT ?? 4000);
const ledger: Ledger = resolveLedger();

let catalogReady = false;

async function ensureCatalog(): Promise<void> {
  if (catalogReady || !process.env.DATABASE_URL) return;
  await migrate();
  await seedCatalogIfEmpty(TABLE_CATALOG, TOURNAMENT_CATALOG);
  catalogReady = true;
}

async function loadLobby(): Promise<{ cash: ReturnType<typeof lobbyView>[]; tournaments: ReturnType<typeof lobbyView>[] }> {
  if (process.env.DATABASE_URL) {
    await ensureCatalog();
    const cash = await loadCatalogByKind('cash');
    const tournaments = await loadCatalogByKind('tournament');
    return {
      cash: (cash as unknown as TableConfig[]).map(lobbyView),
      tournaments: (tournaments as unknown as TableConfig[]).map(lobbyView),
    };
  }
  return {
    cash: TABLE_CATALOG.map(lobbyView),
    tournaments: TOURNAMENT_CATALOG.map(lobbyView),
  };
}

// Withdrawal signer is loaded lazily so the API still boots if chain env is unset.
type SignerLike = {
  signerAddress: `0x${string}`;
  signVoucher(a: {
    user: `0x${string}`; token: `0x${string}`; amount: bigint; nonce: bigint; expiry: bigint;
  }): Promise<{ voucher: unknown; signature: `0x${string}` }>;
};
let signer: SignerLike | null = null;
async function getSigner(): Promise<SignerLike | null> {
  if (signer) return signer;
  const pk = process.env.SIGNER_PRIVATE_KEY;
  const vault = process.env.VAULT_ADDRESS as `0x${string}` | undefined;
  const chainId = Number(process.env.CHAIN_ID ?? 80002);
  if (!pk || !vault) return null;
  const mod = await import('@pixelpoker/withdrawal-signer');
  signer = new mod.WithdrawalSigner({ privateKey: pk as `0x${string}`, chainId, verifyingContract: vault });
  return signer;
}

// Lobby projection — table metadata only (no engine internals / bot AI).
function lobbyView(t: TableConfig) {
  return {
    id: t.id,
    name: t.name,
    variant: t.variantId,
    maxSeats: t.maxSeats,
    blinds: { sb: t.sb, bb: t.bb, ante: t.ante },
    minBuyIn: t.minBuyIn,
    maxBuyIn: t.maxBuyIn,
    speed: t.speed,
    anonymous: t.anonymous ?? false,
    tournament: t.tournament ?? null,
  };
}

function json(res: ServerResponse, code: number, body: unknown): void {
  const s = JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(s);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const path = url.pathname;

  // CORS — the browser client (Vite dev server) is a different origin than this API.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && path === '/health') {
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && path === '/lobby/tables') {
      return json(res, 200, await loadLobby());
    }

    if (req.method === 'POST' && path === '/players/touch') {
      const body = await readBody(req);
      const wallet = String(body.walletAddress ?? '');
      if (!wallet) return json(res, 400, { error: 'walletAddress required' });
      if (process.env.DATABASE_URL) {
        await ensureCatalog();
        await touchPlayer(wallet, body.displayName ? String(body.displayName) : null);
      }
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && path === '/players/me') {
      const wallet = url.searchParams.get('walletAddress');
      if (!wallet) return json(res, 400, { error: 'walletAddress required' });
      if (!process.env.DATABASE_URL) return json(res, 200, { walletAddress: wallet.toLowerCase(), displayName: null });
      await ensureCatalog();
      const player = await getPlayer(wallet);
      return json(res, 200, player ?? { walletAddress: wallet.toLowerCase(), displayName: null });
    }

    if (req.method === 'GET' && path === '/hand-history') {
      if (!process.env.DATABASE_URL) return json(res, 200, { hands: [] });
      await ensureCatalog();
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 20)));
      return json(res, 200, { hands: await recentHands(limit) });
    }

    if (req.method === 'GET' && path.startsWith('/hand-history/')) {
      const handId = decodeURIComponent(path.slice('/hand-history/'.length));
      if (!handId) return json(res, 400, { error: 'handId required' });
      if (!process.env.DATABASE_URL) return json(res, 404, { error: 'not found' });
      await ensureCatalog();
      const hand = await getHand(handId);
      if (!hand) return json(res, 404, { error: 'not found' });
      return json(res, 200, hand);
    }

    if (req.method === 'GET' && path === '/cashier/balance') {
      const playerId = url.searchParams.get('playerId');
      if (!playerId) return json(res, 400, { error: 'playerId required' });
      if (process.env.DATABASE_URL) await touchPlayer(playerId);
      const units = await ledger.balanceOf(playerId);
      return json(res, 200, { playerId, units, chips: unitsToChips(units) });
    }

    if (req.method === 'GET' && path === '/cashier/deposit-info') {
      return json(res, 200, {
        chain: 'polygon',
        chainId: Number(process.env.CHAIN_ID ?? 80002),
        vault: process.env.VAULT_ADDRESS ?? null,
        note: 'Send a whitelisted stablecoin via PaymentVault.deposit(token, amount). Chips credit at finality.',
      });
    }

    if (req.method === 'POST' && path === '/cashier/withdraw') {
      const body = await readBody(req);
      const playerId = String(body.playerId ?? '');
      const token = String(body.token ?? '') as `0x${string}`;
      const chips = Number(body.amount ?? 0);
      const tokenDecimals = Number(body.tokenDecimals ?? 6);
      if (!playerId || !token || !(chips > 0)) {
        return json(res, 400, { error: 'playerId, token, amount required' });
      }
      const sgn = await getSigner();
      if (!sgn) return json(res, 501, { error: 'withdrawal signer not configured (set SIGNER_PRIVATE_KEY + VAULT_ADDRESS)' });

      const units = chipsToUnits(chips);
      // ref encodes the voucher nonce so the chain-indexer can post THIS pending debit when
      // it sees the on-chain Withdraw(nonce) event.
      const nonce = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
      const ref = `wd:${nonce}`;
      const ok = await ledger.reserveWithdrawal({ playerId, units, ref });
      if (!ok) return json(res, 400, { error: 'insufficient balance' });
      const expiry = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const rawAmount = fromChipUnits(units, tokenDecimals);
      const signed = await sgn.signVoucher({ user: playerId as `0x${string}`, token, amount: rawAmount, nonce, expiry });
      // The on-chain Withdraw event (seen by the indexer) will post this pending debit.
      return json(res, 200, { ref, ...signed });
    }

    return json(res, 404, { error: 'not found' });
  } catch (err) {
    return json(res, 500, { error: String(err) });
  }
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`[api] listening on http://localhost:${PORT}`);
});
