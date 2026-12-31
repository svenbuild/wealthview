-- What the user said about a shop the rules do not know (server/src/plan/shops.ts). The category itself is in
-- party_category; here is what was typed, until the AI has made a category of it, and how often the shop is paid.
CREATE TABLE shop_answer (
  party TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  -- Null: not sorted yet.
  category TEXT,
  every TEXT CHECK (every IN ('month', 'halfyear', 'year')),
  tried_at TEXT,
  -- The user has seen what the AI made of it.
  told INTEGER NOT NULL DEFAULT 0
);
