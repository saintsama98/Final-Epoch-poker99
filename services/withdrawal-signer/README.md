# services/withdrawal-signer

Produces EIP-712 `WithdrawVoucher`s signed by the authorized signer key — the only place
that authorizes value leaving the vault. The EIP-712 domain + voucher type are FROZEN and
imported from `@pixelpoker/chain-interface`, so the signer can never drift from the on-chain
verifier (see `/mnt/adiii_dev/casual-claude-dev/poker-platform/INTEGRATION.md` §3).

## Modules
- `src/signer.ts` — `WithdrawalSigner` class. Standalone-usable: construct with
  `{ privateKey, chainId, verifyingContract }`, call `signVoucher({ user, token, amount, nonce, expiry })`
  → `{ voucher, signature }`. Exposes `signerAddress` (the address you set on-chain via
  `PaymentVault.setSigner`).
- `src/server.ts` — tiny `node:http` server (no framework). `POST /sign` → signed voucher;
  `GET /health` → `{ ok, signerAddress, chainId, verifyingContract }`.
- `src/index.ts` — entry point; wires the signer to the HTTP server from env.

## Run the signer service
```bash
SIGNER_PRIVATE_KEY=0x<key> \
VAULT_ADDRESS=0x<deployed PaymentVault> \
CHAIN_ID=80002 \
PORT=8787 \
npm start            # tsx src/index.ts

# then:
curl -s localhost:8787/health
curl -s -X POST localhost:8787/sign -H 'content-type: application/json' \
  -d '{"user":"0x..","token":"0x..","amount":"250000","nonce":"42","expiry":"2000000000"}'
```

## Cross-language E2E proof (`test/e2e-anvil.mjs`)
Proves a viem-signed voucher verifies inside the Solidity `PaymentVault`: deploys
`PaymentVault` + `MintableERC20` from the forge artifacts, whitelists + funds, signs a voucher
with the real `WithdrawalSigner`, redeems it on-chain (asserts success + balance increase), and
asserts a replayed nonce reverts.

Prerequisites (one-time, from the repo root):
```bash
cd /mnt/adiii_dev/casual-claude-dev/poker-platform
npm install                       # installs viem + tsx
( cd contracts && forge build )   # produces out/ artifacts the e2e loads
```

Run it:
```bash
# 1. start a local devchain (separate terminal, leave it running)
anvil

# 2. run the proof
cd /mnt/adiii_dev/casual-claude-dev/poker-platform/services/withdrawal-signer
npm run e2e                        # tsx test/e2e-anvil.mjs
```
Override the RPC with `RPC_URL=...` if Anvil is not on `http://127.0.0.1:8545`. The script uses
Anvil's deterministic accounts (#0 admin/deployer, #1 signer, #2 user) and reads the chainId live
so the EIP-712 domain matches the chain it deploys to. Expected tail output:
`✓✓ E2E PASSED — viem-signed EIP-712 voucher verified inside Solidity PaymentVault.`

## The matching contract-side check
`contracts/test/eip712-vector.json` (a fixed vector produced by this signer) is consumed by
`contracts/test/Eip712Vector.t.sol`, which asserts `ECDSA.recover` returns the known signer
address — the static, no-backend-required half of the same proof. Run with `forge test` in
`contracts/`.
