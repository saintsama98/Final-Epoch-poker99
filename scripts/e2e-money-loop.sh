#!/usr/bin/env bash
# Full cross-process money loop against a LIVE deployed contract. Starts Anvil + deploys,
# then the shared ledger service, game-server, api, and chain-indexer as SEPARATE processes
# (all pointed at the one ledger via LEDGER_URL), then runs the driver test. Tears down after.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LEDGER_PORT=4100; GS_PORT=2577; API_PORT=4090
PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do kill -9 "$pid" 2>/dev/null || true; done
  for p in 8545 $LEDGER_PORT $GS_PORT $API_PORT; do lsof -ti tcp:$p 2>/dev/null | xargs -r kill -9 2>/dev/null || true; done
}
trap cleanup EXIT
cleanup; sleep 1

L=/tmp/pp-e2e; mkdir -p $L

echo "== deploy contract to local anvil =="
RPC_URL=http://127.0.0.1:8545 bash scripts/devnet.sh >/dev/null 2>&1
set -a; source "$ROOT/.env.local"; set +a
echo "   VAULT=$VAULT_ADDRESS  TOKEN=$TEST_TOKEN_ADDRESS"

export LEDGER_URL="http://localhost:$LEDGER_PORT"
export CONFIRMATIONS=0   # Anvil auto-mines one block per tx; process head inclusive

echo "== start ledger service =="
LEDGER_PORT=$LEDGER_PORT npx tsx services/ledger/src/service.ts >$L/ledger.log 2>&1 & PIDS+=($!)
echo "== start game-server (shared ledger, no free chips) =="
PORT=$GS_PORT npx tsx apps/game-server/src/index.ts >$L/gs.log 2>&1 & PIDS+=($!)
echo "== start api (shared ledger + signer) =="
API_PORT=$API_PORT npx tsx services/api/src/index.ts >$L/api.log 2>&1 & PIDS+=($!)
echo "== start chain-indexer (shared ledger sink) =="
POLL_INTERVAL_MS=500 npx tsx services/chain-indexer/src/index.ts >$L/indexer.log 2>&1 & PIDS+=($!)

# Wait for services. HTTP health for ledger/api; raw TCP for the Colyseus game-server
# (it doesn't answer a plain GET, so curl would block).
http_up() { for _ in $(seq 1 40); do curl -s --max-time 2 -o /dev/null "$1" && return 0; sleep 0.5; done; return 1; }
tcp_up()  { for _ in $(seq 1 40); do (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0; sleep 0.5; done; return 1; }
http_up "http://localhost:$LEDGER_PORT/health" || { echo "ledger not up"; cat $L/ledger.log; exit 1; }
http_up "http://localhost:$API_PORT/health"    || { echo "api not up"; cat $L/api.log; exit 1; }
tcp_up  "$GS_PORT"                             || { echo "game-server not up"; cat $L/gs.log; exit 1; }
sleep 1

echo "== run money-loop driver =="
RPC_URL=http://127.0.0.1:8545 \
API_URL="http://localhost:$API_PORT" \
WS_URL="ws://localhost:$GS_PORT" \
VAULT_ADDRESS="$VAULT_ADDRESS" \
TEST_TOKEN_ADDRESS="$TEST_TOKEN_ADDRESS" \
  npx tsx apps/game-server/test/money-loop.ts
CODE=$?

if [ $CODE -ne 0 ]; then
  echo "=== indexer.log (tail) ==="; tail -8 $L/indexer.log
  echo "=== api.log (tail) ==="; tail -8 $L/api.log
fi
exit $CODE
