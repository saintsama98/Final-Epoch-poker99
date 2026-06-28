#!/usr/bin/env bash
# Boots the game-server (dev free chips) and runs the WS integration smoke against it.
set -euo pipefail
PORT="${PORT:-2588}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
for p in "$PORT"; do lsof -ti tcp:$p 2>/dev/null | xargs -r kill -9 2>/dev/null || true; done
DEV_FREE_CHIPS=1 PORT="$PORT" npx tsx apps/game-server/src/index.ts > /tmp/pp-gs.log 2>&1 &
GS=$!
trap 'kill -9 $GS 2>/dev/null || true; lsof -ti tcp:$PORT 2>/dev/null | xargs -r kill -9 2>/dev/null || true' EXIT
sleep 4
grep -i listening /tmp/pp-gs.log || { echo "server failed:"; cat /tmp/pp-gs.log; exit 1; }
WS_URL="ws://localhost:$PORT" npx tsx apps/game-server/test/integration-smoke.ts
