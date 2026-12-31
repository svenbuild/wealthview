-- What the user wrote about a booking. It hangs on what the source calls the booking, not on the row of it: a booking that
-- is removed and read again (a source added anew, another file) has its note again. An entry made by hand is known by its
-- group alone; kind and account are empty then.
CREATE TABLE entry_note (
  source_kind TEXT NOT NULL,
  account_ref TEXT NOT NULL,
  entry_ref TEXT NOT NULL,
  note TEXT NOT NULL,
  PRIMARY KEY (source_kind, account_ref, entry_ref)
);
