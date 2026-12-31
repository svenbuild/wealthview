-- Papers for the tax return (health insurance, salary statement, others), by tax year. The file itself is sealed with the
-- master key and stands apart, so a list never reads it. In the database, so every backup holds it.
CREATE TABLE tax_document (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('health', 'salary', 'other')),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('pdf', 'jpg', 'png', 'heic')),
  size INTEGER NOT NULL,
  added_at TEXT NOT NULL
);
CREATE INDEX tax_document_year ON tax_document (year);
CREATE TABLE tax_document_file (
  document_id TEXT PRIMARY KEY REFERENCES tax_document (id) ON DELETE CASCADE,
  content_enc BLOB NOT NULL
);
