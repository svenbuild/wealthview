-- The asset an income comes from when it is paid in another one: a fund's dividend in money belongs to the fund.
ALTER TABLE entry ADD COLUMN of_asset TEXT;
UPDATE entry SET of_asset = (
  SELECT id FROM asset WHERE id LIKE 'ISIN:CH%' AND entry.note LIKE '%Valoren-Nr. ' || ltrim(substr(id, 8, 9), '0') || ',%'
) WHERE kind = 'income' AND note LIKE 'Bardividende%';

-- What a fee was for. Only the list of allowed kinds changes; the next recompute names them.
CREATE TABLE daily_flow_new (
  currency TEXT NOT NULL CHECK (currency IN ('CHF', 'USD')),
  day TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES account (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES entry (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('deposit', 'withdrawal', 'income', 'fee_trade', 'fee_deposit', 'fee_withdrawal', 'fee_network', 'fee_staking', 'fee_bank')),
  quantity TEXT NOT NULL,
  value REAL,
  PRIMARY KEY (currency, entry_id, kind)
);
INSERT INTO daily_flow_new SELECT currency, day, account_id, asset_id, entry_id, kind, quantity, value FROM daily_flow;
DROP TABLE daily_flow;
ALTER TABLE daily_flow_new RENAME TO daily_flow;
CREATE INDEX daily_flow_day ON daily_flow (currency, day);

-- 1: the event is a fee that was lost, no sale.
ALTER TABLE realized_event ADD COLUMN fee INTEGER NOT NULL DEFAULT 0;

-- The futures account of Kraken gets its own account; the next sync reads what its bookings are (MAPPING_VERSION).
INSERT INTO account (id, source_id, external_id, name, type, chain, backfill_complete)
SELECT substr(account.id, 1, 23) || 'FUT', account.source_id, 'futures', 'Kraken Futures collateral', 'exchange', NULL, account.backfill_complete
FROM account JOIN source ON source.id = account.source_id
WHERE source.kind = 'kraken' AND account.external_id = 'spot'
  AND EXISTS (SELECT 1 FROM entry WHERE entry.account_id = account.id AND entry.raw_json LIKE '%"type":"derivatives%');
UPDATE entry SET
  group_id = substr(account_id, 1, 23) || 'FUT:' || replace(external_id, ':fee', ''),
  account_id = substr(account_id, 1, 23) || 'FUT'
WHERE raw_json LIKE '%"type":"derivatives%'
  AND account_id IN (SELECT account.id FROM account JOIN source ON source.id = account.source_id WHERE source.kind = 'kraken' AND account.external_id = 'spot');
