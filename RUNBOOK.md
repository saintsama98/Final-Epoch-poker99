# Runbook — play the wired stack on local Anvil

End-to-end on one machine: real backend + on-chain deposits/withdrawals against a local Anvil
chain, played from the actual React client. No faucets, no testnet.

## 1. Start the whole backend (one command)
```bash
cd /mnt/adiii_dev/casual-claude-dev/poker-platform
npm run stack
```
This deploys `PaymentVault` + a test token to Anvil and starts the shared ledger, game-server,
api, and chain-indexer. It prints a banner with the addresses and the exact client `.env.local`
to paste. Leave it running (Ctrl-C stops everything).

## 2. Point the client at it
```bash
cd /mnt/adiii_dev/casual-claude-dev/poker-pixel-client
cp .env.example .env.local
# paste the VITE_* block from the npm run stack banner (vault + token addresses)
npm install   # first time only (adds colyseus.js + viem)
npm run dev
```
Open the printed Vite URL (e.g. http://localhost:5173).

## 3. MetaMask → local Anvil
- Add a custom network: **RPC** `http://127.0.0.1:8545`, **Chain ID** `31337`, **Symbol** `ETH`.
- Import an Anvil test account (pre-funded with ETH for gas), e.g. account #2:
  `0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a`
- Switch MetaMask to that network + account.

## 4. The full loop, from the UI
1. **Onboard** → at the wallet step click **MetaMask** (does a real `eth_requestAccounts`).
2. Open the **Cashier**:
   - Click **🪙 Get N test tokens** (mints the local test stablecoin to your wallet).
   - **Deposit** → approves + calls `PaymentVault.deposit`; the indexer credits your chips and the
     balance updates within a few seconds.
3. **Play** a table — buy-ins are reserved server-side from your real ledger balance; the server
   deals you cards only your client can see.
4. Back in the **Cashier**, **Withdraw** → the api signs an EIP-712 voucher and your wallet redeems
   it on `PaymentVault`; tokens return to your wallet.

## How it's wired (what the client does in server mode)
- `VITE_WS_URL`/`VITE_API_URL` set → `config.serverMode` true → `SessionManager` uses
  `SocketTransport` (colyseus.js) instead of `MockGameServer`. One swap, nothing else changes.
- `VITE_VAULT_ADDRESS`/`VITE_TOKEN_ADDRESS` set → `config.chainMode` true → the Cashier and
  onboarding do real on-chain deposits/withdrawals via `src/web3/chain.ts`, and the displayed chip
  balance is synced from the backend ledger (`AppShell` poller).
- With none of those set, the client stays in standalone **mock mode** exactly as before.

## Troubleshooting
- **Balance doesn't update after deposit:** the indexer credits at the next poll (~1s). Check
  `/tmp/pp-stack/indexer.log`.
- **Withdraw reverts:** ensure the vault holds enough token float (your earlier deposits) and the
  voucher hasn't expired (1h).
- **Wrong network:** MetaMask must be on chainId 31337; the contract's EIP-712 domain is bound to it.
