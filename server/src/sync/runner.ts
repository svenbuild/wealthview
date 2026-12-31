// Sync runner (DESIGN.md 2.6): one sync of one source. Accounts, then entry pages (each page with its window, cursor
// or checkpoint in one transaction, so a crash resumes at the last stored page), then balance snapshots.
import { FIAT_CURRENCIES, RetryLaterError, type BalanceSnapshot, type Connector, type EntryPage, type ImportResult, type RateLimitedHttp, type RawAsset, type RawBalance, type SourceKind, type SyncContext } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { listAccounts, setBackfillComplete, upsertAccount } from '../db/repo/accounts';
import { getAsset, insertMissingAssets } from '../db/repo/assets';
import { allEntries, deleteEntries, deleteEntriesNotIn, isKnownEntry, knownEntryIds, listAccountAssetIds, upsertEntries } from '../db/repo/entries';
import { lastDailyPrices, listLatestPrices, upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { deleteSnapshots, insertSnapshots, latestSnapshots } from '../db/repo/snapshots';
import { getSyncState, listSources, saveSyncState, updateSource, type SourceRow } from '../db/repo/sources';
import { KNOWN_COINS } from '../prices/assets';
import { assetName } from '../prices/names';
import { openSecrets, redact, type MasterKey } from '../secrets/index';
import { sourceError } from '../connectors/errors';
import { duplicateAccount } from './duplicates';
import { pushTo } from './maps';
import { createConsoleLogger } from '../server';
import { errorMessage } from '../errorMessage';

export interface RunnerDeps {
  db: Db;
  config: Config;
  connectors: Record<SourceKind, Connector>;
  http: RateLimitedHttp;
  /** Null when WV_MASTER_KEY_FILE is not set (sources with secrets cannot sync then). */
  masterKey: MasterKey | null;
}

export type Progress = NonNullable<EntryPage['progress']>;

/** Decrypts the stored secrets of a source (in memory only). */
export function sourceSecrets(source: SourceRow, masterKey: MasterKey | null): Record<string, string> {
  if (!source.secretEnc) return {};
  if (!masterKey) throw new Error('WV_MASTER_KEY_FILE is not set: the API keys of this source cannot be read');
  return openSecrets(masterKey, source.id, source.secretEnc);
}

const logWithout = (secrets: Record<string, string>) => createConsoleLogger(() => Object.values(secrets));

/** The context a connector call gets. `isKnown` answers from the entry table through `accountIds` (external id to id). */
export function sourceContext(
  deps: RunnerDeps,
  source: Pick<SourceRow, 'config'>,
  secrets: Record<string, string>,
  signal: AbortSignal,
  accountIds: Map<string, string> = new Map(),
): SyncContext {
  return {
    config: source.config,
    deployment: { esploraUrl: deps.config.esploraUrl, bankMailDir: deps.config.bankMailDir, allowPrivateServers: deps.config.allowPrivateServers, mailTest: deps.config.mailTest },
    secrets,
    http: deps.http,
    now: () => deps.config.now(),
    log: logWithout(secrets),
    signal,
    isKnown(accountExternalId, externalId) {
      const accountId = accountIds.get(accountExternalId);
      return accountId !== undefined && isKnownEntry(deps.db, accountId, externalId);
    },
    knownIds(accountExternalId, prefix) {
      const accountId = accountIds.get(accountExternalId);
      return accountId === undefined ? [] : knownEntryIds(deps.db, accountId, prefix);
    },
    bookingsWith(kind) {
      const accounts = new Map(listAccounts(deps.db).map((account) => [account.id, account]));
      const kinds = new Map(listSources(deps.db).map((item) => [item.id, item.kind]));
      return allEntries(deps.db).flatMap(({ externalId, accountId, time, assetId, amount, note, pair }) => {
        const account = accounts.get(accountId);
        const from = account && kinds.get(account.sourceId);
        return from && pair?.startsWith(`${kind}:`) ? [{ externalId, account: account.externalId, kind: from, time, asset: assetId, amount, text: note ?? '' }] : [];
      });
    },
  };
}

/**
 * Assets an entry or balance refers to that are neither stored nor described by the connector get a row: name and
 * decimals from the price registry for known coins, else a minimal one.
 */
function ensureAssets(db: Db, described: RawAsset[], ids: string[]): void {
  insertMissingAssets(db, described);
  const missing = [...new Set(ids)].filter((id) => !getAsset(db, id));
  insertMissingAssets(
    db,
    missing.map((id) => {
      // ISO codes are stored as fiat when a connector sends no metadata for them; everything else unknown as crypto.
      const fiat = FIAT_CURRENCIES.has(id);
      return { id, symbol: id, name: assetName(id, fiat), kind: fiat ? 'fiat' : 'crypto', decimals: KNOWN_COINS[id]?.decimals ?? (fiat ? 2 : 8) };
    }),
  );
}

/** Times are stored in one ISO form, so text comparison and sorting are correct. */
function isoTime(time: string): string {
  const parsed = Date.parse(time);
  if (Number.isNaN(parsed)) throw new Error(`Connector sent an invalid time "${time}"`);
  return new Date(parsed).toISOString();
}

/** Every number is worked out of all amounts: one that is no number, or too large for one, would stop them all for good. */
function plainAmount(amount: string): string {
  if (!/^-?\d{1,100}(\.\d{1,300})?$/.test(amount)) throw new Error(`Connector sent an unreadable amount "${String(amount).slice(0, 40)}"`);
  return amount;
}

function accountIdOf(accountIds: Map<string, string>, externalId: string): string {
  const id = accountIds.get(externalId);
  if (!id) throw new Error(`Connector sent data for unknown account "${externalId}"`);
  return id;
}

/** Stores entries, their assets and the balances named with them; returns the number of new entries. */
function storeEntries(db: Db, accountIds: Map<string, string>, { entries, assets = [], balances = [], prices = [], replacesAll, removes }: Pick<EntryPage, 'entries' | 'assets' | 'balances' | 'prices' | 'replacesAll' | 'removes'>): number {
  ensureAssets(db, assets, [...entries, ...balances].map((item) => item.asset));
  const byAccount = new Map<string, EntryPage['entries']>();
  for (const entry of entries) pushTo(byAccount, accountIdOf(accountIds, entry.accountExternalId), { ...entry, amount: plainAmount(entry.amount), time: isoTime(entry.time) });
  if (replacesAll) for (const accountId of accountIds.values()) deleteEntriesNotIn(db, accountId, (byAccount.get(accountId) ?? []).map((entry) => entry.externalId));
  if (removes) deleteEntries(db, accountIdOf(accountIds, removes.accountExternalId), removes.externalIds);
  let added = 0;
  for (const [accountId, own] of byAccount) added += upsertEntries(db, accountId, own);
  insertSnapshots(
    db,
    balances.map(({ accountExternalId, asset, amount, time, aligned }) => ({ accountId: accountIdOf(accountIds, accountExternalId), assetId: asset, time: isoTime(time), amount: plainAmount(amount), aligned })),
  );
  // In francs like every price, at the rate of now.
  const rate = listLatestPrices(db).find((price) => price.assetId === 'USD')?.chf ?? lastDailyPrices(db, ['USD'], '9999-12-31')[0]?.chf;
  const known = rate === undefined ? [] : prices.map(({ asset, usd, time }) => ({ assetId: asset, chf: usd * rate, time: isoTime(time), provider: 'kraken-futures' }));
  upsertLatestPrices(db, known);
  upsertDailyPrices(db, known.map(({ time, ...price }) => ({ ...price, day: time.slice(0, 10) })));
  return added;
}

/** Stores what a file held: its accounts too, since a file can come before the first sync. */
export function storeImport(db: Db, sourceId: string, result: ImportResult): number {
  return db.transaction(() => {
    const accountIds = new Map(result.accounts.map((raw) => [raw.externalId, upsertAccount(db, sourceId, raw).id]));
    if (result.config) updateSource(db, sourceId, { config: result.config });
    for (const raw of result.accounts) setBackfillComplete(db, accountIds.get(raw.externalId)!, raw.historyComplete);
    return storeEntries(db, accountIds, result);
  })();
}

/** Stores one page with its window and cursor (or, at the end of a window, its checkpoint) in one transaction. */
function storePage(db: Db, sourceId: string, accountIds: Map<string, string>, page: EntryPage): number {
  if (page.windowDone && page.checkpoint === undefined) throw new Error('Connector ended a window without a checkpoint');
  return db.transaction(() => {
    const added = storeEntries(db, accountIds, page);
    if (page.config) updateSource(db, sourceId, { config: page.config });
    saveSyncState(
      db,
      sourceId,
      page.windowDone ? { checkpoint: page.checkpoint, window: null, cursor: null } : { window: page.window, cursor: page.cursor },
    );
    return added;
  })();
}

/**
 * Stores one balance report as snapshots. Each balance keeps its own time (the cutoff of its comparison). Every asset
 * the account knows (earlier snapshots, ledger) but the report leaves out is stored as 0 at the report's time, so the
 * newest snapshot of an asset always describes the newest report, also an empty one. A connector that cannot read a
 * balance must report it with aligned: false (or fail the sync) instead of leaving it out.
 */
function storeReport(db: Db, accountIds: Map<string, string>, balances: RawBalance[], runTime: string): void {
  ensureAssets(
    db,
    balances.flatMap((balance) => (balance.assetInfo ? [balance.assetInfo] : [])),
    balances.map((balance) => balance.asset),
  );
  const reports = new Map<string, RawBalance[]>([...new Set(accountIds.values())].map((accountId) => [accountId, []]));
  for (const balance of balances) reports.get(accountIdOf(accountIds, balance.accountExternalId))!.push(balance);
  const previous = latestSnapshots(db);
  const snapshots: BalanceSnapshot[] = [];
  for (const [accountId, reported] of reports) {
    // A balance observed before the newest stored row of its asset (e.g. a zero of an earlier empty report stamped
    // with that run's time) is stored at that row's time, so the newest report always wins.
    const newest = (assetId: string) => previous.find((old) => old.accountId === accountId && old.assetId === assetId)?.time ?? '';
    const rows = reported.map((balance) => {
      const time = [isoTime(balance.time), newest(balance.asset)].sort().pop()!;
      return { accountId, assetId: balance.asset, time, amount: plainAmount(balance.amount), aligned: balance.aligned };
    });
    const reportTime = rows.map((row) => row.time).sort().pop() ?? runTime;
    const aligned = rows.every((row) => row.aligned);
    const listed = new Set(rows.map((row) => row.assetId));
    const known = [...previous.filter((old) => old.accountId === accountId).map((old) => old.assetId), ...listAccountAssetIds(db, accountId)];
    for (const assetId of new Set(known)) {
      if (!listed.has(assetId)) rows.push({ accountId, assetId, time: reportTime, amount: '0', aligned });
    }
    snapshots.push(...rows);
  }
  insertSnapshots(db, snapshots);
}

interface SyncOutcome {
  /** True when the run was stopped by its signal (no error stored). */
  aborted: boolean;
  added: number;
  /** Pages stored (new or updated entries may need a recompute even when the run was stopped). */
  pages: number;
  error: string | null;
}

/** Some errors repeat what a provider said. */
const MAX_ERROR = 1000;

/** One sync of one source. Never throws: errors are stored in sync_state.last_error (secrets redacted). */
export async function runSourceSync(
  deps: RunnerDeps,
  source: SourceRow,
  signal: AbortSignal,
  onProgress: (progress: Progress | null) => void = () => {},
): Promise<SyncOutcome> {
  const { db } = deps;
  const connector = deps.connectors[source.kind];
  saveSyncState(db, source.id, { lastRunAt: deps.config.now().toISOString() });
  let secrets: Record<string, string> = {};
  let added = 0;
  let pages = 0;
  try {
    secrets = sourceSecrets(source, deps.masterKey);
    const accountIds = new Map<string, string>();
    const ctx = sourceContext(deps, source, secrets, signal, accountIds);
    const rawAccounts = await connector.listAccounts(ctx);
    const state = getSyncState(db, source.id);
    // Safety net behind the checks when a source is saved, before any account row is written: two sources stored
    // before either synced.
    const refusal = duplicateAccount(db, deps.connectors, source, rawAccounts);
    if (refusal) throw new Error(refusal);
    db.transaction(() => {
      for (const raw of rawAccounts) accountIds.set(raw.externalId, upsertAccount(db, source.id, raw).id);
    })();

    // Balances first: reconciliation compares only entries up to each balance's time, so entries fetched afterwards
    // can never be missing from it (a transaction that settles in between would otherwise look like a drift).
    // A failed balance read must not cost the history: the entries are still fetched, then the run fails with it.
    // Both calls start from the same stored state (a connector may share one scan between them).
    const start = { checkpoint: state?.checkpoint ?? null, window: state?.window ?? null, cursor: state?.cursor ?? null };
    let balances: RawBalance[] | null = null;
    let balanceFailed = false;
    let balanceError: unknown;
    try {
      balances = connector.fetchBalances ? await connector.fetchBalances(ctx, start) : null;
    } catch (error) {
      balanceFailed = true;
      balanceError = error;
    }
    // The time of the report (for assets it leaves out): right after the read, before any entry is fetched.
    const reportTime = deps.config.now().toISOString();
    if (signal.aborted) return { aborted: true, added, pages, error: null };

    if (connector.fetchEntries) {
      for await (const page of connector.fetchEntries(ctx, start)) {
        added += storePage(db, source.id, accountIds, page);
        pages++;
        onProgress(page.progress ? { ...page.progress, label: redact(page.progress.label, Object.values(secrets)) } : null);
        // No pause here: pages a connector has at hand (the end of a Kraken import) are stored in one go, so a price
        // refresh at the same time never sees only some of the new coins.
        if (signal.aborted) break;
      }
    }
    if (signal.aborted) return { aborted: true, added, pages, error: null };
    if (balanceFailed) throw balanceError;
    db.transaction(() => {
      const reporting = new Map(rawAccounts.filter((raw) => !raw.balanceUnknown && !raw.fromFiles).map((raw) => [raw.externalId, accountIdOf(accountIds, raw.externalId)]));
      if (balances) storeReport(db, reporting, balances, reportTime);
      // What was reported before nobody can compare with any more.
      for (const raw of rawAccounts) if (raw.balanceUnknown) deleteSnapshots(db, accountIdOf(accountIds, raw.externalId));
      // The backfill is complete once a run finished every window, unless the source restricts history.
      for (const raw of rawAccounts) setBackfillComplete(db, accountIdOf(accountIds, raw.externalId), raw.historyComplete);
      saveSyncState(db, source.id, { lastOkAt: deps.config.now().toISOString(), lastError: null, retryAt: null });
    })();
    return { aborted: false, added, pages, error: null };
  } catch (thrown) {
    // A stopped run (shutdown, deleted source) is no failure of the source.
    if (signal.aborted) return { aborted: true, added, pages, error: null };
    const error = sourceError(thrown, connector.displayName, deps.config.now());
    // The words for the user leave out what only a developer needs.
    if (error !== thrown) logWithout(secrets).warn('Source stopped', { source: source.id, error: String(thrown) });
    const message = redact(errorMessage(error), Object.values(secrets)).slice(0, MAX_ERROR);
    // A provider that asks us to wait: the stored data stays valid, and the scheduler waits until retryAt.
    const retryAt = error instanceof RetryLaterError ? error.retryAt.toISOString() : null;
    saveSyncState(db, source.id, { lastError: message, retryAt });
    return { aborted: false, added, pages, error: message };
  } finally {
    onProgress(null);
  }
}
