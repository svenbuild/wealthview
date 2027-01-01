// Engine wrapper (DESIGN.md 2.5, 2.6): builds the engine input from the database, runs the engine once per display
// currency and publishes both results in one transaction.
import Big from 'big.js';
import { isDeepStrictEqual } from 'node:util';
import { cashItem, DISPLAY_CURRENCIES, isBankAccount, viewGroupOf, VIEW_GROUPS, viewQuery, type DisplayCurrency, type Entry, type PriceLatest, type TransferLink, type ViewFilter, type ViewGroup } from '@wealthview/shared';
import type { Db } from '../db/db';
import { keepUntilChanged } from '../db/kept';
import { listAccounts } from '../db/repo/accounts';
import { listAssets } from '../db/repo/assets';
import { hiddenSourceIds, listSources } from '../db/repo/sources';
import { resultsOf, writeEngineResults, type StoredResults } from '../db/repo/derived';
import { allEntries, listOverrides, listTransferLinks } from '../db/repo/entries';
import { listLatestPrices, priceProviders } from '../db/repo/prices';
import { PRICE_SOURCE_NAMES } from '../prices/names';
import { transfersOf } from '../engine/replay';
import { recompute, type AccountPlaces, type EngineEntry, type EngineInput, type EngineResult } from '../engine/index';
import { feeOwners, type FeeOwners } from '../engine/feeOwners';
import { everyWithdrawalNeeded } from '../engine/transfers';
import { latestInCurrency, marketPrices, valuationPrices } from '../prices/index';
import { pushTo } from './maps';

/** The engine's entry of an entry without an override: the same object every time, so the engine reads its amount once. */
const plainEntries = new WeakMap<Entry, EngineEntry>();

/**
 * Entries with their user overrides applied; ignored entries are left out. Oldest first. Kept in memory until an entry
 * or an override changes, and shared: never change it.
 */
export const engineEntries = keepUntilChanged(['account', 'entry', 'entry_override'], (db: Db): EngineEntry[] => {
  const overrides = new Map(listOverrides(db).map((override) => [override.entryId, override]));
  return allEntries(db)
    .filter((entry) => !overrides.get(entry.id)?.ignored)
    .map((entry) => {
      const override = overrides.get(entry.id);
      if (override) return { ...entry, kind: override.kindOverride ?? entry.kind, chfValueOverride: override.chfValueOverride ?? null };
      let plain = plainEntries.get(entry);
      if (!plain) plainEntries.set(entry, (plain = { ...entry, chfValueOverride: null }));
      return plain;
    });
});

/**
 * Why two entries cannot be a confirmed transfer, or null when they can: both seen by the engine (not ignored), a
 * withdrawal and a deposit after overrides (the pairs the engine matches), the same asset, two accounts.
 */
export function transferProblem(out: EngineEntry | undefined, into: EngineEntry | undefined): string | null {
  if (!out || !into) return 'An ignored entry cannot be part of a transfer';
  if (out.kind !== 'withdrawal' || into.kind !== 'deposit' || !new Big(out.amount).lt(0) || !new Big(into.amount).gt(0)) {
    return 'A transfer pairs a withdrawal with a deposit';
  }
  if (out.assetId !== into.assetId) return 'Both entries must move the same asset';
  if (out.accountId === into.accountId) return 'A transfer moves between two different accounts';
  return null;
}

/**
 * User decisions the engine applies: links between entries it sees; confirmed ones only while still a valid pair and
 * in one of two shapes: one withdrawal with deposits that are in no other valid confirmed pair and, if there are
 * several, add up to at most its amount; or several withdrawals of one account with one deposit, none of them paired
 * with another deposit and every one of them needed (everyWithdrawalNeeded). A group counts only while all its pairs
 * are valid. A confirmed pair that breaks a rule later (override, corrected amount) waits for the user: it is passed
 * as rejected, so the matcher cannot pair it automatically meanwhile.
 */
export function activeLinks(db: Db, entries: EngineEntry[] = engineEntries(db)): TransferLink[] {
  const links = listTransferLinks(db);
  const linked = new Set(links.flatMap((link) => [link.outEntryId, link.inEntryId]));
  const byId = new Map(links.length === 0 ? [] : entries.filter((entry) => linked.has(entry.id)).map((entry) => [entry.id, entry]));
  const rejected = links.filter((link) => link.state === 'rejected' && byId.has(link.outEntryId) && byId.has(link.inEntryId));
  const isValid = (link: TransferLink) => transferProblem(byId.get(link.outEntryId), byId.get(link.inEntryId)) === null;
  const stored = links.filter((link) => link.state === 'confirmed');
  // One invalid pair of a deposit (e.g. one withdrawal of a group ignored) holds back all its pairs, so a group never
  // turns into a single pair by itself.
  const broken = new Set(stored.filter((link) => !isValid(link)).map((link) => link.inEntryId));
  const valid = stored.filter((link) => isValid(link) && !broken.has(link.inEntryId));
  const byDeposit = new Map<string, TransferLink[]>();
  const byWithdrawal = new Map<string, TransferLink[]>();
  for (const link of valid) {
    pushTo(byDeposit, link.inEntryId, link);
    pushTo(byWithdrawal, link.outEntryId, link);
  }
  const fits = (outId: string) => {
    const own = byWithdrawal.get(outId)!;
    return own.length === 1 || own.reduce((total, link) => total.plus(byId.get(link.inEntryId)!.amount), new Big(0)).lte(new Big(byId.get(outId)!.amount).abs());
  };
  const isGroup = (inId: string) => {
    const outs = byDeposit.get(inId)!.map((link) => byId.get(link.outEntryId)!);
    return everyWithdrawalNeeded(outs, byId.get(inId)!) && outs.every((out) => byWithdrawal.get(out.id)!.length === 1 && out.accountId === outs[0]!.accountId);
  };
  const confirmed = valid.filter((link) => (byDeposit.get(link.inEntryId)!.length === 1 || isGroup(link.inEntryId)) && fits(link.outEntryId));
  const suspended = links
    .filter((link) => link.state === 'confirmed' && !confirmed.includes(link) && byId.has(link.outEntryId) && byId.has(link.inEntryId))
    .map((link) => ({ ...link, state: 'rejected' as const }));
  return [...confirmed, ...rejected, ...suspended];
}

/** Whether the filter (hidden assets and hidden sources) leaves an entry out of the statistics. */
export function hiddenEntryCheck(db: Db): (entry: { accountId: string; assetId: string }) => boolean {
  const hiddenAssets = new Set(listAssets(db).filter((asset) => asset.hidden).map((asset) => asset.id));
  const hiddenSources = hiddenSourceIds(db);
  const hiddenAccounts = new Set(listAccounts(db).filter((account) => hiddenSources.has(account.sourceId)).map((account) => account.id));
  return (entry) => hiddenAssets.has(entry.assetId) || hiddenAccounts.has(entry.accountId);
}

/**
 * engineEntries without bank accounts and what they hold: the tax report is about coins, and the bank issues its own.
 * Kept in memory and shared like those.
 */
export const taxEntries = keepUntilChanged(['account', 'entry', 'entry_override'], (db: Db): EngineEntry[] => {
  const banks = new Set(listAccounts(db).filter(isBankAccount).map((account) => account.id));
  return banks.size === 0 ? engineEntries(db) : engineEntries(db).filter((entry) => !banks.has(entry.accountId));
});

type EntryCheck = (entry: { accountId: string; assetId: string }) => boolean;

/**
 * Whether `check` leaves an entry out. A dividend stands on two sides, where it was paid and at its fund: it is there as
 * long as one of them is.
 */
export const leavesOutEntry = (check: EntryCheck, entry: { accountId: string; assetId: string; ofAsset?: string | null }) =>
  check(entry) && !(entry.ofAsset && !check({ accountId: entry.accountId, assetId: entry.ofAsset }));

/** Whether a view leaves an entry out (what the filter in Settings hides is no matter of the view). */
export function viewCheck(db: Db, view: ViewFilter): EntryCheck {
  const without = new Set<string>(view.without);
  const accounts = new Map(listAccounts(db).map((account) => [account.id, account]));
  const assets = new Map(listAssets(db).map((asset) => [asset.id, asset]));
  return ({ accountId, assetId }) => {
    const account = accounts.get(accountId);
    if (without.has(`asset:${assetId}`) || without.has(`source:${account?.sourceId}`) || without.has(`account:${accountId}`) || without.has(cashItem({ accountId, assetId }))) return true;
    const group = viewGroupOf(assets.get(assetId), account);
    return without.has(`group:${group}`) || (view.group !== null && group !== view.group);
  };
}

/** The fixed views that have something in them. */
export const usedViewGroups = keepUntilChanged(['account', 'asset', 'entry', 'entry_override', 'source', 'transfer_link'], (db: Db): ViewGroup[] => {
  const accounts = new Map(listAccounts(db).map((account) => [account.id, account]));
  const assets = new Map(listAssets(db).map((asset) => [asset.id, asset]));
  const used = new Set(visibleEntries(db).map((entry) => viewGroupOf(assets.get(entry.assetId), accounts.get(entry.accountId))));
  return VIEW_GROUPS.filter((group) => used.has(group));
});

/** Names of the price sources each fixed view uses, in the order of their names. */
export const viewPriceSources = keepUntilChanged(['account', 'asset', 'entry', 'entry_override', 'price_daily', 'source', 'transfer_link'], (db: Db): Partial<Record<ViewGroup, string[]>> => {
  const accounts = new Map(listAccounts(db).map((account) => [account.id, account]));
  const assets = new Map(listAssets(db).map((asset) => [asset.id, asset]));
  const names = new Map<string, Set<string>>();
  for (const { assetId, provider } of priceProviders(db)) {
    const name = PRICE_SOURCE_NAMES[provider];
    if (name) names.set(assetId, (names.get(assetId) ?? new Set()).add(name));
  }
  const used = new Map<ViewGroup, Set<string>>();
  for (const { accountId, assetId } of visibleEntries(db)) {
    const group = viewGroupOf(assets.get(assetId), accounts.get(accountId));
    const found = used.get(group) ?? new Set<string>();
    used.set(group, found);
    names.get(assetId)?.forEach((name) => found.add(name));
  }
  return Object.fromEntries([...used].map(([group, found]) => [group, [...found].sort()]));
});

/** Whether trade legs (kinds after overrides) still have a given and a received side. */
export function twoSided(legs: { kind: string; amount: string }[]): boolean {
  const trades = legs.filter((leg) => leg.kind === 'trade');
  return trades.some((leg) => leg.amount.startsWith('-')) && trades.some((leg) => !leg.amount.startsWith('-'));
}

/**
 * A dividend of a fund whose fund or whose account is hidden. Only the account is seen: money that came in. Only the fund
 * is seen: its income, taken out at once.
 */
function dividendWithout(entry: EngineEntry, hidden: EntryCheck): EngineEntry[] {
  if (!entry.ofAsset || entry.kind !== 'income') return [entry];
  const { accountId, ofAsset, amount } = entry;
  const fundHidden = hidden({ accountId, assetId: ofAsset });
  if (fundHidden === hidden(entry)) return [entry];
  if (fundHidden) return [{ ...entry, kind: 'adjustment' }];
  // Its own group, but the same id: what it does is stored with the entry.
  return [entry, { ...entry, groupId: `${entry.groupId}:out`, kind: 'adjustment', amount: new Big(amount).neg().toFixed() }];
}

interface FeeFacts {
  owners: Map<string, FeeOwners>;
  /** By withdrawal: what was lost on the way to another own account, and where that is. */
  lost: Map<string, { quantity: string; into: EngineEntry }>;
}

/** What every fee was paid for, over all entries, whatever is hidden. */
export const feeFacts = keepUntilChanged(['account', 'asset', 'entry', 'entry_override', 'source', 'transfer_link'], (db: Db): FeeFacts => {
  const entries = engineEntries(db);
  // Whatever the day is: it stays right past midnight.
  const transfers = transfersOf({ entries, today: '9999-12-31', userLinks: activeLinks(db, entries), places: placesOf(db) });
  const lost = new Map(transfers.filter((transfer) => transfer.leftoverAs === 'fee').map((transfer) => [transfer.out.id, { quantity: transfer.leftover.toFixed(), into: transfer.ins[0]! }]));
  const links = transfers.map(({ out, ins, leftoverAs }) => ({ outEntryId: out.id, inEntryIds: ins.map((entry) => entry.id), leftoverAs }));
  const kinds = new Map(listAssets(db).map((asset) => [asset.id, asset.kind]));
  const banks = new Set(listAccounts(db).filter((account) => account.type === 'bank').map((account) => account.id));
  return { owners: feeOwners(entries, links, { isMoney: (assetId) => kinds.get(assetId) === 'fiat', isBank: (accountId) => banks.has(accountId), isKnown: (assetId) => kinds.has(assetId) }), lost };
});

/**
 * A fee paid where the view does not look, for something in it (the bank's fee for a purchase at the broker): the view
 * has the fee, and the money for it came in. The other way round the fee is money that went out.
 */
function feesWithout(entries: EngineEntry[], hidden: EntryCheck, { owners, lost }: FeeFacts): { entries: EngineEntry[]; visible: EngineEntry[] } {
  const visible: EngineEntry[] = [];
  const rest = entries.flatMap((entry) => {
    const isFee = entry.kind === 'fee';
    const onTheWay = isFee ? undefined : lost.get(entry.id);
    const size = isFee ? entry.amount : onTheWay?.quantity;
    const facts = owners.get(entry.id);
    if (!facts || size === undefined) return [entry];
    const home = hidden(entry);
    // A withdrawal to an account that is not seen leaves whole; what it lost on its way comes back for what is seen.
    const leaves = home || (onTheWay !== undefined && hidden(onTheWay.into));
    const across = facts.owners.filter((owner) => hidden(owner) !== leaves).reduce((sum, owner) => sum + owner.part, 0);
    const moved = new Big(size).abs().times(Math.min(1, across)).round(8);
    if (moved.eq(0)) return [entry];
    const forIt = { ...entry, groupId: `${entry.groupId}:for` };
    if (leaves) {
      visible.push({ ...forIt, kind: 'fee', amount: moved.neg().toFixed() }, { ...forIt, groupId: `${entry.groupId}:in`, kind: 'adjustment', amount: moved.toFixed() });
      return [entry];
    }
    const kept = new Big(entry.amount).plus(moved);
    return [...(kept.eq(0) ? [] : [{ ...entry, amount: kept.toFixed() }]), { ...forIt, kind: 'adjustment' as const, amount: moved.neg().toFixed() }];
  });
  return { entries: rest, visible };
}

/**
 * Entries without the hidden ones, as if those did not exist: a transfer from a hidden source arrives as a deposit.
 * A trade that lost one side (a coin bought with a hidden one) keeps its visible legs as adjustments: money in or
 * out at market value, never matched as a transfer. A trade that lost only a fee leg stays a trade.
 */
function entriesWithout(all: EngineEntry[], hidden: EntryCheck, paidFor?: FeeFacts): EngineEntry[] {
  if (paidFor) {
    const fees = feesWithout(all, hidden, paidFor);
    const rest = entriesWithout(fees.entries, hidden);
    return fees.visible.length > 0 ? [...rest, ...fees.visible] : rest;
  }
  const entries = all.some((entry) => entry.ofAsset) ? all.flatMap((entry) => dividendWithout(entry, hidden)) : all;
  // The fee of a fund is in the view already (feesWithout).
  const isHidden = (entry: EngineEntry) => (entry.kind === 'fee' ? hidden(entry) : leavesOutEntry(hidden, entry));
  const cut = new Set(entries.filter(isHidden).map((entry) => entry.groupId));
  if (cut.size === 0) return entries;
  const visible = entries.filter((entry) => !isHidden(entry));
  const groups = new Map<string, EngineEntry[]>();
  for (const entry of visible) if (cut.has(entry.groupId)) pushTo(groups, entry.groupId, entry);
  const broken = new Set([...groups].filter(([, legs]) => !twoSided(legs)).map(([groupId]) => groupId));
  // A fund paid from a bank account outside of the view cost what left there. Any other trade's price (quote, manual
  // value) belonged to the whole trade: the leg left alone goes at market value.
  const paid = new Map(entries.filter((entry) => broken.has(entry.groupId) && entry.kind === 'trade' && entry.assetId === 'CHF' && hidden(entry)).map((entry) => [entry.groupId, Math.abs(Number(entry.amount))]));
  return visible.map((entry) =>
    entry.kind === 'trade' && broken.has(entry.groupId)
      ? { ...entry, kind: 'adjustment', quoteChf: groups.get(entry.groupId)!.length === 1 ? (paid.get(entry.groupId) ?? null) : null, chfValueOverride: null }
      : entry,
  );
}

/** The entries of the statistics: all without what the filter in Settings hides. */
const visibleEntries = keepUntilChanged(['account', 'asset', 'entry', 'entry_override', 'source', 'transfer_link'], (db: Db): EngineEntry[] => entriesWithout(engineEntries(db), hiddenEntryCheck(db), feeFacts(db)));

/** The kind of source of each account, and its id there. */
function placesOf(db: Db): AccountPlaces {
  const kindOf = new Map(listSources(db).map((source) => [source.id, source.kind]));
  return new Map(listAccounts(db).flatMap(({ id, sourceId, externalId }) => {
    const kind = kindOf.get(sourceId);
    return kind ? [[id, { kind, externalId }] as const] : [];
  }));
}

/** Engine input per display currency. The statistics leave out the hidden entries; the tax report counts them (`taxEntries`). */
export function engineInputs(db: Db, today: string, entries = visibleEntries(db), latest = listLatestPrices(db)): EngineInput[] {
  const accounts = listAccounts(db);
  const base = { today, assets: listAssets(db), accounts, places: placesOf(db), entries, userLinks: activeLinks(db, entries) };
  const { prices, closes } = valuationPrices(db, today);
  return DISPLAY_CURRENCIES.map((currency: DisplayCurrency) => ({
    ...base,
    currency,
    prices: prices[currency],
    latest: latestInCurrency(latest, closes, currency),
  }));
}

interface Run {
  /** Goes up when a run found other facts than the one before. */
  number: number;
  today: string;
  latest: PriceLatest[];
  entries: EngineEntry[];
  /** Goes up when `entries` is another list. */
  list: number;
  results: EngineResult[];
}
/**
 * The last run per database: the next one starts at the first day that changed, and the views count with its day, its
 * latest prices and its entries. New prices alone start no run, and a sync stores entries before its run: a view would
 * be ahead of "All" otherwise.
 */
const lastRun = new WeakMap<Db, Run>();

/** Names the last run, for what is kept and reads a view: it is another one when the run found other facts. */
export const runOf = (db: Db): string => String(lastRun.get(db)?.number ?? 0);

/** Runs the engine for CHF and USD; nothing is written unless both runs succeed. */
export function recomputeAll(db: Db, today: string): void {
  const previous = lastRun.get(db);
  const latest = listLatestPrices(db);
  const entries = engineEntries(db);
  const results = engineInputs(db, today, undefined, latest).map((input) => recompute(input, previous?.results.find((result) => result.currency === input.currency)));
  writeEngineResults(db, results, today);
  // Most syncs find nothing new: then the views stay as they are. What else they read has its own count (keptViewResults).
  const sameList = previous?.entries === entries;
  const isSame = sameList && previous.today === today && isDeepStrictEqual(previous.latest, latest);
  lastRun.set(db, { number: (previous?.number ?? 0) + (isSame ? 0 : 1), today, latest, entries, list: (previous?.list ?? 0) + (sameList ? 0 : 1), results });
  try {
    // Read now, so the first page after new daily prices does not wait for them.
    marketPrices(db, today);
  } catch {
    // The results are published already, so this is no failed recompute: the page reads the prices itself then.
  }
}

/** The views used last stay in memory, each in both currencies. */
const KEPT_VIEWS = 16;

/** The entries of a view, the same list as long as nothing in it can have changed: the engine then goes on from its last run. */
const viewEntries = keepUntilChanged(['account', 'asset', 'entry', 'entry_override', 'source', 'transfer_link'], (db: Db, view: string, _list: string): EngineEntry[] => {
  const hidden = hiddenEntryCheck(db);
  const leftOut = viewCheck(db, JSON.parse(view) as ViewFilter);
  return entriesWithout(lastRun.get(db)?.entries ?? engineEntries(db), (entry) => hidden(entry) || leftOut(entry), feeFacts(db));
}, KEPT_VIEWS);

/** The last run of each view and currency, for the next one to go on from; the one unused for longest goes first. */
const viewRuns = new WeakMap<Db, Map<string, EngineResult>>();

const keptViewResults = keepUntilChanged(
  ['engine tables', 'account', 'asset', 'entry', 'entry_override', 'price_daily', 'source', 'transfer_link'],
  (db: Db, currency: DisplayCurrency, today: string, view: string, _run: string): StoredResults => {
    const run = lastRun.get(db);
    const input = engineInputs(db, today, viewEntries(db, view, String(run?.list ?? 0)), run?.latest).find((item) => item.currency === currency)!;
    const runs = viewRuns.get(db) ?? new Map<string, EngineResult>();
    viewRuns.set(db, runs);
    const key = `${currency}|${view}`;
    const result = recompute(input, runs.get(key));
    runs.delete(key);
    runs.set(key, result);
    if (runs.size > KEPT_VIEWS) runs.delete(runs.keys().next().value!);
    return resultsOf(result, today);
  },
  KEPT_VIEWS,
);

/**
 * What the engine finds for a view, as if nothing else existed: money that comes from a source outside of it is a
 * deposit. Nothing is stored, so "All", the widget and the other devices never notice.
 */
export function viewResults(db: Db, currency: DisplayCurrency, today: string, view: ViewFilter): StoredResults {
  const { group = null, without = '[]' } = viewQuery(view);
  const run = lastRun.get(db);
  return keptViewResults(db, currency, run?.today ?? today, JSON.stringify({ group, without: JSON.parse(without) as string[] }), runOf(db));
}
