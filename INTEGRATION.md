# INTEGRATION — the frozen boundary for parallel work

This file is the **contract between the two of us**. As long as both sides honor it, the
smart-contract work (you) and the off-chain backend (Claude) can be built **fully in parallel**
and integrated at the end with near-zero rework. It is the same pattern as the client↔server
`src/domain/` seam that already works in the shipped client.

> **The rule:** neither side changes this boundary unilaterally. If you must change an event
> field, a function signature, or the EIP-712 voucher, edit `contracts/src/IPaymentVault.sol`
> **and** `packages/chain-interface/src/index.ts` **together** and flag it. They are two halves
> of one wire format.

---

## Who owns what (disjoint — no file collisions)

| You (smart-contract side) | Claude (off-chain backend) |
| --- | --- |
| `contracts/` — `PaymentVault.sol`, tests, deploy scripts | `apps/game-server/` — Colyseus authoritative tables |
| Deploy to Polygon Amoy (test) then mainnet | `services/ledger/` — TigerBeetle chip ledger |
| Own the keys: deployer, admin, withdrawal **signer** | `services/chain-indexer/` — reads your events |
| Get the contract **audited** before mainnet | `services/withdrawal-signer/` — signs vouchers |
| | `services/api/` — lobby, cashier, KYC |
| | `packages/contract/` — shared game wire-protocol |

**The only shared files** are the two halves of the boundary:
`contracts/src/IPaymentVault.sol` and `packages/chain-interface/src/index.ts`.

---

## The boundary, precisely

### 1. Deposit path (your contract → my indexer)
- Player approves + calls `deposit(token, amount)`.
- Contract emits **`Deposit(address indexed user, address indexed token, uint256 amount)`**.
- My `chain-indexer` (Alchemy Address Activity webhook) sees it, waits for **Polygon milestone
  finality**, and credits chips in the ledger. Idempotency key = `(txHash, logIndex)`.
- Reorg handling: if Alchemy re-fires with `removed:true`, the indexer reverses the credit.

**You must:** emit `Deposit` exactly as above; never reorder/rename fields. `user` = the
depositing wallet (the same address the client connects via WalletConnect in `account.ts`).

### 2. Withdraw path (my signer → your contract)
- Player requests withdrawal in-app → ledger checks balance, debits (pending).
- My `withdrawal-signer` produces an **EIP-712 `WithdrawVoucher`** signed by the **authorized
  signer key** (whose address you set via `setSigner`).
- Client calls `withdraw(voucher, signature)`. Your contract verifies the signature recovers to
  `signer()`, the `nonce` is unused, `expiry` not passed, `token` whitelisted → transfers out,
  emits **`Withdraw(user, token, amount, nonce)`**.
- My indexer sees `Withdraw` at finality → posts the pending ledger debit.

**You must:** verify against this exact EIP-712 domain + type (below) and emit `Withdraw`.

### 3. The EIP-712 voucher — MUST match byte-for-byte
```
domain = {
  name:              "PixelPokerVault",
  version:           "1",
  chainId:           137 (mainnet) | 80002 (Amoy),
  verifyingContract: <deployed PaymentVault address>
}
WithdrawVoucher(address user,address token,uint256 amount,uint256 nonce,uint256 expiry)
```
Solidity side: `contracts/src/IPaymentVault.sol` (struct + NatSpec).
TS side: `packages/chain-interface/src/index.ts` (`WITHDRAW_VOUCHER_TYPES`, `VaultDomain`).
If `name`/`version`/struct field order differ, signatures won't verify. This is the #1 thing to
get identical — test it with one shared vector (see "First integration test" below).

### 4. Token whitelist & decimals (must-agree)
- Whitelist is `mapping(address => bool)` on-chain, admin-managed via `setToken`.
- All entries are ~$1 stablecoins → **no oracle**.
- **Decimals differ** (USDC/USDT = 6, DAI = 18). Chips are tracked off-chain in canonical
  **6-decimal "micro-dollar" units** (`CHIP_DECIMALS = 6`). My indexer normalizes on credit, my
  signer denormalizes on withdraw (`toChipUnits` / `fromChipUnits` in `chain-interface`). Your
  contract just moves raw token units — it does **not** need to know about chip units.

---

## Why parallel is safe (the dependency graph)

```
Your contract  ──emits──►  [Deposit/Withdraw events]  ──►  my indexer   (I test against Anvil + a mock vault)
My signer      ──signs──►  [EIP-712 WithdrawVoucher]  ──►  your contract (you test verification with my test vector)
```

Neither side calls the other's *code* — they exchange *events* and *a signed struct*. I can build
and fully test my entire backend against a **local Anvil deployment of a mock vault** that emits
these events, with **zero dependency on your real `PaymentVault.sol`**. You can build and test
your contract against a **static EIP-712 test vector** I provide, with zero dependency on my
running backend. We only connect for real at the very end.

## First integration test (the one thing to verify early)
Before either side gets far, we confirm the EIP-712 signature round-trips:
1. I publish a fixed test vector: a `WithdrawVoucher` + its signature from a known signer key +
   the expected signer address, for `chainId = 80002` and a placeholder `verifyingContract`.
2. Your `PaymentVault.t.sol` asserts `withdraw()` accepts it (recovers to the known signer).
3. If it passes on both sides, the boundary is proven and we proceed independently.

I'll drop that vector in `contracts/test/` so your Foundry test can consume it directly.

---

## Integration checklist (end of parallel phase)
- [ ] Deploy `PaymentVault` to Amoy; record address + deployed `signer` address.
- [ ] Put the address/chainId/signer into the backend config (`services/*/.env`).
- [ ] Whitelist the test stablecoin(s) via `setToken`.
- [ ] Run the shared EIP-712 vector test on both sides.
- [ ] E2E on Amoy: deposit → chips credited; withdraw voucher → tokens out → ledger posted.
- [ ] Audit `PaymentVault.sol` before mainnet. Then repeat on mainnet.
