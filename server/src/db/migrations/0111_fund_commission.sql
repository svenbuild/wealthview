-- What the bank keeps of a fund purchase, a fee of its own from now on (entriesOf in connectors/raiffeisen/bookings.ts):
-- the amount less the shares at their price, which the text names last ("Kurs CHF 1'234.50").
CREATE TEMP TABLE commission AS
SELECT paid.id AS id, paid.amount + 0.0 AS amount,
  round(paid.amount + round(fund.amount * CAST(replace(substr(paid.note, instr(paid.note, 'Kurs CHF ') + 9), '''', '') AS REAL), 2), 2) AS kept
FROM entry AS paid JOIN entry AS fund ON fund.account_id = paid.account_id AND fund.external_id = paid.external_id || ':fund'
WHERE paid.kind = 'trade' AND paid.note LIKE '%Kurs CHF %'
  -- What the user ignored or corrected stays as it is.
  AND NOT EXISTS (SELECT 1 FROM entry_override WHERE entry_id IN (paid.id, fund.id))
  AND NOT EXISTS (SELECT 1 FROM entry AS fee WHERE fee.account_id = paid.account_id AND fee.external_id = paid.external_id || ':fee');
DELETE FROM commission WHERE kept >= 0 OR abs(kept) >= abs(amount) * 0.05;
INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, note, raw_json)
SELECT substr(entry.id, 1, 23) || 'FEE', account_id, external_id || ':fee', time, group_id, 'fee', asset_id, printf('%.2f', kept), note, 'null' FROM entry JOIN commission ON commission.id = entry.id;
UPDATE entry SET amount = (SELECT printf('%.2f', commission.amount - commission.kept) FROM commission WHERE commission.id = entry.id) WHERE id IN (SELECT id FROM commission);
DROP TABLE commission;

-- What the bank charges for a savings plan belongs to the fund it names.
UPDATE entry SET of_asset = 'ISIN:' || upper(substr(note, instr(lower(note), 'sparplan mit isin ') + 18, 12))
WHERE kind = 'fee' AND external_id LIKE '%:fee' AND lower(note) LIKE '%sparplan mit isin %';
