// Reconciliation (DESIGN.md 2.6): the balance computed from the stored entries at the time of the newest snapshot of
// an account, compared with the balance the source reported then. Computed on request, so it always matches the data.
import Big from 'big.js';
import { accountName, MANUAL_SOURCE_ID, TRANSIT_ACCOUNT_ID, type AssetKind, type ReconciliationRow, type SourceKind } from '@wealthview/shared';
import { FUTURES_ACCOUNT } from '../connectors/kraken/ledger';
import type { Db } from '../db/db';
import { keepUntilChanged } from '../db/kept';
import { listAccounts, listDuplicates } from '../db/repo/accounts';
import { listAssets } from '../db/repo/assets';
import { latestSnapshots } from '../db/repo/snapshots';
import { listSources } from '../db/repo/sources';
import { amountOf } from '../engine/parsed';
import { engineEntries } from './recompute';
import type { EngineEntry } from '../engine/index';

/** Relative tolerance: 0.1 % of the position. */
const DRIFT_SHARE = 0.001;

/** Why a source names no balance; null: nothing special to say. */
function missingBalance(source: SourceKind | undefined, account: string, asset: AssetKind | undefined): string | null {
  if (source === 'kraken' && account === FUTURES_ACCOUNT) return 'Kraken only reports this with a Futures key (Sources, Kraken). Until you add one, gains and losses of open positions are not included';
  if (asset !== 'fund' && asset !== 'stock') return null;
  return source === 'finanzeninvest'
    ? 'The broker only lists the units in its positions file (Sources, Add files). Until the next file, they are calculated from your purchases.'
    : 'The bank doesn\'t report the number of units. This number is your starting amount plus every purchase found in the account\'s transactions. Compare it with your bank statement.';
}

interface Booked {
  entries: EngineEntry[];
  /** Of all of them. */
  sum: Big;
  lastTime: string;
}
/** The entries by account and asset with their sum: most balances are newer than all of them. */
const bookedByKey = keepUntilChanged(['account', 'entry', 'entry_override'], (db: Db): ReadonlyMap<string, Booked> => {
  const booked = new Map<string, Booked>();
  for (const entry of engineEntries(db)) {
    const key = `${entry.accountId}|${entry.assetId}`;
    const known = booked.get(key);
    if (!known) booked.set(key, { entries: [entry], sum: new Big(0).plus(amountOf(entry)), lastTime: entry.time });
    else {
      known.entries.push(entry);
      known.sum = known.sum.plus(amountOf(entry));
      if (entry.time > known.lastTime) known.lastTime = entry.time;
    }
  }
  return booked;
});

/** Kept in memory until something it compares changes, and shared: never change it. */
export const reconcile = keepUntilChanged(['account', 'asset', 'balance_snapshot', 'entry', 'entry_override', 'source'], (db: Db): ReconciliationRow[] => {
  const accounts = new Map(listAccounts(db).map((account) => [account.id, account]));
  const sources = new Map(listSources(db).map((source) => [source.id, source]));
  const assets = new Map(listAssets(db).map((asset) => [asset.id, asset]));
  // Accounts another (older) source reads too are left out, like their entries.
  const duplicates = listDuplicates(db);

  // The runner stores every asset an account knows in each report (0 when left out), so the newest snapshot of an
  // account and asset is its newest reported balance, compared with the entries up to its own time.
  const snapshots = new Map(latestSnapshots(db).map((snapshot) => [`${snapshot.accountId}|${snapshot.assetId}`, snapshot]));
  const booked = bookedByKey(db);
  const keys = new Set([...snapshots.keys(), ...booked.keys()]);

  const rows: ReconciliationRow[] = [];
  for (const key of keys) {
    const [accountId, assetId] = key.split('|') as [string, string];
    const account = accounts.get(accountId);
    // Hidden assets (spam tokens, or hidden in Settings) are not compared: a scam token's Transfer events are often fake.
    // Manual accounts have no balance to compare with.
    if (!account || accountId === TRANSIT_ACCOUNT_ID || account.sourceId === MANUAL_SOURCE_ID || duplicates.has(accountId) || assets.get(assetId)?.hidden) continue;
    const asset = assets.get(assetId);
    const source = sources.get(account.sourceId);
    const snapshot = snapshots.get(key);
    const time = snapshot?.time ?? null;
    const own = booked.get(key);
    const computed = !own
      ? new Big(0)
      : time === null || own.lastTime <= time
        ? own.sum
        : own.entries.filter((entry) => entry.time <= time).reduce((sum, entry) => sum.plus(amountOf(entry)), new Big(0));
    const reported = snapshot ? new Big(snapshot.amount) : null;
    if (computed.eq(0) && (reported === null || reported.eq(0))) continue;

    const difference = reported === null ? null : reported.minus(computed);
    // A bank names every cent: a missing booking is small next to the balance.
    const unit = 10 ** -(asset?.decimals ?? 8);
    const tolerance = account.type === 'bank' ? unit / 2 : Math.max(Math.abs(computed.toNumber()) * DRIFT_SHARE, unit);
    const comparable = snapshot !== undefined && snapshot.aligned && account.backfillComplete;
    rows.push({
      accountId,
      accountName: accountName(account),
      sourceName: source?.name ?? account.sourceId,
      sourceKind: source?.kind ?? null,
      assetId,
      symbol: asset?.symbol ?? assetId,
      computed: computed.toFixed(),
      reported: reported?.toFixed() ?? null,
      difference: comparable ? difference!.toFixed() : null,
      status: !comparable ? 'unavailable' : Math.abs(difference!.toNumber()) > tolerance ? 'drift' : 'ok',
      snapshotTime: time,
      note: snapshot ? null : missingBalance(source?.kind, account.externalId, asset?.kind),
    });
  }
  return rows.sort(
    (a, b) => a.sourceName.localeCompare(b.sourceName) || a.accountName.localeCompare(b.accountName) || a.symbol.localeCompare(b.symbol),
  );
});
