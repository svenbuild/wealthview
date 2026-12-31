-- Built-in source of manual entries (MANUAL_SOURCE_ID). Not a SourceKind: no connector, never synced, not listed on
-- the Sources screen. Its accounts are the manual accounts the user names; manual entries on other accounts belong to
-- those accounts (their external ids start with "manual:").
INSERT INTO source (id, kind, name, config_json, enabled, sync_interval_min, created_at)
VALUES ('manual', 'manual', 'Manual', '{}', 0, 0, '1970-01-01T00:00:00.000Z');
