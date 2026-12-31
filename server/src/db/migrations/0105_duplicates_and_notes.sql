-- An account that repeats an account of an older source (the same Binance account, wallet key or address, stored
-- before WealthView refused such sources): the id of the account kept. Its entries and balances are left out.
ALTER TABLE account ADD COLUMN duplicate_of TEXT;
-- A plain note about the last good sync that is no error (e.g. AVAX moved to the P-Chain is not read).
ALTER TABLE sync_state ADD COLUMN note TEXT;
