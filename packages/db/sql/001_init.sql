-- Beta schema: relational app data (not chip balances — those live in TigerBeetle).

CREATE TABLE IF NOT EXISTS players (
  wallet_address TEXT PRIMARY KEY,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS table_catalog (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cash', 'tournament')),
  config JSONB NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hand_history (
  hand_id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL,
  hand_number INT NOT NULL,
  result JSONB NOT NULL,
  server_seed TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hand_history_table_idx ON hand_history (table_id);
CREATE INDEX IF NOT EXISTS hand_history_recorded_idx ON hand_history (recorded_at DESC);
