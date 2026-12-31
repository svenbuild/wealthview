-- A cost with another amount every calendar year (health insurance): {"2028": 350}. Null: `amount` counts.
ALTER TABLE plan_cost ADD COLUMN year_amounts TEXT;
