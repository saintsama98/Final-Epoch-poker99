# contracts/ — the payment hook (YOUR side)

This is the **only** on-chain component of the platform. You own it. The off-chain backend
depends only on the **boundary** (`src/IPaymentVault.sol` + the EIP-712 domain), never on your
implementation — see `../INTEGRATION.md`.

## What's here
- `src/IPaymentVault.sol` — **the frozen boundary** (interface + events + voucher struct). Don't
  change without updating `../packages/chain-interface/src/index.ts` in lockstep.
- `src/PaymentVault.sol` — a **reference draft** implementing the interface (OpenZeppelin
  EIP-712 + AccessControl + Pausable + SafeERC20). Harden or replace freely.
- `test/PaymentVault.t.sol` — starter tests (deposit, withdraw-voucher, replay, whitelist).

## Setup
```bash
cd contracts
forge install OpenZeppelin/openzeppelin-contracts   # vendors lib/ (needs network)
forge build
forge test
```

## Your job
1. Implement/harden `PaymentVault.sol` to conform to `IPaymentVault` and the EIP-712 domain
   (`name="PixelPokerVault"`, `version="1"`).
2. Deploy to **Polygon Amoy** (testnet) first. Record: contract address, admin address, and the
   **withdrawal-signer address** (Claude supplies the signer key's public address).
3. Whitelist test stablecoin(s) via `setToken`.
4. Pass the **shared EIP-712 vector test** (Claude drops a vector in `test/` — see INTEGRATION.md
   "First integration test"). This proves signatures round-trip before we wire anything.
5. **Get audited** before mainnet.

## What you do NOT need to build
- No chips, balances, pots, or game logic on-chain.
- No price oracle (all whitelisted tokens are ~$1 stablecoins).
- No knowledge of the off-chain ledger — you just move raw token units and emit events.
