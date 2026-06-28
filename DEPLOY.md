# Deploying the payment hook

The contract is the **only** thing that gets deployed on-chain. Everything else (game server,
ledger, indexer, signer, API) is ordinary off-chain infrastructure you run on servers. There are
three deployment tiers; ownership differs (see `plan.md` §10).

| Tier | Chain | Who | Secrets needed | Purpose |
| --- | --- | --- | --- | --- |
| **1. Local** | Anvil (31337) | Claude (done) | none (Anvil test keys) | dev + the chain E2E tests |
| **2. Testnet** | Polygon Amoy (80002) | you (+ Claude wires services) | a funded deployer key + RPC | staging / shared QA |
| **3. Mainnet** | Polygon (137) | **you only** | custody keys (KMS), audited contract | real money |

---

## Tier 1 — Local (already working)
```bash
bash scripts/devnet.sh
```
Starts Anvil, deploys `PaymentVault` + a test stablecoin, whitelists it, and writes `.env.local`
with the live addresses. No real assets, no secrets. This is what the chain E2E
(`services/withdrawal-signer/test/e2e-anvil.mjs`) and `forge test` exercise. Verified live:
`signer()` resolves and the test token is whitelisted.

## Tier 2 — Polygon Amoy testnet (your keys, then I wire it)
What **you** provide:
1. An **Amoy RPC URL** (Alchemy/QuickNode free tier, or the public endpoint).
2. A **deployer private key** funded with test POL from the Amoy faucet (throwaway key — fine to
   share with the build, or run the deploy yourself).
3. The **withdrawal-signer address** — `npm run --workspace services/withdrawal-signer dev` prints
   it, or derive it from `SIGNER_PRIVATE_KEY`. Pass it as `VAULT_SIGNER`.

Deploy:
```bash
cd contracts
PRIVATE_KEY=0x<deployer> VAULT_SIGNER=0x<signer-addr> \
  forge script script/Deploy.s.sol --rpc-url https://rpc-amoy.polygon.technology --broadcast
```
Then put `VAULT_ADDRESS`, `CHAIN_ID=80002`, the Amoy `RPC_URL`, and `SIGNER_PRIVATE_KEY` into the
services' env and start the indexer/signer/api. Whitelist a real Amoy test stablecoin via
`setToken(token, true)` (the local script's mintable token is local-only).

## Tier 3 — Polygon mainnet (yours, gated)
Do **not** deploy to mainnet until:
- The contract is **audited** (it custodies player funds).
- The **admin** and **signer** keys are in a KMS/HSM, not env files; treasury is cold.
- You whitelist the **real stablecoin addresses** on Polygon (USDC `0x3c499c…`, etc. — verify each).
- You verify the contract on Polygonscan.
This tier is your custody domain — Claude can prepare scripts and configs but will not handle
production keys or broadcast to mainnet.

---

## Important: deployment alone does NOT yet give a full deposit → play → withdraw loop
Two things stand between "contract deployed" and "a player deposits crypto, plays, and withdraws":

1. **A deployed contract** — Tier 1 done locally; Tier 2 needs your key.
2. **A shared ledger across processes** — right now each service holds its **own in-memory
   `Ledger`**, so a deposit credited by the `chain-indexer` is not visible to the `game-server` or
   `api`. The cross-process money loop needs the shared ledger service (TigerBeetle, or Postgres to
   start) that all three connect to. That is the next backend piece (plan.md §4) — it is built
   behind the existing `Ledger` interface, so no upstream code changes.

Until then: the **chain side is fully proven** (deposit indexing + withdrawal signing + on-chain
verify, on Anvil), and the **game side is fully proven** (real WS play with `DEV_FREE_CHIPS`), but
they share value only once the ledger is a shared service.
