# Pixel Poker — Backend Architecture Plan

**Target:** a production, server-authoritative real-money poker backend for the already-built
client at `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client`.

**Scope rule (fixed by you):** the **only** on-chain component is a smart-contract **payment
hook** — deposit and withdraw of admin-whitelisted ERC-20 **stablecoins on Polygon PoS**.
No fiat, no other tokens, no on-chain game logic. **Everything else is off-chain.**

**Decisions locked:**
- Chain: **Polygon PoS**.
- Tokens: **admin-extendable stablecoin whitelist** — `mapping(address => bool)` in the
  contract; all entries ~$1, so **no price oracle** and accounting is 1 chip = 1 token-unit.
- Custody: **hybrid non-custodial-deposit / operator-settled-ledger** (justified in §5).

> Evidence basis: every architectural claim below that is marked **[verified]** is backed by a
> source in §12, fact-checked through the deep-research pass (24 sources → 113 claims → 24
> confirmed / 1 refuted). Claims marked **[directional]** are reasoned recommendations the
> research corpus did not independently verify — treat them as defaults to confirm, not facts.

---

## 1. The one thing that constrains everything: the existing seam

The client is a **dumb renderer**. It holds no game logic and no authority — it renders the
state it is given and emits intents. The entire backend connects at **one interface**:

| Concern | File (absolute path) |
| --- | --- |
| Transport interface (the contract) | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/transport/GameTransport.ts` |
| The drop-in stub you fill / I fill | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/transport/SocketTransport.ts` |
| The **one-line swap point** | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/store/SessionManager.ts` → `createSession()` |
| Data contract (types/events/intents/variants) | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/domain/` |
| Reference server (behavior to replicate) | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/transport/mock/` |
| Off-table money store (wallet/ledger) | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/store/uiStore.ts` |
| Identity / wallet / region gates | `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/src/store/account.ts` |

**Consequence:** the backend is defined by an existing, frozen protocol, not a blank page.
The server must emit exactly the `ServerEvent` shapes in `src/domain/events.ts` and accept
exactly the `ClientIntent` shapes in `src/domain/intents.ts`. The in-memory
`src/transport/mock/MockGameServer.ts` (942 lines) is a **complete reference implementation** —
porting its logic to a trusted, horizontally-scalable server *is* the core of this project.

### Two invariants the backend MUST enforce server-side (the client assumes them)
1. **Hidden info is absent, not hidden.** Hole cards never travel except to their owner until
   `SHOWDOWN`. The mock proves this at `src/transport/mock/snapshot.ts` (single chokepoint).
   The real server needs the same chokepoint — per-recipient event filtering at the gateway.
2. **All money moves as ledger events** (`CHIP_AWARDED`, `RAKE_TAKEN`, wallet deltas) — never a
   direct setter. This is what makes the off-chain ledger the single source of truth.

---

## 2. Architecture at a glance

Rendered diagram: `/mnt/adiii_dev/casual-claude-dev/poker-pixel-client/research/plan-architecture.svg`
(source `research/plan-architecture.d2`).

```mermaid
flowchart LR
  subgraph CLIENT["CLIENT (BUILT)"]
    SEAM["GameTransport seam<br/>SocketTransport ← swap"]
    WC["WalletConnect / EIP-1193<br/>(account.ts)"]
  end

  subgraph EDGE["EDGE"]
    GW["Realtime Gateway<br/>WS, auth, rate-limit,<br/>reconnect→snapshot"]
    API["REST API<br/>lobby, cashier, KYC"]
  end

  subgraph GAME["GAME PLANE (off-chain, authoritative)"]
    ROOMS["Colyseus table rooms<br/>1 table = 1 process<br/>port of MockGameServer"]
    REDIS["Redis Presence + Driver"]
    TOUR["Tournament engine"]
    FAIR["Fairness (commit-reveal)"]
  end

  subgraph MONEY["MONEY PLANE (off-chain ledger)"]
    LEDGER["TigerBeetle<br/>double-entry, idempotent"]
    RECON["Reconciler<br/>on-chain ↔ chips"]
  end

  subgraph CHAIN["ON-CHAIN — ONLY smart-contract surface (Polygon PoS)"]
    VAULT["PaymentVault.sol<br/>stablecoin whitelist<br/>deposit / withdraw(voucher)"]
    SIGNER["Withdrawal signer (hot)<br/>EIP-712 + cold treasury"]
    INDEXER["Deposit indexer<br/>Alchemy webhook + finality"]
  end

  subgraph INTEG["INTEGRITY / COMPLIANCE (off-chain)"]
    DETECT["Collusion / bot / RTA"]
    KYC["KYC + geo + RG limits"]
  end

  subgraph DATA["DATA PLANE"]
    HH["Hand-history (immutable)"]
    OBS["Observability"]
  end

  SEAM -- "WSS intents/events" --> GW
  WC -- "deposit()/withdraw() tx" --> VAULT
  GW --> ROOMS --> REDIS
  TOUR --> ROOMS
  ROOMS --> FAIR
  ROOMS -- "buy-in/pot/rake" --> LEDGER
  ROOMS -- "action stream" --> DETECT
  ROOMS --> HH
  INDEXER -- "confirmed deposit" --> RECON --> LEDGER
  LEDGER -- "withdrawal approved" --> SIGNER --> VAULT
  API --> KYC
  API --> LEDGER
  ROOMS --> OBS
```

There are **two planes** and they meet in exactly one place — the reconciler:
- **Game plane** (realtime, ephemeral-ish): table rooms, tournaments, fairness. Owns *play*.
- **Money plane** (durable, auditable): the double-entry ledger. Owns *value*.
- **On-chain** is a thin I/O edge of the money plane: deposits flow in, withdrawals flow out.
  The chain never sees a hand, a chip, or a pot.

---

## 3. Game plane — realtime authoritative server

### 3.1 Recommended stack: Colyseus (Node/TypeScript) — room-per-process

**[verified]** Colyseus is the best-documented production model for table-based authoritative
realtime backends, and its sharding model maps 1:1 onto poker tables:
- **Each room belongs to a single process**; client connections are bound directly to the
  process that owns their room.
- You **scale horizontally by adding processes** — rooms are distributed across processes
  (default: fewest-rooms-first placement), so "more tables" = "more processes/nodes".
- **Redis is required** for any horizontal deployment: `RedisPresence` handles inter-process
  coordination (seat reservation, room registry, pub/sub) and `RedisDriver` is the production
  room-directory. `LocalPresence` is single-process only.

**Why this fits Pixel Poker specifically:**
- A poker table *is* a Colyseus room: 6/9 seats, an authoritative tick loop (the turn timer
  ring + time-bank the client already renders), and a single owner of hidden state (the deck).
- Your existing `src/store/SessionManager.ts` already models "**N independent sessions, one per
  table, no global singleton**" — the same shape as Colyseus rooms. The port is structural, not
  conceptual.
- TypeScript end-to-end means the **`src/domain/` contract is shared verbatim** between client
  and server (see §8 folder structure) — no protocol drift.

**Why Node/Colyseus over the alternatives** (the corpus did **not** independently verify the
alternatives' scaling ceilings — this is **[directional]**, justified on integration cost):
- **Elixir/Phoenix Channels** scales connections beautifully but forces a second language and a
  re-implementation of the engine that is *already written in TS* in `MockGameServer.ts`.
- **Go (nano/leaf)** — great throughput, same "rewrite the engine + don't share the contract"
  tax.
- **Akka/Orleans (actor model)** — conceptually ideal (a table is an actor/grain) but heavy
  operationally for a solo dev; revisit only if you outgrow Node.

> **Scaling reality [verified for Colyseus, directional for the number]:** the model scales by
> adding processes; the practical ceiling per node is bounded by Node's per-process socket and
> event-loop limits. Plan for **horizontal scale-out from day one** (Redis presence in place
> even at one node) so the 10k→100k connection path is "add nodes", not "re-architect". Do not
> trust a specific per-node CCU number without load-testing your own hand throughput.

### 3.2 Porting the engine

`src/transport/mock/` is the spec. Move these to the server **unchanged in logic**, hardened
for trust and concurrency:

| Mock module | Server responsibility |
| --- | --- |
| `MockGameServer.ts` | Authoritative table room: betting engine, street progression, legal-action gating, side-pot construction, timers, bot fill |
| `handEvaluator.ts` | Hand ranking / showdown comparison (server-only, never shipped to client) |
| `fairness.ts` | Commit-reveal shuffle — **already deterministic and already shared with the client verifier** (§6) |
| `snapshot.ts` | The per-recipient state chokepoint → becomes the gateway's event-filtering layer |
| `bots.ts`, `tableScripts.ts` | Bot personalities + table/tournament catalog → becomes the lobby service's DB-backed catalog |

**Authoritative tick loop:** the server owns the clock. `ACTION_REQUEST` already carries
`serverNow`, `timeLeftMs`, `turnDurationMs`, `timeBankMs` (`src/domain/events.ts`) — the client
renders against server time, so the loop lives entirely server-side.

**Reconnect/resync:** already designed for. `STATE_SNAPSHOT` rebuilds the full table
(`src/store/reducer.ts` is the reconnect path). On socket re-attach, the gateway replays a fresh
snapshot for the seat. Colyseus's `allowReconnection` + your snapshot path cover this.

### 3.3 Gateway responsibilities (the WS edge)
- **Auth**: JWT/session on connect (issued after login + KYC gate).
- **Per-recipient filtering**: enforce invariant #1 — `CARDS_DEALT` and `legalActions` are
  addressed to one seat; the gateway must never broadcast them. This is `snapshot.ts`'s job
  moved to the wire.
- **Rate-limit / flood control** on intents.
- **Reconnect → snapshot** rehydration.

---

## 4. Money plane — off-chain double-entry ledger

### 4.1 Recommended store: TigerBeetle

**[verified]** TigerBeetle is a purpose-built distributed OLTP financial ledger that natively
provides exactly the primitives a real-money chip ledger needs:
- **Double-entry conservation enforced at the DB level** — every debit has an equal, opposite
  credit; "money never appears from nowhere or disappears."
- **Immutable transfers** — corrections are appended reversing entries, never edits. Full audit
  trail by construction (a regulatory must-have).
- **Client-generated `u128` idempotency keys → exactly-once settlement** — each transfer id is
  processed at most once even across retry loops (retries return an `exists` code). This is the
  antidote to double-credit/double-spend on network retries.
- **Two-phase pending transfers** — reserve an amount in `debits_pending`/`credits_pending`,
  then `post` / `void` / `expire`. **This maps directly onto poker**: reserve the buy-in/chips
  at hand start, post the settlement (winners + rake) at hand end, void on hand cancellation. A
  pending transfer can be posted or voided **once** — a built-in double-settle guard.
- **Performance/correctness**: designed for ~1M tx/s (single-core, single-leader, batches up to
  ~8,190 transfers/request); **Jepsen confirmed Strong Serializability as of v0.16.30** (pin a
  recent version — earlier ones had safety bugs fixed by ~0.16.29–0.16.30).

**Account model [directional — standard double-entry mapping]:**
- One **player chip account** per user (off-chain balance = redeemable claim on custodied
  stablecoin).
- One **table/pot account** per live hand (chips reserved into the pot, paid out at showdown).
- A **rake/revenue account** (the 5% with `cap = bb*3`, per `src/transport/mock/snapshot.ts`
  `RAKE_PERCENT`).
- A **treasury/custody account** mirroring on-chain custodied funds for reconciliation.
- Buy-in, bet, pot award, rake, deposit-credit, withdrawal-debit are all transfers between these.

> **Postgres alternative [directional]:** a Postgres event-sourced ledger is viable and lower
> ops-overhead to start, but you must hand-build idempotency, conservation invariants, and
> two-phase semantics that TigerBeetle gives natively. Recommendation: **TigerBeetle for the
> money ledger**, Postgres for everything relational (users, KYC, lobby catalog, hand-history
> index). Don't put chips in Postgres.

### 4.2 The mapping to existing client money events
The client's `src/store/uiStore.ts` already moves money **only** through ledger entries
(`deposit`, `withdraw`, `buy-in`, `cash-out`, `win`, `rake`) and the table applies
`CHIP_AWARDED` / `RAKE_TAKEN`. Server-side, each of those becomes a TigerBeetle transfer; the
`ServerEvent` is just the *notification* of a committed ledger movement. **No new client work** —
the events already exist.

---

## 5. On-chain — the payment hook (the ONLY smart contract)

This is the surface you want to own (custody/keys/legal). It is deliberately tiny.

### 5.1 Custody model — recommended: deposit-to-vault, operator-signed withdrawals
**[directional]** Pure non-custodial poker is impractical (you can't put every bet on-chain at
$0.001 latency, and you've explicitly chosen off-chain gameplay). The pragmatic, well-trodden
pattern:
- **Deposit**: player calls `deposit(token, amount)` on `PaymentVault.sol`; funds sit in the
  vault contract. The indexer credits chips off-chain once finalized.
- **Withdraw**: player requests withdrawal in-app → the ledger checks the off-chain balance →
  the **operator hot-signer issues an EIP-712 signed voucher** → player (or a relayer) redeems
  it on-chain via `withdraw(voucher, signature)`, which verifies the signature, checks a nonce
  (replay protection), and transfers stablecoin out.
- **Treasury split**: vault holds player float; a **cold treasury** holds surplus; a small
  **hot-signer** key authorizes withdrawals up to limits.

> **Refuted precedent — do not cite:** the deep-research pass specifically **refuted** (vote
> 1-2) using Circle's "Refund Protocol" as the EIP-712 withdrawal-consent precedent. The general
> **EIP-712 server-signed-voucher + nonce** pattern remains the standard approach, but the corpus
> did not independently verify a single canonical crypto-poker implementation — get the contract
> **audited** before mainnet (§9).

### 5.2 The contract (`PaymentVault.sol`) — minimal surface
- `mapping(address => bool) whitelistedTokens` + admin `setToken(address, bool)` (your
  extendable stablecoin whitelist).
- `deposit(address token, uint256 amount)` → `transferFrom` into vault, emit `Deposit(user,
  token, amount)`.
- `withdraw(WithdrawVoucher v, bytes sig)` → verify EIP-712 sig from the authorized signer,
  consume `v.nonce` (replay guard), `transfer` out, emit `Withdraw(...)`.
- Admin: pause, signer rotation, treasury sweep. Use audited libraries (OpenZeppelin
  `ECDSA`, `EIP712`, `Pausable`, `SafeERC20`, `AccessControl`).
- **No game logic, no oracle, no chips on-chain.**

### 5.3 Deposit detection — Alchemy Address Activity webhook + Polygon finality
**[verified]**
- **Polygon PoS now has deterministic milestone finality in ~2–5s** (Heimdall v2, July 2025);
  **once milestone-finalized a block cannot be reorged.** So deposit crediting waits for
  *milestone finality*, not a deep block count.
- **Alchemy's Address Activity webhook** tracks all ERC-20 transfers on Polygon and fires a
  payload with a **`removed: true`** field when a transfer is reorged out — letting the indexer
  **reverse a previously-credited deposit**.
- **Safeguards still required [verified caveat]:** the Sept 10 2025 Polygon incident showed
  finalization can *lag up to ~1 hour*. Keep timeout/lag handling and a "pending until finalized"
  state — do not assume instant finality. Credit chips only on milestone-final + webhook-confirmed.

**Flow:** webhook → verify token is whitelisted & amount → wait for milestone finality →
reconciler writes a TigerBeetle transfer crediting the player's chip account → emit a wallet
ledger event the client already understands.

### 5.4 Withdrawal flow
In-app request → ledger debits chips (two-phase: pending) → hot-signer signs EIP-712 voucher →
client redeems on-chain → indexer confirms `Withdraw` event at finality → ledger posts the
pending debit. If redemption never happens, the pending debit expires/voids and chips return.

---

## 6. Integrity, fairness & anti-cheat (off-chain)

### 6.1 Provable fairness — already built, just operate it
**[verified]** Commit-reveal (server commits `SHA256(serverSeed)` before the deal, reveals
`serverSeed` after; result derived deterministically from server seed + client seed + nonce) is
the well-precedented scheme (Shuffle). **You already have it**, fully implemented and shared by
client and server:
- `src/transport/mock/fairness.ts` — HMAC-SHA256 seeded Fisher–Yates, commitment, reveal.
- `HAND_STARTED.fairness` publishes the commitment **before** any card; `HAND_RESULT.serverSeed`
  reveals it after; the in-app verifier recomputes the shuffle.

Backend work here is **operational**, not algorithmic: generate/store seeds per hand, publish
commitments, reveal on hand end, expose the verifier endpoint.

> **Certification [verified gap]:** independent labs (GLI, iTech Labs) certify RNG for licensed
> operators. The client-verifiable HMAC scheme is necessary but **not equivalent to lab
> certification** — budget for it if/when you pursue a license (ties to §9 licensing).

### 6.2 Collusion / bot / RTA detection
**[verified]** Concrete prior art to model against:
- **Bayesian-network collusion detection** (US patent US7604541B2): flag statistical dependence
  between a player's action and an opponent's *hidden* hand rank — a correlation that cannot
  legitimately exist. Score colluding vs non-colluding graph structures over hand histories.
- **GNNs** outperform plain NNs at collusion-pattern detection by exploiting the relationship
  graph **[verified, methodological]**.
- **Bot/RTA**: commercial tooling (e.g. GeoComply) uses code-injection detection, solver-process
  disguise detection, device fingerprinting (70+ signals), and shared-IP/multi-account linkage
  **[verified, vendor-sourced]**.

This is a **post-launch / SHOULD** layer — it consumes the immutable hand-history stream
(below). Start by *logging the complete action stream*; add detection models later.

---

## 7. Supporting infrastructure

| Concern | Recommendation | Confidence |
| --- | --- | --- |
| Inter-node event fan-out | **Redis** (already mandatory for Colyseus presence) — start here; Redis Streams covers ordered event fan-out | **[directional]** — corpus did not verify NATS/Kafka vs Redis for card-game fanout; don't over-build. Add NATS/Kafka only if a measured need appears |
| Immutable hand-history | Append-only store (object storage / Postgres append-only table) keyed by `handId`; includes revealed `serverSeed` for public verification | **[directional]** |
| Relational data | Postgres — users, KYC records, lobby/tournament catalog, hand-history index, ledger *projections* | **[directional]** |
| Chip ledger | **TigerBeetle** (§4) | **[verified]** |
| Observability | Metrics/logs/traces per room + per ledger op (latency, hand throughput, reconciliation drift) | **[directional]** |
| Secrets/keys | Hot-signer key in a KMS/HSM; cold treasury offline | **[directional]** |

> **Anti-over-engineering [verified principle]:** for a small team the message bus should be
> "proportionate, not most powerful." Redis you already run; reach for Kafka/NATS only when a
> concrete throughput/durability requirement forces it.

---

## 8. Folder structure — how to grow this from what's built

**Problem:** the `src/domain/` contract must be **byte-identical** between client and server (it
*is* the wire protocol). Today it lives inside the client. Two ways to fix that; recommended is a
**monorepo with a shared contract package**.

### Recommended: pnpm/npm-workspaces monorepo
Restructure so the existing client becomes one app among several, and the domain contract is
extracted to a shared package consumed by both client and server:

```
/mnt/adiii_dev/casual-claude-dev/poker-platform/        # monorepo root (pnpm-workspace.yaml)
├── packages/
│   └── contract/                 # ← extracted from client src/domain/ — the SHARED wire protocol
│       └── src/                  #   types.ts, events.ts, intents.ts, variants.ts, fairness.ts
├── apps/
│   ├── client/                   # ← today's poker-pixel-client, minus src/domain (imports @pp/contract)
│   │   └── src/
│   │       ├── transport/        #   SocketTransport.ts now points at the real gateway
│   │       ├── pixi/ store/ components/ …   (unchanged)
│   └── game-server/              # NEW — Colyseus rooms; ports src/transport/mock/* logic
│       └── src/rooms/ engine/ gateway/
├── services/
│   ├── ledger/                   # NEW — TigerBeetle client + reconciler + cashier API
│   ├── chain-indexer/            # NEW — Alchemy webhook receiver, finality watcher
│   ├── withdrawal-signer/        # NEW — EIP-712 voucher signer (KMS-backed)
│   └── api/                      # NEW — REST: lobby, profile, KYC callbacks, history
├── contracts/                    # NEW — Foundry/Hardhat: PaymentVault.sol + tests + deploy
│   └── src/ test/ script/
├── infra/                        # NEW — docker-compose / k8s, Redis, Postgres, TigerBeetle
└── research/ plan.md             # ← move existing research/ here
```

**Migration is mechanical and low-risk:**
1. `git restore` the deleted Godot game *or* decide poker is its own repo (see §11 — there's an
   open repo-hygiene issue: the poker client is currently *untracked* inside the casual-dev repo).
2. Initialize `poker-platform/` as a workspace; move `poker-pixel-client` → `apps/client`.
3. Extract `apps/client/src/domain/` → `packages/contract/src/`; publish as `@pixelpoker/contract`;
   update client imports. **The client's behavior does not change** — this is a path refactor.
4. New apps/services/contracts are added alongside; nothing in the client's render/store layers
   moves.

### Lighter alternative [directional]
If you want to avoid a monorepo now: keep the client as-is and create a **sibling
`poker-pixel-server/`** that **copies** `src/domain/` and adds a CI check that the two copies are
identical. Cheaper to start, but you carry drift risk forever. **Recommendation: do the
monorepo** — the shared contract is the whole point of the seam, and you'll add ≥4 services that
all need it.

---

## 9. Build roadmap (phased, dependency-ordered)

> Phases are ordered so each one is demoable against the **existing client** with zero client
> rework — you flip `SessionManager.createSession()` to `SocketTransport` once Phase 2 lands.

**Phase 0 — Repo & contract (foundation)**
- Monorepo, extract `@pixelpoker/contract`, CI, infra skeleton (Redis, Postgres, TigerBeetle in
  docker-compose). *Exit:* client builds against the shared contract package, unchanged behavior.

**Phase 1 — Authoritative game server (the heart)**
- Colyseus rooms; port `MockGameServer.ts` engine + `handEvaluator.ts` + `fairness.ts` +
  `snapshot.ts` filtering. Bots from `bots.ts`. *Exit:* a real table playable end-to-end over
  WSS against the built client, **play-money** (no real ledger yet), reconnect works.

**Phase 2 — Wire the seam**
- Implement `SocketTransport.ts`; flip `createSession()`. *Exit:* the shipped client runs on the
  real server with one line changed, exactly as the README promises.

**Phase 3 — Off-chain ledger**
- TigerBeetle accounts + two-phase hand settlement + rake; cashier API; reconciler skeleton.
  *Exit:* buy-ins/pots/rake are real ledger movements; balances survive restart.

**Phase 4 — Payment hook (YOUR primary surface)**
- `PaymentVault.sol` (whitelist + deposit + EIP-712 withdraw), Foundry tests, testnet deploy.
- `chain-indexer` (Alchemy webhook + Polygon milestone-finality), `withdrawal-signer` (KMS).
- WalletConnect deposit/withdraw flows hooked to `account.ts`. *Exit:* deposit stablecoin on
  Polygon → chips credited; withdraw → stablecoin out. **Get the contract audited before mainnet.**

**Phase 5 — Compliance & meta**
- KYC vendor + geo gate enforced server-side (the `account.ts` gates are currently client-only —
  the server must verify, not trust the flag), RG limits, lobby/tournament catalog from DB,
  leaderboards/achievements persistence, immutable hand-history store + public verifier endpoint.

**Phase 6 — Integrity (post-launch hardening)**
- Action-stream logging → collusion/bot/RTA detection (§6.2), anomaly dashboards, certification
  if pursuing a license.

---

## 10. The 70/30 split — validated and corrected

**Your framing:** "you do ~70%, I do ~30% (integration + the payment hook); I may be wrong."

**Verdict [verified-directional]:** the research **strongly supports that the off-chain backend
dominates total effort** — Colyseus/Redis room sharding, the exactly-once two-phase ledger,
on/off-chain reconciliation, fairness ops, and anti-cheat are the irreducible complexity. The
payment hook is **materially de-risked by off-the-shelf primitives**: Polygon deterministic
finality removes bespoke reorg logic, Alchemy's webhook removes a self-built deposit indexer, and
EIP-712 vouchers are a standard pattern. **No source numerically validates 70/30** — treat it as a
planning heuristic, not a measurement.

**Correction — reframe the split by *ownership*, not lines of code.** By raw engineering effort,
the on-chain payment hook is closer to **~15–25%** of the build, not 30%. But the split you
actually care about is *what requires secrets, custody, legal standing, and human judgment* — and
that is rightly **yours**:

| Mine (~70–85% of code; I can scaffold all of it) | Yours (the irreducibly-human / custody parts) |
| --- | --- |
| Monorepo + shared contract extraction | **Custody & key policy** (hot-signer KMS, cold treasury) |
| Colyseus game server (engine port) | **Mainnet deploy with real keys** |
| TigerBeetle ledger + reconciler | **Security audit engagement** for `PaymentVault.sol` |
| `SocketTransport` wiring | **KYC/geo vendor contracts** + legal/licensing decisions |
| `PaymentVault.sol` *draft* + Foundry tests | **Final sign-off / ownership of the payment hook** |
| `chain-indexer`, `withdrawal-signer` *services* | **Treasury funding & operational limits** |
| Lobby/tournament/history services, observability | **Production secrets & infra accounts** |

**So:** I can realistically build **more than 70%** — including a *first draft* of the Solidity
contract and the indexer/signer services. Your 30% is best spent **owning and verifying** the
money-custody surface (audit, keys, mainnet, legal), plus the final integration call. You were
directionally right; the nuance is that "30% = the payment hook" understates how much *code* I can
do and overstates the payment hook's *code* share — what's genuinely yours is the **trust and
custody**, which is exactly where a solo founder's attention belongs.

---

## 11. Open decisions & flags (need your call)

1. **Repo hygiene (blocking, pre-existing):** the Godot "Casual Countryside" game is **deleted
   from the working tree** of `/mnt/adiii_dev/casual-claude-dev` and the poker client is
   **untracked**. Before any restructure: restore the game (`git restore .`) and decide whether
   poker becomes **its own git repo** (recommended — it's a separate product) or stays a subtree.
2. **Game-server language:** confirm **Node/Colyseus** (recommended — reuses the TS engine and
   shares the contract) vs a rewrite in Elixir/Go. Strong recommendation: Node.
3. **Ledger store:** confirm **TigerBeetle** vs Postgres-only to start. Recommendation:
   TigerBeetle for chips.
4. **Hosting/region:** Polygon + offshore crypto product implies jurisdiction choices already
   modeled in `account.ts` `BLOCKED_REGIONS`; confirm target markets / licensing posture before
   Phase 5.
5. **Custody risk appetite:** confirm the hot-signer/cold-treasury model and per-withdrawal
   limits.
6. **Certification:** decide whether lab RNG certification (GLI/iTech) is in scope or deferred.

---

## 12. Sources (verified in the research pass)

- Colyseus scalability (room-per-process, Redis required): https://docs.colyseus.io/scalability
- Polygon PoS deterministic milestone finality (~2–5s, no reorg once final):
  https://docs.polygon.technology/pos/concepts/finality/finality
- Alchemy Address Activity webhook (ERC-20 on Polygon, `removed:true` reorg signal):
  https://www.alchemy.com/docs/reference/address-activity-webhook
- TigerBeetle — debit/credit model: https://docs.tigerbeetle.com/concepts/debit-credit/
- TigerBeetle — two-phase transfers: https://docs.tigerbeetle.com/coding/two-phase-transfers/
- TigerBeetle — reference (immutability, idempotency, batches): https://docs.tigerbeetle.com/single-page/
- TigerBeetle — Jepsen Strong Serializability @ 0.16.30: https://jepsen.io/analyses/tigerbeetle-0.16.11
- Provable fairness (commit-reveal, HMAC over client+server seed+nonce):
  https://help.shuffle.com/en/articles/9182950-provably-fair-how-to-verify-bets
- Collusion detection via Bayesian networks (hidden-hand dependence): https://patents.google.com/patent/US7604541B2/en
- Bot/RTA detection tooling (code-injection, fingerprinting, shared-IP): https://www.geocomply.com/poker-integrity/

**Refuted (do NOT cite):** Circle "Refund Protocol" as the EIP-712 withdrawal-consent precedent —
https://www.circle.com/blog/refund-protocol-non-custodial-dispute-resolution-for-stablecoin-payments
(vote 1-2; the general EIP-712 voucher pattern stands, this specific precedent does not).

**Verified gaps / not covered by the corpus (decide independently):** comparative scaling
ceilings of Phoenix/Go/Akka-Orleans; Redis-Streams vs NATS vs Kafka for hand-event fanout; a
single canonical crypto-poker withdrawal implementation; lab certification operational
requirements.
