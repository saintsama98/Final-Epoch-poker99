#!/usr/bin/env bash
# Start Postgres, Redis, and TigerBeetle for the beta stack.
# Postgres + Redis via Docker. TigerBeetle runs as a native binary (GHCR image often needs auth).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INFRA="$ROOT/infra"
TB_VERSION="${TB_VERSION:-0.16.30}"
TB_BIN="$INFRA/bin/tigerbeetle"
TB_DATA="$INFRA/data/tb"
TB_PID="$TB_DATA/tigerbeetle.pid"
mkdir -p "$TB_DATA" "$INFRA/bin"

echo "[infra] starting postgres + redis (docker)…"
docker compose -f "$INFRA/docker-compose.yml" up -d postgres redis

echo "[infra] waiting for postgres…"
for _ in $(seq 1 30); do
  if docker compose -f "$INFRA/docker-compose.yml" exec -T postgres pg_isready -U poker -d poker >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "[infra] waiting for redis…"
for _ in $(seq 1 20); do
  if docker compose -f "$INFRA/docker-compose.yml" exec -T redis redis-cli ping 2>/dev/null | grep -q PONG; then
    break
  fi
  sleep 1
done

if [ ! -x "$TB_BIN" ]; then
  arch="$(uname -m)"
  case "$arch" in
    x86_64) tb_zip="tigerbeetle-x86_64-linux.zip" ;;
    aarch64|arm64) tb_zip="tigerbeetle-aarch64-linux.zip" ;;
    *) echo "[infra] unsupported CPU arch for TigerBeetle: $arch"; exit 1 ;;
  esac
  echo "[infra] downloading TigerBeetle $TB_VERSION ($tb_zip)…"
  tmp_zip="$(mktemp)"
  curl -fsSL "https://github.com/tigerbeetle/tigerbeetle/releases/download/${TB_VERSION}/${tb_zip}" -o "$tmp_zip"
  tmp_dir="$(mktemp -d)"
  unzip -qo "$tmp_zip" -d "$tmp_dir"
  mv "$tmp_dir/tigerbeetle" "$TB_BIN"
  chmod +x "$TB_BIN"
  rm -rf "$tmp_dir" "$tmp_zip"
fi

if [ ! -f "$TB_DATA/0_0.tigerbeetle" ]; then
  echo "[infra] formatting TigerBeetle data file (first run)…"
  "$TB_BIN" format --cluster=0 --replica=0 --replica-count=1 "$TB_DATA/0_0.tigerbeetle"
fi

if [ -f "$TB_PID" ] && kill -0 "$(cat "$TB_PID")" 2>/dev/null; then
  echo "[infra] TigerBeetle already running (pid $(cat "$TB_PID"))"
else
  lsof -ti tcp:3000 2>/dev/null | xargs -r kill -9 2>/dev/null || true
  echo "[infra] starting TigerBeetle on :3000…"
  "$TB_BIN" start --addresses=127.0.0.1:3000 "$TB_DATA/0_0.tigerbeetle" >"$TB_DATA/tigerbeetle.log" 2>&1 &
  echo $! >"$TB_PID"
  sleep 2
fi

echo "[infra] ready — postgres :5432 · redis :6379 · tigerbeetle :3000"
