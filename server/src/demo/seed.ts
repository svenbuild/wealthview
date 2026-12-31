// Builds the deterministic demo database (DESIGN.md 7.1) from the demo story, through the fake connectors.
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EntryPage, RawAccount, RawBalance, RawEntry, SyncContext } from '@wealthview/shared';
import { DEFAULT_CURRENCY, DISPLAY_CURRENCY_SETTING, rawToEntry } from '@wealthview/shared';
import { demoConnectors } from '../connectors/index';
import { assertDatabaseAllowed, DEMO_MARKER_KEY, fileIsDemoDatabase, openDatabase, runMigrations, type Db } from '../db/db';
import { lockDatabase } from '../db/lock';
import { setTransferLink } from '../db/repo/entries';
import { upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { setSetting } from '../db/repo/settings';
import { insertSnapshots } from '../db/repo/snapshots';
import { insertSource, saveSyncState } from '../db/repo/sources';
import type { MasterKey } from '../secrets/index';
import { saveKursliste } from '../tax/kursliste';
import { seedHousehold } from './full';
import {
  DEMO_END_TIME,
  DEMO_KINDS,
  demoAccountId,
  demoAssets,
  demoEntryId,
  demoKursliste,
  demoLatest,
  demoLinks,
  demoPrices,
  demoSources,
  demoSyncStates,
  type DemoKind,
} from './story';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

function demoContext(kind: DemoKind): SyncContext {
  return {
    config: demoSources[kind].config,
    deployment: { esploraUrl: null },
    secrets: {},
    http: {
      configure() {},
      request: () => Promise.reject(new Error('The demo makes no network calls')),
      json: () => Promise.reject(new Error('The demo makes no network calls')),
    },
    now: () => new Date(DEMO_END_TIME),
    log: silentLog,
    signal: new AbortController().signal,
    isKnown: () => false,
    knownIds: () => [],
    bookingsWith: () => [],
  };
}

interface SourceImport {
  kind: DemoKind;
  accounts: RawAccount[];
  balances: RawBalance[];
  entries: RawEntry[];
  checkpoint: unknown;
}

async function importSource(kind: DemoKind): Promise<SourceImport> {
  const connector = demoConnectors[kind];
  const ctx = demoContext(kind);
  const accounts = await connector.listAccounts(ctx);
  const balances = (await connector.fetchBalances?.(ctx)) ?? [];
  const entries: RawEntry[] = [];
  let lastPage: EntryPage | null = null;
  for await (const page of connector.fetchEntries!(ctx, { checkpoint: null, window: null, cursor: null })) {
    entries.push(...page.entries);
    lastPage = page;
  }
  return { kind, accounts, balances, entries, checkpoint: lastPage?.checkpoint ?? null };
}

/** Writes the whole demo story into a freshly migrated database. Deterministic: same input, same rows. */
export async function seedDemo(db: Db): Promise<void> {
  const imports = await Promise.all(DEMO_KINDS.map(importSource));
  const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));

  db.transaction(() => {
    setSetting(db, DEMO_MARKER_KEY, '1');
    setSetting(db, DISPLAY_CURRENCY_SETTING, DEFAULT_CURRENCY);

    const insertAsset = db.prepare(`INSERT INTO asset (id, symbol, name, kind, decimals, price_ref_json, auto_price_json, hidden)
      VALUES (@id, @symbol, @name, @kind, @decimals, @priceRef, @autoPrice, @hidden)
      ON CONFLICT (id) DO UPDATE SET symbol = excluded.symbol, name = excluded.name, kind = excluded.kind,
        decimals = excluded.decimals, price_ref_json = excluded.price_ref_json, auto_price_json = excluded.auto_price_json, hidden = excluded.hidden`);
    for (const asset of demoAssets) {
      insertAsset.run({ ...asset, priceRef: json(asset.priceRef), autoPrice: json(asset.autoPrice ?? null), hidden: asset.hidden ? 1 : 0 });
    }

    const insertAccount = db.prepare(`INSERT INTO account (id, source_id, external_id, name, type, chain, backfill_complete)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const insertEntry = db.prepare(`INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, tx_hash, quote_chf, note, raw_json)
      VALUES (@id, @accountId, @externalId, @time, @groupId, @kind, @assetId, @amount, @txHash, @quoteChf, @note, @rawJson)`);

    for (const item of imports) {
      const source = demoSources[item.kind];
      const { lastRunAt, lastOkAt, lastError } = demoSyncStates[item.kind];
      insertSource(db, { ...source, enabled: true, secretEnc: null });
      saveSyncState(db, source.id, { checkpoint: item.checkpoint, lastRunAt, lastOkAt, lastError });
      for (const raw of item.accounts) {
        insertAccount.run(demoAccountId(item.kind, raw.externalId), source.id, raw.externalId, raw.name, raw.type, raw.chain, raw.historyComplete ? 1 : 0);
      }
      for (const raw of item.entries) {
        const accountId = demoAccountId(item.kind, raw.accountExternalId);
        insertEntry.run({ ...rawToEntry(raw, accountId, demoEntryId(raw.accountExternalId, raw.externalId)), rawJson: JSON.stringify(raw.raw) });
      }
      insertSnapshots(
        db,
        item.balances.map(({ accountExternalId, asset, time, amount, aligned }) => ({ accountId: demoAccountId(item.kind, accountExternalId), assetId: asset, time, amount, aligned })),
      );
    }

    upsertDailyPrices(db, demoPrices);
    upsertLatestPrices(db, demoLatest);
    for (const link of demoLinks) setTransferLink(db, link);
    saveKursliste(db, demoKursliste);
  })();
}

/**
 * Deletes and rebuilds demo.db at `path`. Refuses any other file name, and refuses an existing demo.db that was not
 * built by the seed (e.g. a real database copied there), so demo mode can never touch real data. Holds a lock file
 * until the returned database is closed. With a master key it is the full demo (full.ts), without one the story of the tests.
 */
export async function prepareDemoDatabase(path: string, masterKey?: MasterKey): Promise<Db> {
  assertDatabaseAllowed(path, true);
  // A link (even a dangling one) could make SQLite open or create another file, e.g. the real database.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${path} is a link; demo mode refuses it`);
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true });
  const release = lockDatabase(path, `Another demo server uses ${path}`);
  try {
    const isDemo = fileIsDemoDatabase(path);
    if (isDemo === false) throw new Error(`${path} exists but is not a demo database; refusing to replace it`);

    // Build in a fresh folder of this run and swap in only when complete, so an interrupted start never leaves a
    // demo.db without marker and no existing file other than the demo database is ever removed.
    const buildDir = mkdtempSync(join(folder, '.demo-build-'));
    try {
      const building = join(buildDir, 'demo.db');
      const fresh = openDatabase(building);
      try {
        runMigrations(fresh);
        await seedDemo(fresh);
        if (masterKey) await seedHousehold(fresh, masterKey);
      } finally {
        fresh.close(); // checkpoints the WAL into the file; also releases the file if seeding failed
      }
      // Old journal files must not sit next to the new file (here demo.db is ours or absent, checked above).
      // The old demo.db itself is replaced by the rename, so it stays until the new one is in place.
      for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true });
      renameSync(building, path);
    } finally {
      rmSync(buildDir, { recursive: true, force: true });
    }
    const db = openDatabase(path);
    const close = db.close.bind(db);
    db.close = () => {
      close();
      release();
      return db;
    };
    return db;
  } catch (error) {
    release();
    throw error;
  }
}
