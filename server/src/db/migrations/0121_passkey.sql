-- Passkeys (WebAuthn, DESIGN.md 4): only the public half, the private one never leaves the user's device.
CREATE TABLE passkey (
  -- The credential id the browser gave, base64url.
  id TEXT PRIMARY KEY,
  -- The address it belongs to (host name without port).
  host TEXT NOT NULL,
  -- SubjectPublicKeyInfo (DER).
  public_key BLOB NOT NULL,
  -- Signature counter; most passkeys always say 0.
  counter INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
