-- A picture the user picked for an asset, an account or a source. In the database, so every backup holds it.
CREATE TABLE picked_logo (
  -- asset:<id>, account:<id> or source:<id>
  target TEXT PRIMARY KEY,
  -- WebP, 64 and 128 pixels wide.
  small BLOB NOT NULL,
  large BLOB NOT NULL,
  -- Changes with the picture, for its address.
  version INTEGER NOT NULL
);
CREATE TRIGGER picked_logo_asset AFTER DELETE ON asset BEGIN DELETE FROM picked_logo WHERE target = 'asset:' || OLD.id; END;
CREATE TRIGGER picked_logo_account AFTER DELETE ON account BEGIN DELETE FROM picked_logo WHERE target = 'account:' || OLD.id; END;
CREATE TRIGGER picked_logo_source AFTER DELETE ON source BEGIN DELETE FROM picked_logo WHERE target = 'source:' || OLD.id; END;
