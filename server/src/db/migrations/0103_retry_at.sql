-- Time before which the scheduler does not start a source again, after its provider refused (rate limit, no answer).
ALTER TABLE sync_state ADD COLUMN retry_at TEXT;
