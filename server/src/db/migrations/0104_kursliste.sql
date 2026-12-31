-- ESTV Kursliste per tax year (docs/TAX-EXPORT.md): the extracted year-end values of cryptocurrencies and currencies
-- (json: {"coins": [...], "currencies": [...]}), kept so a tax document can be made again with the same rates.
CREATE TABLE kursliste (
  year INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  json TEXT NOT NULL
);
