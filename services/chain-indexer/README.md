# services/chain-indexer

Watches `PaymentVault` `Deposit`/`Withdraw` events (viem) and drives a pluggable `LedgerSink`.
On a confirmed `Deposit` it reads the token's `decimals()`, normalizes the raw amount to
canonical 6-decimal chip units (`toChipUnits`), and credits the ledger. On a confirmed
`Withdraw` it posts the pending debit. Idempotency key = `${txHash}:${logIndex}` (deduped here
and required to be idempotent in the sink). See
`/mnt/adiii_dev/casual-claude-dev/poker-platform/INTEGRATION.md` §1–§2.

## Modules
- `src/sink.ts` — `LedgerSink` interface (`creditDeposit` / `postWithdrawal`) + `ConsoleLedgerSink`
  default. Swap in the TigerBeetle-backed sink from `services/ledger` at integration.
- `src/indexer.ts` — `startIndexer(opts)` → `{ tick, stop, processedKeys }`. `tick()` is exposed
  so it can be driven deterministically in tests.
- `src/index.ts` — entry point; builds the indexer + `ConsoleLedgerSink` from env.

## Finality / reorg model
Local/Anvil: polls and treats `head - CONFIRMATIONS` as final (`CONFIRMATIONS=1` is plenty on a
single-node devchain; set `0` to index the latest block immediately in tests). **Production
(Polygon PoS)**: credit/post only at *milestone* (Heimdall checkpoint) finality, fed by Alchemy
Address Activity webhooks, and reverse the ledger movement when Alchemy re-fires an event with
`removed:true` (reorg). The polling path here is the deterministic fallback for that same sink.

## Run
```bash
RPC_URL=http://127.0.0.1:8545 \
VAULT_ADDRESS=0x<deployed PaymentVault> \
CONFIRMATIONS=1 \
npm start            # tsx src/index.ts
```
With Anvil running and `forge script script/Deploy.s.sol` having deployed a vault, deposits to
that vault will print `[ledger] CREDIT ...` lines via the default console sink.
