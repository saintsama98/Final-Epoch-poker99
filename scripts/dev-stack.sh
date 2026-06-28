#!/usr/bin/env bash
# Bring up the FULL backend stack on local Anvil and keep it running (Ctrl-C to stop).
# Starts: anvil + contract deploy, shared ledger, game-server, api, chain-indexer.
# After this is up, configure the client (.env.local) with the printed addresses and `npm run dev`.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LEDGER_PORT="${LEDGER_PORT:-4100}"; GS_PORT="${PORT:-2567}"; API_PORT="${API_PORT:-4000}"
PIDS=()
cleanup() {
  echo; echo "[dev-stack] stopping…"
  for pid in "${PIDS[@]:-}"; do kill -9 "$pid" 2>/dev/null || true; done
  for p in 8545 $LEDGER_PORT $GS_PORT $API_PORT; do lsof -ti tcp:$p 2>/dev/null | xargs -r kill -9 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM
cleanup; sleep 1
L=/tmp/pp-stack; mkdir -p $L

echo "[dev-stack] deploying contract to anvil…"
RPC_URL=http://127.0.0.1:8545 bash scripts/devnet.sh >/dev/null 2>&1
set -a; source "$ROOT/.env.local"; set +a

export LEDGER_URL="http://localhost:$LEDGER_PORT"
export CONFIRMATIONS=0

# Data/chain services run in watch mode so code fixes hot-reload without an Anvil restart.
LEDGER_PORT=$LEDGER_PORT npx tsx watch services/ledger/src/service.ts >$L/ledger.log 2>&1 & PIDS+=($!)
PORT=$GS_PORT npx tsx apps/game-server/src/index.ts >$L/gs.log 2>&1 & PIDS+=($!)
API_PORT=$API_PORT npx tsx watch services/api/src/index.ts >$L/api.log 2>&1 & PIDS+=($!)
POLL_INTERVAL_MS=800 npx tsx watch services/chain-indexer/src/index.ts >$L/indexer.log 2>&1 & PIDS+=($!)

sleep 4
cat <<EOF

╭─ Pixel Poker backend is UP ────────────────────────────────────────────────
│  WS (game-server) : ws://localhost:$GS_PORT
│  API (cashier)    : http://localhost:$API_PORT
│  Ledger service   : http://localhost:$LEDGER_PORT
│  Anvil RPC        : http://127.0.0.1:8545   (chainId 31337)
│  PaymentVault     : $VAULT_ADDRESS
│  Test token       : $TEST_TOKEN_ADDRESS
│
│  Client .env.local:
│    VITE_WS_URL=ws://localhost:$GS_PORT
│    VITE_API_URL=http://localhost:$API_PORT
│    VITE_CHAIN_ID=31337
│    VITE_RPC_URL=http://127.0.0.1:8545
│    VITE_VAULT_ADDRESS=$VAULT_ADDRESS
│    VITE_TOKEN_ADDRESS=$TEST_TOKEN_ADDRESS
│    VITE_TOKEN_DECIMALS=6
│
│  Logs: $L/*.log     ·     Ctrl-C to stop everything
╰────────────────────────────────────────────────────────────────────────────
EOF
wait
