# Final Epoch

Crypto (with major stables support) + multi-genre poker platform.

Final Epoch is an online poker platform where you play with crypto deposits only. Final Epoch is natively developed for crypto degens and poker enthusiasts and to nullify the fiat compliance and exchange issues for users. Epoch players deposit stablecoins, receive whitelisted chips denominations, play across multiple poker formats & leagues, withdraw back to thier wallet — all provably fair and trusted through mainnet deployments and transparent Epoch official Docs.

## About | Epoch Gameplay

- Multiple variants. Texas Hold'em and Omaha (Pot-Limit) today, with more formats planned, so
  one platform covers the genres players actually want.
- Multiple game types. Ring (cash) tables and tournaments — multi-table tournaments and
  Sit-and-Go — across a range of stakes.
- Crypto cashier. Deposit and withdraw major stablecoins; one chip equals one dollar of
  stablecoin, so balances are intuitive and there is no token speculation in play.
- Provably fair dealing. Every hand is dealt from a commit-reveal shuffle you can verify: the
  table commits to a hashed seed before any card is dealt and reveals it after the hand, so the
  outcome cannot be altered after the fact.
- A live table feel. Animated pixel-art felt, turn timers and time-banks, blinds and antes, side
  pots, all-in splits, showdown reveals, plus chat and emotes.
- Honest by construction. The platform runs the game and holds all hidden information; your
  client only ever receives what you are allowed to see, so opponents' cards are never sent to
  your device before showdown.

## Game Protocol Layer Roles | Cashier and Custody

Chips are claims on the stablecoins you deposit. Deposits and withdrawals are the only on-chain
actions: a single payment contract holds deposited funds, and each withdrawal is authorized by a
signed voucher that you redeem yourself. Everything about gameplay — dealing, betting, balances,
and settlement — happens off the chain for speed, and the chain is used only to move money in and
out.

- Supported deposits: major stablecoins, via an admin-managed whitelist.
- Network: Polygon (EVM).

## Repository

This repository is the platform backend. The pixel-art client lives in a separate repository.

```
packages/    shared protocol types and the on-chain interface
apps/        the real-time game server
services/    chip ledger, deposit indexer, withdrawal signer, and the cashier/lobby API
contracts/   the stablecoin payment contract (Solidity / Foundry)
infra/       local infrastructure
scripts/     local development and deployment helpers
```

## Under development, no simulations or beta yet available for users.

## Status

Early development. The end-to-end experience — deposit stablecoins, sit down and play, withdraw
back to your wallet — works against a local chain. The architecture is still evolving and will
change as the platform grows toward production, including durable storage, scaling,
authentication, compliance, and additional game formats.
