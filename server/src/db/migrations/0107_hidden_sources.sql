-- A hidden source stays synced but its entries are left out of every statistic (not of the tax report).
ALTER TABLE source ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
