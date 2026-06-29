#!/usr/bin/env bash
# Beta stack: infra (Postgres + Redis + TigerBeetle) + Anvil + all backend services.
# DEV_FREE_CHIPS=1 lets testers sit without depositing. Ctrl-C stops app processes (infra keeps running).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LEDGER_PORT="${LEDGER_PORT:-4100}"; GS_PORT="${PORT:-2567}"; API_PORT="${API_PORT:-4000}"
PIDS=()
cleanup() {
  echo; echo "[beta-stack] stopping app processes…"
  for pid in "${PIDS[@]:-}"; do kill -9 "$pid" 2>/dev/null || true; done
  for p in 8545 $LEDGER_PORT $GS_PORT $API_PORT; do lsof -ti tcp:$p 2>/dev/null | xargs -r kill -9 2>/dev/null || true; done
}
trap cleanup EXIT INT TERM
cleanup; sleep 1
L=/tmp/pp-stack; mkdir -p $L

echo "[beta-stack] starting data stores…"
bash scripts/infra-up.sh

export DATABASE_URL="${DATABASE_URL:-postgresql://poker:poker@127.0.0.1:5432/poker}"
export REDIS_URL="${REDIS_URL:-redis://127.0.0.1:6379}"
export TIGERBEETLE_ADDRESS="${TIGERBEETLE_ADDRESS:-127.0.0.1:3000}"
export DEV_FREE_CHIPS="${DEV_FREE_CHIPS:-1}"

echo "[beta-stack] deploying contract to anvil…"
RPC_URL=http://127.0.0.1:8545 bash scripts/devnet.sh >/dev/null 2>&1
set -a; source "$ROOT/.env.local"; set +a

export LEDGER_URL="http://localhost:$LEDGER_PORT"
export CONFIRMATIONS=0

LEDGER_PORT=$LEDGER_PORT TIGERBEETLE_ADDRESS=$TIGERBEETLE_ADDRESS npx tsx watch services/ledger/src/service.ts >$L/ledger.log 2>&1 & PIDS+=($!)
DATABASE_URL=$DATABASE_URL REDIS_URL=$REDIS_URL DEV_FREE_CHIPS=$DEV_FREE_CHIPS LEDGER_URL=$LEDGER_URL PORT=$GS_PORT npx tsx watch apps/game-server/src/index.ts >$L/gs.log 2>&1 & PIDS+=($!)
DATABASE_URL=$DATABASE_URL API_PORT=$API_PORT LEDGER_URL=$LEDGER_URL npx tsx watch services/api/src/index.ts >$L/api.log 2>&1 & PIDS+=($!)
POLL_INTERVAL_MS=800 LEDGER_URL=$LEDGER_URL npx tsx watch services/chain-indexer/src/index.ts >$L/indexer.log 2>&1 & PIDS+=($!)

sleep 6
cat <<EOF

╭─ Final Epoch beta stack is UP ─────────────────────────────────────────────
│  WS (game-server) : ws://localhost:$GS_PORT
│  API (cashier)    : http://localhost:$API_PORT
│  Ledger service   : http://localhost:$LEDGER_PORT
│  Postgres         : $DATABASE_URL
│  Redis            : $REDIS_URL
│  TigerBeetle      : $TIGERBEETLE_ADDRESS
│  Anvil RPC        : http://127.0.0.1:8545   (chainId 31337)
│  PaymentVault     : $VAULT_ADDRESS
│  Test token       : $TEST_TOKEN_ADDRESS
│  DEV_FREE_CHIPS   : $DEV_FREE_CHIPS
│
│  Client .env.local (poker-pixel-client):
│    VITE_WS_URL=ws://localhost:$GS_PORT
│    VITE_API_URL=http://localhost:$API_PORT
│    VITE_CHAIN_ID=31337
│    VITE_RPC_URL=http://127.0.0.1:8545
│    VITE_VAULT_ADDRESS=$VAULT_ADDRESS
│    VITE_TOKEN_ADDRESS=$TEST_TOKEN_ADDRESS
│    VITE_TOKEN_DECIMALS=6
│
│  Logs: $L/*.log     ·     Ctrl-C stops apps (docker infra stays up)
╰────────────────────────────────────────────────────────────────────────────
EOF
wait
