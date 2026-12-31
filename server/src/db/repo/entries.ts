// Repo for `entry`, `entry_override` and `transfer_link`.
// Upserts use INSERT ... ON CONFLICT (account_id, external_id) DO UPDATE and keep the entry id:
// INSERT OR REPLACE would delete the row and cascade-delete its override and transfer links.
import { entryOrigin, MANUAL_ENTRY_PREFIX, newId, rawToEntry, type Entry, type EntryKind, type EntryOverride, type RawEntry, type TransferLink } from '@wealthview/shared';
import type { Db } from '../db';
import { keepUntilChanged } from '../kept';

interface EntryFilter {
  sourceId?: string;
  accountId?: string;
  assetId?: string;
  kind?: EntryKind;
  from?: string;
  to?: string;
  text?: string;
  /** Entries found by something else than their own text. */
  noted?: string[];
  offset?: number;
  limit?: number;
}

/**
 * Stores connector entries of one account idempotently. Returns the number of new rows. An entry stored just like that
 * already (every sync reads the last day again) is not written, so what is kept in memory of the entries stays valid.
 */
export function upsertEntries(db: Db, accountId: string, entries: RawEntry[]): number {
  const upsert = db.prepare(`INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, tx_hash, quote_chf, note, pair, of_asset, raw_json)
    VALUES (@id, @accountId, @externalId, @time, @groupId, @kind, @assetId, @amount, @txHash, @quoteChf, @note, @pair, @ofAsset, @rawJson)
    ON CONFLICT (account_id, external_id) DO UPDATE SET time = excluded.time, group_id = excluded.group_id, kind = excluded.kind,
      asset_id = excluded.asset_id, amount = excluded.amount, tx_hash = excluded.tx_hash, quote_chf = excluded.quote_chf,
      note = excluded.note, pair = excluded.pair, of_asset = excluded.of_asset, raw_json = excluded.raw_json
    WHERE (time, group_id, kind, asset_id, amount, tx_hash, quote_chf, note, pair, of_asset, raw_json) IS NOT (excluded.time, excluded.group_id, excluded.kind,
      excluded.asset_id, excluded.amount, excluded.tx_hash, excluded.quote_chf, excluded.note, excluded.pair, excluded.of_asset, excluded.raw_json)`);
  const known = db.prepare(KNOWN_ENTRY);
  let added = 0;
  for (const raw of entries) {
    if (known.get(accountId, raw.externalId) === undefined) added++;
    const entry = rawToEntry(raw, accountId, newId(Date.parse(raw.time)));
    upsert.run({ ...entry, rawJson: JSON.stringify(raw.raw ?? null) });
  }
  return added;
}

/** Deletes the entries of an account that are not among `externalIds`; the ones the user made stay. */
export function deleteEntriesNotIn(db: Db, accountId: string, externalIds: string[]): void {
  const keep = new Set(externalIds);
  deleteEntries(db, accountId, knownEntryIds(db, accountId, '').filter((id) => !keep.has(id) && entryOrigin(id) === null));
}

export function deleteEntries(db: Db, accountId: string, externalIds: string[]): void {
  const remove = db.prepare('DELETE FROM entry WHERE account_id = ? AND external_id = ?');
  for (const id of externalIds) remove.run(accountId, id);
}

/** Bookings and balances of an account whose currency was another one all along; the entries the user made stay. Returns how many changed. */
export function setAccountCurrency(db: Db, accountId: string, currency: string): number {
  const other = "account_id = @accountId AND asset_id <> @currency AND asset_id IN (SELECT id FROM asset WHERE kind = 'fiat')";
  const changed = db.prepare(`UPDATE entry SET asset_id = @currency WHERE ${other} AND external_id NOT LIKE '${MANUAL_ENTRY_PREFIX}%'`).run({ accountId, currency }).changes;
  if (changed > 0) db.prepare(`UPDATE OR REPLACE balance_snapshot SET asset_id = @currency WHERE ${other}`).run({ accountId, currency });
  return changed;
}

const KNOWN_ENTRY = 'SELECT 1 FROM entry WHERE account_id = ? AND external_id = ?';

/** Backs SyncContext.isKnown. */
export function isKnownEntry(db: Db, accountId: string, externalId: string): boolean {
  return db.prepare(KNOWN_ENTRY).get(accountId, externalId) !== undefined;
}

/** Backs SyncContext.knownIds. */
export function knownEntryIds(db: Db, accountId: string, prefix: string): string[] {
  const rows = db.prepare('SELECT external_id AS id FROM entry WHERE account_id = ? AND external_id >= ? AND external_id < ? ORDER BY external_id').all(accountId, prefix, `${prefix}\uffff`);
  return (rows as { id: string }[]).map((row) => row.id);
}

const ENTRY_COLUMNS = `entry.id, entry.account_id AS accountId, entry.external_id AS externalId, entry.time, entry.group_id AS groupId,
  entry.kind, entry.asset_id AS assetId, entry.amount, entry.tx_hash AS txHash, entry.quote_chf AS quoteChf, entry.note, entry.pair, entry.of_asset AS ofAsset`;

/** Newest first. `from`/`to` are days or times (a day includes the whole day). `text` searches asset, note, tx hash and external id. */
export function listEntries(db: Db, filter: EntryFilter = {}): { total: number; rows: Entry[] } {
  const conditions: string[] = [];
  const values: Record<string, string | number> = {};
  const add = (condition: string, key: string, value: string | number | undefined) => {
    if (value === undefined || value === '') return;
    conditions.push(condition);
    values[key] = value;
  };
  add('account.source_id = @sourceId', 'sourceId', filter.sourceId);
  add('entry.account_id = @accountId', 'accountId', filter.accountId);
  // A fund's dividends are among its entries, whatever they were paid in.
  add('(entry.asset_id = @assetId OR entry.of_asset = @assetId)', 'assetId', filter.assetId);
  add('entry.kind = @kind', 'kind', filter.kind);
  add('entry.time >= @from', 'from', filter.from);
  // A plain day as upper bound includes that whole day.
  add('entry.time <= @to', 'to', filter.to && filter.to.length === 10 ? `${filter.to}T99` : filter.to);
  add(
    "(entry.id IN (SELECT value FROM json_each(@noted)) OR entry.asset_id LIKE @text ESCAPE '\\' OR entry.note LIKE @text ESCAPE '\\' OR entry.tx_hash LIKE @text ESCAPE '\\' OR entry.external_id LIKE @text ESCAPE '\\')",
    'text',
    filter.text ? `%${filter.text.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : undefined,
  );
  if (filter.text) values.noted = JSON.stringify(filter.noted ?? []);
  // Entries of an account another (older) source reads too are left out everywhere, so nothing counts twice.
  conditions.push('account.duplicate_of IS NULL');
  const where = `WHERE ${conditions.join(' AND ')}`;
  const from = 'FROM entry JOIN account ON account.id = entry.account_id';
  const total = (db.prepare(`SELECT COUNT(*) AS n ${from} ${where}`).get(values) as { n: number }).n;
  const page = filter.limit === undefined ? '' : 'LIMIT @limit OFFSET @offset';
  if (filter.limit !== undefined) Object.assign(values, { limit: filter.limit, offset: filter.offset ?? 0 });
  const rows = db.prepare(`SELECT ${ENTRY_COLUMNS} ${from} ${where} ORDER BY entry.time DESC, entry.id DESC ${page}`).all(values) as Entry[];
  return { total, rows };
}

/** Every entry that counts (listEntries without a filter), oldest first. Kept in memory and shared: never change it. */
export const allEntries = keepUntilChanged(['account', 'entry'], (db: Db): readonly Entry[] => listEntries(db).rows.reverse());

/** allEntries by id. */
export const entriesById = keepUntilChanged(['account', 'entry'], (db: Db): ReadonlyMap<string, Entry> => new Map(allEntries(db).map((entry) => [entry.id, entry])));

export function getEntry(db: Db, id: string): Entry | null {
  return (db.prepare(`SELECT ${ENTRY_COLUMNS} FROM entry WHERE id = ?`).get(id) as Entry | undefined) ?? null;
}

/** Amounts of an account's entries of one asset up to a time (ignored ones too). */
export function entryAmounts(db: Db, accountId: string, assetId: string, until: string): string[] {
  const rows = db.prepare('SELECT amount FROM entry WHERE account_id = ? AND asset_id = ? AND time <= ?').all(accountId, assetId, until) as { amount: string }[];
  return rows.map((row) => row.amount);
}

/** Assets the entries of an account move. */
export function listAccountAssetIds(db: Db, accountId: string): string[] {
  const rows = db.prepare('SELECT DISTINCT asset_id AS id FROM entry WHERE account_id = ? ORDER BY asset_id').all(accountId) as { id: string }[];
  return rows.map((row) => row.id);
}

/** UTC day of the oldest entry per asset. Kept in memory until an entry changes: every start of the app asks for it. */
export const firstEntryDayByAsset = keepUntilChanged(['entry'], (db: Db): ReadonlyMap<string, string> => {
  const rows = db.prepare('SELECT asset_id AS id, MIN(substr(time, 1, 10)) AS day FROM entry GROUP BY asset_id').all() as { id: string; day: string }[];
  return new Map(rows.map((row) => [row.id, row.day]));
});

/** Kept like firstEntryDayByAsset: the Sources page asks every few seconds while a sync runs. */
export const countEntriesBySource = keepUntilChanged(['account', 'entry'], (db: Db): ReadonlyMap<string, number> => {
  const rows = db
    .prepare('SELECT account.source_id AS sourceId, COUNT(*) AS n FROM entry JOIN account ON account.id = entry.account_id GROUP BY account.source_id')
    .all() as { sourceId: string; n: number }[];
  return new Map(rows.map((row) => [row.sourceId, row.n]));
});

export function listOverrides(db: Db): EntryOverride[] {
  const rows = db
    .prepare('SELECT entry_id AS entryId, kind_override AS kindOverride, chf_value_override AS chfValueOverride, ignored FROM entry_override ORDER BY entry_id')
    .all() as (Omit<EntryOverride, 'ignored'> & { ignored: number })[];
  return rows.map((row) => ({ ...row, ignored: row.ignored === 1 }));
}

export function setOverride(db: Db, override: EntryOverride): void {
  db.prepare(`INSERT INTO entry_override (entry_id, kind_override, chf_value_override, ignored) VALUES (?, ?, ?, ?)
    ON CONFLICT (entry_id) DO UPDATE SET kind_override = excluded.kind_override, chf_value_override = excluded.chf_value_override,
      ignored = excluded.ignored`).run(override.entryId, override.kindOverride, override.chfValueOverride, override.ignored ? 1 : 0);
}

export function deleteOverride(db: Db, entryId: string): void {
  db.prepare('DELETE FROM entry_override WHERE entry_id = ?').run(entryId);
}

export function listTransferLinks(db: Db): TransferLink[] {
  return db
    .prepare('SELECT out_entry_id AS outEntryId, in_entry_id AS inEntryId, state FROM transfer_link ORDER BY out_entry_id, in_entry_id')
    .all() as TransferLink[];
}

export function setTransferLink(db: Db, link: TransferLink): void {
  db.prepare(`INSERT INTO transfer_link (out_entry_id, in_entry_id, state) VALUES (?, ?, ?)
    ON CONFLICT (out_entry_id, in_entry_id) DO UPDATE SET state = excluded.state`).run(link.outEntryId, link.inEntryId, link.state);
}

export function deleteTransferLink(db: Db, outEntryId: string, inEntryId: string): void {
  db.prepare('DELETE FROM transfer_link WHERE out_entry_id = ? AND in_entry_id = ?').run(outEntryId, inEntryId);
}
