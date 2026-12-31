-- Optional two-factor login (TOTP, PLAN.md 4). At most one row: the secret of the authenticator app, AES-256-GCM with
-- the master key (AAD "two_factor" + "totp_secret"). enabled_at NULL = enrolment started, not confirmed yet (not active).
-- last_step is the last 30-second step a code was accepted for, so no code can be used twice.
CREATE TABLE two_factor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secret_enc BLOB NOT NULL,
  created_at TEXT NOT NULL,
  enabled_at TEXT,
  last_step INTEGER
);

-- One-time recovery codes, SHA-256 of the code only. A used code is deleted.
CREATE TABLE recovery_code (
  code_hash TEXT PRIMARY KEY
);
