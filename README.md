# Pixel Poker — Platform (backend monorepo)

Off-chain backend for the existing Pixel Poker client. The **only** on-chain component is the
stablecoin payment hook in [`contracts/`](./contracts), built **in parallel** behind a frozen
boundary — see [`INTEGRATION.md`](./INTEGRATION.md). Full architecture: [`plan.md`](./plan.md)
(copied alongside the client's `research/`).

## Layout
```
packages/contract/          Shared game wire-protocol (events/intents/types/fairness).
                            Seeded from the client's src/domain — IDENTICAL on both sides.
packages/chain-interface/   TS mirror of contracts/IPaymentVault.sol (events, EIP-712 voucher).
apps/game-server/           Colyseus authoritative tables (room-per-table). Ports MockGameServer.
services/ledger/            TigerBeetle chip ledger (double-entry, two-phase settlement).
services/chain-indexer/     Reads Deposit/Withdraw events at Polygon finality → ledger.
services/withdrawal-signer/ Signs EIP-712 withdrawal vouchers (KMS-backed).
services/api/               REST: lobby, cashier, KYC, history.
contracts/                  ← YOUR side: PaymentVault.sol (Foundry). See contracts/README.md.
infra/                      docker-compose: Redis, Postgres, TigerBeetle.
```

## Who builds what (parallel, disjoint dirs)
- **You:** `contracts/` only. Implement `PaymentVault` to `IPaymentVault` + the EIP-712 domain;
  deploy to Amoy; pass the shared signature vector; get audited before mainnet.
- **Claude:** everything else, tested locally against an **Anvil mock vault** — no dependency on
  your live contract until final integration.

## Quick start (backend dev)
```bash
npm install                       # installs all workspaces (Node 20+)
cd infra && docker compose up -d  # Redis + Postgres + TigerBeetle (see compose notes for TB format)
npm run game-server               # boots the Colyseus server on ws://localhost:2567
```

## Integrating with the client (later, one line)
The shipped client swaps transport at
`poker-pixel-client/src/store/SessionManager.ts → createSession()`:
`new MockGameServer(cfg)` → `new SocketTransport({ url: WS_URL, tableId: cfg.id })`.
At that point we also point the client's `src/domain` at `@pixelpoker/contract` (drift-free).

## Test
```bash
npm test                  # typecheck + engine headless + contracts (fast, no network)
npm run test:integration  # boots the server + real WebSocket round-trip (private cards routed)
npm run test:money        # FULL cross-process loop: deposit → shared ledger → buy-in → withdraw,
                          #   against a live PaymentVault on Anvil (spins up all 4 services)
```
Individually: `test:engine`, `test:contracts`, `typecheck`.

## Status — BUILT & VERIFIED
- ✅ **Authoritative game engine** (`apps/game-server/src/engine/TableEngine.ts`) — ported from the
  client's MockGameServer, refactored single-hero → **multi-seat with per-client hidden-info
  routing**. Hold'em + Omaha, side-pots, bot AI, commit-reveal fairness, rake.
- ✅ **Colyseus realtime server** — one room per table; verified end-to-end over WS (a client joins,
  sits, and receives only its own `CARDS_DEALT`).
- ✅ **Shared off-chain ledger** (`services/ledger`) — a one-process HTTP authority
  (`LedgerService`) + `RemoteLedger` client, so the game-server, api, and chain-indexer share ONE
  conserving, idempotent balance set. TigerBeetle swaps in behind the `Ledger` interface.
- ✅ **Full money loop proven** — `npm run test:money`: an on-chain deposit credits the shared
  ledger, the chips are spendable as a real buy-in, and a withdrawal voucher pays out on-chain —
  all across 4 separate processes against a live deployed contract.
- ✅ **Chain layer** (`services/chain-indexer`, `services/withdrawal-signer`, `contracts/`) — deposit
  indexing (viem + Polygon finality), EIP-712 withdrawal signing; **proven on Anvil** (TS-signed
  voucher verifies in Solidity, replay reverts) and via the cross-language vector test.
- ✅ **API** (`services/api`) — lobby catalog + cashier (balance / deposit-info / signed withdraw).

### Not yet built (next, per plan.md §9)
- Wire the client's `SocketTransport` to this server (the one-line swap) + fold the client into the
  monorepo.
- Tournament engine (MTT/SNG), KYC/geo enforcement, immutable hand-history store, anti-cheat.
- Production hardening: Redis presence for scale-out, TigerBeetle ledger, real deploy + audit.
