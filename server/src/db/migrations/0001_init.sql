-- WealthView schema (PLAN.md 2.2). Later changes only as new files <N>xx_<topic>.sql.
-- Ids are text (ULID), times UTC ISO strings, days YYYY-MM-DD, quantities decimal strings.
-- Engine output tables hold one set of rows per display currency (CHF, USD).

CREATE TABLE source (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_enc BLOB,
  enabled INTEGER NOT NULL DEFAULT 1,
  sync_interval_min INTEGER NOT NULL DEFAULT 60,
  created_at TEXT NOT NULL
);

CREATE TABLE sync_state (
  source_id TEXT PRIMARY KEY REFERENCES source (id) ON DELETE CASCADE,
  checkpoint_json TEXT,
  window_json TEXT,
  cursor_json TEXT,
  last_run_at TEXT,
  last_ok_at TEXT,
  last_error TEXT
);

CREATE TABLE account (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES source (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('exchange', 'wallet', 'bank', 'depot', 'transit')),
  chain TEXT,
  backfill_complete INTEGER NOT NULL DEFAULT 0,
  UNIQUE (source_id, external_id)
);

CREATE TABLE asset (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('crypto', 'fiat', 'stock', 'fund')),
  decimals INTEGER NOT NULL DEFAULT 8,
  price_ref_json TEXT,
  hidden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE entry (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  time TEXT NOT NULL,
  group_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('trade', 'fee', 'deposit', 'withdrawal', 'transfer_in', 'transfer_out',
                                     'income', 'internal', 'adjustment')),
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  amount TEXT NOT NULL,
  tx_hash TEXT,
  quote_chf REAL,
  note TEXT,
  raw_json TEXT,
  UNIQUE (account_id, external_id)
);
CREATE INDEX entry_time ON entry (time);
CREATE INDEX entry_group ON entry (group_id);
CREATE INDEX entry_asset_time ON entry (asset_id, time);
CREATE INDEX entry_tx_hash ON entry (tx_hash) WHERE tx_hash IS NOT NULL;

CREATE TABLE entry_override (
  entry_id TEXT PRIMARY KEY REFERENCES entry (id) ON DELETE CASCADE,
  kind_override TEXT CHECK (kind_override IN ('trade', 'fee', 'deposit', 'withdrawal', 'transfer_in',
                                              'transfer_out', 'income', 'internal', 'adjustment')),
  chf_value_override REAL,
  ignored INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE transfer_link (
  out_entry_id TEXT NOT NULL REFERENCES entry (id) ON DELETE CASCADE,
  in_entry_id TEXT NOT NULL REFERENCES entry (id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('confirmed', 'rejected')),
  PRIMARY KEY (out_entry_id, in_entry_id)
);

CREATE TABLE balance_snapshot (
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  time TEXT NOT NULL,
  amount TEXT NOT NULL,
  aligned INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, asset_id, time)
);

-- Prices are stored in CHF only. USD values are derived exactly from the USD row (USD in CHF) of the same day.
CREATE TABLE price_daily (
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  chf REAL NOT NULL,
  provider TEXT NOT NULL,
  PRIMARY KEY (asset_id, day)
);

CREATE TABLE price_latest (
  asset_id TEXT PRIMARY KEY REFERENCES asset (id) ON DELETE CASCADE,
  chf REAL NOT NULL,
  time TEXT NOT NULL,
  provider TEXT NOT NULL
);

-- Engine output, written in one transaction per recompute.
CREATE TABLE daily_position (
  currency TEXT NOT NULL CHECK (currency IN ('CHF', 'USD')),
  day TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  quantity TEXT NOT NULL,
  value REAL,
  cost REAL NOT NULL,
  PRIMARY KEY (currency, day, account_id, asset_id)
);

CREATE TABLE realized_event (
  id INTEGER PRIMARY KEY,
  currency TEXT NOT NULL CHECK (currency IN ('CHF', 'USD')),
  entry_group TEXT NOT NULL,
  time TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  quantity TEXT NOT NULL,
  proceeds REAL NOT NULL,
  cost REAL NOT NULL,
  pnl REAL NOT NULL
);
CREATE INDEX realized_event_asset ON realized_event (currency, asset_id, time);

-- One row per entry and flow kind; daily totals are sums.
CREATE TABLE daily_flow (
  currency TEXT NOT NULL CHECK (currency IN ('CHF', 'USD')),
  day TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES entry (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('deposit', 'withdrawal', 'income', 'fee_trade', 'fee_network', 'fee_withdrawal')),
  quantity TEXT NOT NULL,
  value REAL,
  PRIMARY KEY (currency, entry_id, kind)
);
CREATE INDEX daily_flow_day ON daily_flow (currency, day);

CREATE TABLE engine_meta (
  currency TEXT NOT NULL CHECK (currency IN ('CHF', 'USD')),
  key TEXT NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (currency, key)
);

CREATE TABLE session (
  id_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);

CREATE TABLE setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Virtual source and account for transfers in flight. Not a SourceKind: not in the registry, scheduler or Sources screen.
INSERT INTO source (id, kind, name, config_json, enabled, sync_interval_min, created_at)
VALUES ('transit', 'transit', 'Transit', '{}', 0, 0, '1970-01-01T00:00:00.000Z');
INSERT INTO account (id, source_id, external_id, name, type, chain, backfill_complete)
VALUES ('transit', 'transit', 'transit', 'In transit', 'transit', NULL, 1);

-- Base currency and the second display currency.
INSERT INTO asset (id, symbol, name, kind, decimals, price_ref_json, hidden)
VALUES ('CHF', 'CHF', 'Swiss franc', 'fiat', 2, '{"fiat":"CHF"}', 0),
       ('USD', 'USD', 'US dollar', 'fiat', 2, '{"fiat":"USD"}', 0);
