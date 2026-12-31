-- Price source the price service resolved by itself for an asset (PLAN.md 2.4), as JSON (AutoPrice). The user's
-- mapping in price_ref_json always wins over it.
ALTER TABLE asset ADD COLUMN auto_price_json TEXT;
