-- What money at the bank is spent on. The rules are in the code (bank/categories.ts); here is what the user made of them:
-- the category of a shop, categories of their own, and other names for the fixed ones.
CREATE TABLE spending_category (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE party_category (party TEXT PRIMARY KEY, category TEXT NOT NULL);
