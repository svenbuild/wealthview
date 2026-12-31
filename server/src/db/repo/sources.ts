// Repo for `source` and `sync_state`. All functions are synchronous (better-sqlite3).
import { MANUAL_SOURCE_ID, TRANSIT_SOURCE_ID, type Source, type SourceKind, type SyncState } from '@wealthview/shared';
import type { Db } from '../db';
import { deletingEntries } from './accounts';

export interface SourceRow extends Source {
  /** Sealed secrets (see secrets/sealSecrets); never sent to the web. */
  secretEnc: Buffer | null;
}

type NewSource = Omit<SourceRow, 'hasSecret'>;

interface SourceRecord {
  id: string;
  kind: string;
  name: string;
  config_json: string;
  secret_enc: Buffer | null;
  enabled: number;
  sync_interval_min: number;
  created_at: string;
}

function toSource(row: SourceRecord): SourceRow {
  return {
    id: row.id,
    kind: row.kind as SourceKind,
    name: row.name,
    config: JSON.parse(row.config_json) as Record<string, unknown>,
    hasSecret: row.secret_enc !== null,
    secretEnc: row.secret_enc,
    enabled: row.enabled === 1,
    syncIntervalMin: row.sync_interval_min,
    createdAt: row.created_at,
  };
}

/**
 * All sources with a connector: not the virtual transit source, and not the built-in source of manual entries unless
 * `withManual` (the numbers and the tax report name it; the Sources screen, the scheduler and the checks do not).
 */
export function listSources(db: Db, withManual = false): SourceRow[] {
  const rows = db
    .prepare('SELECT * FROM source WHERE id <> ? AND (id <> ? OR ?) ORDER BY created_at, name, id')
    .all(TRANSIT_SOURCE_ID, MANUAL_SOURCE_ID, withManual ? 1 : 0) as SourceRecord[];
  return rows.map(toSource);
}

/** Null for unknown ids, for the transit source and for the source of manual entries. */
export function getSource(db: Db, id: string): SourceRow | null {
  if (id === TRANSIT_SOURCE_ID || id === MANUAL_SOURCE_ID) return null;
  const row = db.prepare('SELECT * FROM source WHERE id = ?').get(id) as SourceRecord | undefined;
  return row ? toSource(row) : null;
}

export function insertSource(db: Db, source: NewSource): void {
  db.prepare(`INSERT INTO source (id, kind, name, config_json, secret_enc, enabled, sync_interval_min, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    source.id,
    source.kind,
    source.name,
    JSON.stringify(source.config),
    source.secretEnc,
    source.enabled ? 1 : 0,
    source.syncIntervalMin,
    source.createdAt,
  );
}

/** Updates the given fields. A config change must also reset the sync state (see resetSyncState). */
export function updateSource(db: Db, id: string, patch: Partial<Omit<NewSource, 'id' | 'kind' | 'createdAt'>>): void {
  const columns: Record<string, unknown> = {};
  if (patch.name !== undefined) columns.name = patch.name;
  if (patch.config !== undefined) columns.config_json = JSON.stringify(patch.config);
  if (patch.secretEnc !== undefined) columns.secret_enc = patch.secretEnc;
  if (patch.enabled !== undefined) columns.enabled = patch.enabled ? 1 : 0;
  if (patch.syncIntervalMin !== undefined) columns.sync_interval_min = patch.syncIntervalMin;
  const names = Object.keys(columns);
  if (names.length === 0) return;
  db.prepare(`UPDATE source SET ${names.map((name) => `${name} = @${name}`).join(', ')} WHERE id = @id`).run({ ...columns, id });
}

/** Deletes the source; the cascade removes its accounts, entries and sync state. */
export function deleteSource(db: Db, id: string): void {
  if (id === TRANSIT_SOURCE_ID || id === MANUAL_SOURCE_ID) return;
  deletingEntries(db, () => db.prepare('DELETE FROM source WHERE id = ?').run(id));
}

interface SyncRecord {
  source_id: string;
  checkpoint_json: string | null;
  window_json: string | null;
  cursor_json: string | null;
  last_run_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  retry_at: string | null;
}

const parse = (text: string | null): unknown => (text === null ? null : JSON.parse(text));
const stringify = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

export function getSyncState(db: Db, sourceId: string): SyncState | null {
  const row = db.prepare('SELECT * FROM sync_state WHERE source_id = ?').get(sourceId) as SyncRecord | undefined;
  if (!row) return null;
  return {
    sourceId: row.source_id,
    checkpoint: parse(row.checkpoint_json),
    window: parse(row.window_json) as SyncState['window'],
    cursor: parse(row.cursor_json),
    lastRunAt: row.last_run_at,
    lastOkAt: row.last_ok_at,
    lastError: row.last_error,
    retryAt: row.retry_at,
  };
}

/** Creates the row if needed and writes only the given fields. */
export function saveSyncState(db: Db, sourceId: string, patch: Partial<Omit<SyncState, 'sourceId'>>): void {
  const columns: Record<string, string | null> = {};
  if ('checkpoint' in patch) columns.checkpoint_json = stringify(patch.checkpoint);
  if ('window' in patch) columns.window_json = stringify(patch.window);
  if ('cursor' in patch) columns.cursor_json = stringify(patch.cursor);
  if ('lastRunAt' in patch) columns.last_run_at = patch.lastRunAt ?? null;
  if ('lastOkAt' in patch) columns.last_ok_at = patch.lastOkAt ?? null;
  if ('lastError' in patch) columns.last_error = patch.lastError ?? null;
  if ('retryAt' in patch) columns.retry_at = patch.retryAt ?? null;
  db.prepare('INSERT INTO sync_state (source_id) VALUES (?) ON CONFLICT (source_id) DO NOTHING').run(sourceId);
  const names = Object.keys(columns);
  if (names.length === 0) return;
  db.prepare(`UPDATE sync_state SET ${names.map((name) => `${name} = @${name}`).join(', ')} WHERE source_id = @sourceId`).run({
    ...columns,
    sourceId,
  });
}

/** Clears checkpoint, window and cursor so the next sync is a full backfill. */
export function resetSyncState(db: Db, sourceId: string): void {
  saveSyncState(db, sourceId, { checkpoint: null, window: null, cursor: null });
}

/** Ids of the sources the user hid from the statistics. */
export function hiddenSourceIds(db: Db): Set<string> {
  const rows = db.prepare('SELECT id FROM source WHERE hidden = 1').all() as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

export function setSourceHidden(db: Db, id: string, hidden: boolean): void {
  db.prepare('UPDATE source SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id);
}
