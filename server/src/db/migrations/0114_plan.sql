-- The page "Plan" (server/src/plan). Amounts are decimal CHF, days are Swiss days.
-- What is charged again and again. state off: found in the bookings, but not wanted in the plan; cancelled: gone, and the
-- user wants to know when it is charged again. No amount: not known yet.
CREATE TABLE plan_cost (
  id TEXT PRIMARY KEY,
  party TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('fixed', 'subscription')),
  name TEXT NOT NULL,
  amount REAL,
  every TEXT NOT NULL CHECK (every IN ('month', 'halfyear', 'year')),
  next_day TEXT NOT NULL,
  from_month TEXT,
  until_month TEXT,
  state TEXT NOT NULL CHECK (state IN ('on', 'off', 'cancelled')),
  -- Day the user entered it: a subscription charged after it at another price costs that.
  set_day TEXT NOT NULL
);
CREATE TABLE plan_goal (id TEXT PRIMARY KEY, name TEXT NOT NULL, main INTEGER NOT NULL DEFAULT 0);
-- A new amount or target counts from its day on: what went into the pots before stays.
CREATE TABLE plan_goal_rule (
  goal_id TEXT NOT NULL REFERENCES plan_goal (id) ON DELETE CASCADE,
  from_day TEXT NOT NULL,
  target REAL NOT NULL,
  per_month REAL NOT NULL,
  PRIMARY KEY (goal_id, from_day)
);
-- From the main goal into another one (negative: back).
CREATE TABLE plan_move (id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES plan_goal (id) ON DELETE CASCADE, day TEXT NOT NULL, amount REAL NOT NULL);
CREATE TABLE plan_tax (id TEXT PRIMARY KEY, day TEXT NOT NULL, amount REAL NOT NULL);
-- Where money went to or came from: goal_id, or 'taxes' or 'free'. For money that came the amount asked about and its
-- day: a later salary must not change it.
CREATE TABLE plan_answer (entry_id TEXT PRIMARY KEY REFERENCES entry (id) ON DELETE CASCADE, choice TEXT NOT NULL, came_day TEXT, came_amount REAL, goal_id TEXT REFERENCES plan_goal (id) ON DELETE CASCADE);
CREATE TABLE plan_message (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, day TEXT NOT NULL, content_json TEXT NOT NULL);
