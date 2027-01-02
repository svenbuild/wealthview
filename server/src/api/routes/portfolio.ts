// Read model of the API: the published engine tables of one display currency plus prices, loaded once per request.
// Values of past days come from the engine; today's value = today's quantities x the latest prices (DESIGN.md 2.1).
import Big from 'big.js';
import {
  accountName,
  addDays,
  cashItem,
  DAY_MS, dayBeforeRange,
  dayRange,
  isFuturesPosition,
  TRANSIT_ACCOUNT_ID,
  TRANSIT_SOURCE_ID,
  MANUAL_SOURCE_ID,
  entryOrigin,
  viewGroupOf,
  RANGE_KEYS,
  type Account,
  type Asset,
  type AssetRow,
  type BarRow,
  type DailyFlow,
  type DailyPosition,
  type DisplayCurrency,
  type Entry,
  type EntryKind,
  type EntryOverride,
  type FeeKind,
  type HoldingPlace,
  type HoldingRow,
  type SourceKind,
  type RangeInfo,
  type RangeQuery,
  type RealizedEvent,
  type ReconciliationRow,
  type TimeSeries,
  type TransactionRow,
  type ViewFilter,
  type Warning,
} from '@wealthview/shared';
import type { Db } from '../../db/db';
import { listAccounts } from '../../db/repo/accounts';
import { listAssets } from '../../db/repo/assets';
import { EMPTY_META, readResults } from '../../db/repo/derived';
import { FUTURES_ACCOUNT } from '../../connectors/kraken/ledger';
import { keepUntilChanged } from '../../db/kept';
import { allEntries, entriesById, listOverrides } from '../../db/repo/entries';
import { listDailyPrices, listLatestPrices } from '../../db/repo/prices';
import { getSyncState, listSources, type SourceRow } from '../../db/repo/sources';
import { dailyReturns, MATERIAL_VALUE, type DayReturn, type DayTotal, type EngineMeta, type EnginePrice } from '../../engine/index';
import type { FeeOwners } from '../../engine/feeOwners';
import { positionAt, rowsOfDay } from '../../engine/positions';
import { lastPrice, priceSeries } from '../../engine/prices';
import { isYahooOff, YAHOO_OFF } from '../../prices/yahoo';
import { mappingWithoutKeyNote, resolvePriceRef } from '../../prices/assets';
import { latestInCurrency, marketPrices, pricesInCurrency, staleAfterDays, valuationPrices } from '../../prices/index';
import { RequestError } from '../../sync/index';
import { addTo, pushTo } from '../../sync/maps';
import { partyOf } from '../../bank/party';
import { HALF_ID } from '../../connectors/revolut/convert';
import { useOf, type MoneyUse } from '../../bank/spending';
import { partyCategories } from '../../db/repo/categories';
import { listNotes } from '../../db/repo/notes';
import { dayOf } from '../../prices/util';
import { activeLinks, engineEntries, feeFacts, hiddenEntryCheck, leavesOutEntry, viewCheck, viewResults } from '../../sync/recompute';
import { reconcile } from '../../sync/reconcile';

const EXTERNAL_FLOWS = new Set(['deposit', 'withdrawal']);
const FEE_KINDS: Record<FeeKind, true> = { fee_trade: true, fee_deposit: true, fee_withdrawal: true, fee_network: true, fee_staking: true, fee_bank: true };

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Sum of decimal strings, as decimal string. */
export function sumQuantity(quantities: string[]): string {
  return quantities.reduce((total, quantity) => total.plus(quantity), new Big(0)).toFixed();
}

function sumByAsset<T extends { assetId: string }>(rows: T[], valueOf: (row: T) => number): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) addTo(totals, row.assetId, valueOf(row));
  return totals;
}

export interface Portfolio {
  /** What it is limited to; null: all. */
  view: ViewFilter | null;
  /** Whether an entry is not counted: hidden in Settings or not in the view. */
  leavesOut(entry: { accountId: string; assetId: string; ofAsset?: string | null }): boolean;
  currency: DisplayCurrency;
  /** Whether gains and returns are those before fees: as if every fee had been taken out for something else. */
  beforeFees: boolean;
  /** Prices from Yahoo Finance are switched off in Settings. */
  yahooOff: boolean;
  /** Request time (ISO). */
  now: string;
  today: string;
  asOf: string;
  /** First day with positions or flows, else today. */
  firstDay: string;
  /** firstDay .. today. */
  days: string[];
  assets: Map<string, Asset>;
  accounts: Map<string, Account>;
  sources: SourceRow[];
  meta: EngineMeta;
  flows: DailyFlow[];
  realized: RealizedEvent[];
  /** What a fee was paid for, of what is in the view; a part without an owner belongs to the money it was paid with. */
  feeOwners(flow: DailyFlow): FeeOwners;
  /** Gain per asset over the whole history (gainBy). */
  gainByAsset(): Map<string, number>;
  /** What the sold part of an asset had cost, and the fees paid for it: within that cost, and outside of its trades. */
  paidByAsset(): Map<string, { cost: number; feesInCost: number; feesOutside: number }>;
  /** Fees per asset they were paid for, over the whole history. */
  feesByAsset(): Map<string, number>;
  /** The asset an income belongs to: a dividend to its fund, not to the money it was paid in. */
  incomeAsset(flow: DailyFlow): string;
  /** Realized P/L (without lost fees) and income per asset over the whole history; an asset without any is missing. */
  realizedByAsset(): Map<string, number>;
  incomeByAsset(): Map<string, number>;
  /**
   * Positions at the end of a day. After the last day the engine computed they are carried forward (no entries since,
   * or a recompute would have run); today uses the latest prices.
   */
  positionsOn(day: string): DailyPosition[];
  /** positionsOn(day) of one asset, in the same order, without making the rows of the others; quicker over many days. */
  positionsOf(assetId: string, day: string): DailyPosition[];
  /** Calls `visit` for every position of positionsOn(day) with a value, in the same order; quicker over many days. */
  eachValue(day: string, visit: (line: Pick<DailyPosition, 'accountId' | 'assetId'>, value: number) => void): void;
  /**
   * Price in the display currency at the end of a day (today: the latest price); gaps filled with the last price. The
   * price holdings and flows are valued with: never the market history (HISTORY_MARK).
   */
  price(assetId: string, day: string): number | null;
  /** Like price, plus the market history from a week before the first entry on (public data): for price changes. */
  marketPrice(assetId: string, day: string): number | null;
  /** Latest price and its time; the display currency itself costs 1. */
  current(assetId: string): { price: number; time: string } | null;
  /** V_d and F_d of every day of `days`; unpriced holdings and flows count as 0 (shown values). Before fees they are part of F_d. */
  totals: DayTotal[];
  valueOn(day: string): number;
  /** Daily Modified Dietz returns of `days` (empty without data); only the engine's invalid return days are invalid. */
  returns(): DayReturn[];
}

/** The last price of an asset on or before a day. */
function priceLookup(rows: EnginePrice[]): (assetId: string, day: string) => number | null {
  const byAsset = priceSeries(rows);
  return (assetId, day) => {
    const series = byAsset.get(assetId);
    return series ? lastPrice(series, day) : null;
  };
}

export interface PriceHistory {
  firstDay: string | null;
  price(day: string): number | null;
}

/**
 * Daily prices of one asset in the display currency over all its stored market history, also before the days the
 * portfolio reads (marketPrices). `firstDay`: its oldest price.
 */
export function priceHistory(db: Db, assetId: string, currency: DisplayCurrency, today: string): PriceHistory {
  const rows = pricesInCurrency(listDailyPrices(db, { assetIds: [assetId, 'USD'], to: today }), currency, today).filter((row) => row.assetId === assetId);
  const lookup = priceLookup(rows);
  return { firstDay: rows.map((row) => row.day).sort()[0] ?? null, price: (day) => lookup(assetId, day) };
}

export function loadPortfolio(db: Db, currency: DisplayCurrency, now: Date, view: ViewFilter | null = null, beforeFees = false): Portfolio {
  const today = dayOf(now);
  const { prices: dailyPrices, closes } = valuationPrices(db, today);
  const dailyPrice = priceLookup(dailyPrices[currency]);
  // Built on first use: most pages never ask for a public price change.
  let marketLookup: ReturnType<typeof priceLookup> | null = null;
  const marketDailyPrice = (assetId: string, day: string) => (marketLookup ??= priceLookup(marketPrices(db, today)[currency]))(assetId, day);
  const latest = new Map(latestInCurrency(listLatestPrices(db), closes, currency).map((item) => [item.assetId, item]));

  const current = (assetId: string) => {
    if (assetId === currency) return { price: 1, time: now.toISOString() };
    const item = latest.get(assetId);
    return item ? { price: item.price, time: item.time } : null;
  };
  const priceFrom = (lookup: typeof dailyPrice) => (assetId: string, day: string) => {
    if (assetId === currency) return 1;
    return day >= today ? (current(assetId)?.price ?? lookup(assetId, day)) : lookup(assetId, day);
  };
  const price = priceFrom(dailyPrice);

  const assets = new Map(listAssets(db).map((asset) => [asset.id, asset]));
  // By the name the user gave them; whoever needs the one of the source asks the repo.
  const accounts = new Map(listAccounts(db).map((account) => [account.id, { ...account, name: accountName(account) }]));
  const stored = view ? viewResults(db, currency, today, view) : readResults(db, currency, today);
  const hiddenInSettings = hiddenEntryCheck(db);
  const notInView = view && viewCheck(db, view);
  const { positions, flows } = stored;
  // Days up to the engine's `today` without rows held nothing (e.g. after selling everything).
  const lastComputed = stored.computedThrough ?? positions.days.at(-1) ?? null;
  const firstDay = [positions.days[0], flows[0]?.day].filter((day): day is string => day !== undefined).sort()[0] ?? today;
  const days = dayRange(firstDay, today);

  /** The rows of a day, of all assets or only of `assetId`. */
  const makePositions = (day: string, assetId?: string): DailyPosition[] => {
    const carried = lastComputed !== null && day > lastComputed;
    const [from, to] = rowsOfDay(positions, carried ? lastComputed : day);
    const rows: DailyPosition[] = [];
    for (let index = from; index < to; index++) {
      if (assetId !== undefined && positions.lines[index]!.assetId !== assetId) continue;
      const row = positionAt(positions, currency, day, index);
      if (carried || day === today) {
        const unit = price(row.assetId, day);
        row.value = unit === null ? null : Number(row.quantity) * unit;
      }
      rows.push(row);
    }
    return rows;
  };
  const cache = new Map<string, DailyPosition[]>();
  const positionsOn = (day: string): DailyPosition[] => {
    let rows = cache.get(day);
    if (!rows) cache.set(day, (rows = makePositions(day)));
    return rows;
  };
  const positionsOf = (assetId: string, day: string) => cache.get(day)?.filter((row) => row.assetId === assetId) ?? makePositions(day, assetId);
  /** Whether a day's values come from the engine as they are (positionsOn makes the others from prices). */
  const isStored = (day: string) => day !== today && (lastComputed === null || day <= lastComputed);
  const eachValue: Portfolio['eachValue'] = (day, visit) => {
    if (!isStored(day)) {
      for (const row of positionsOn(day)) if (row.value !== null) visit(row, row.value);
      return;
    }
    const [from, to] = rowsOfDay(positions, day);
    for (let row = from; row < to; row++) if (!Number.isNaN(positions.values[row]!)) visit(positions.lines[row]!, positions.values[row]!);
  };
  const storedValues = new Map(positions.days.map((day, index) => [day, stored.dayValues[index]!]));
  /** Values of today and of days after the last recompute, which are made from prices here. */
  const ownValues = new Map<string, number>();
  const valueOn = (day: string) => {
    if (day < firstDay) return 0;
    if (isStored(day)) return storedValues.get(day) ?? 0;
    let value = ownValues.get(day);
    if (value === undefined) ownValues.set(day, (value = sum(positionsOn(day).map((row) => row.value ?? 0))));
    return value;
  };

  const flowByDay = new Map<string, number>();
  for (const flow of flows) {
    if (beforeFees && isFee(flow)) addTo(flowByDay, flow.day, -(flow.value ?? 0));
    if (!EXTERNAL_FLOWS.has(flow.kind)) continue;
    if (flow.value !== null) addTo(flowByDay, flow.day, flow.value);
  }
  const meta = stored.meta ?? EMPTY_META;
  // Returns use the shown values (unpriced holdings and flows count as 0). The engine marks every day on which that
  // distorts V (DESIGN.md 2.5); only those days have no return, and range statistics leave them out.
  const invalidDays = new Set(meta.invalidReturnDays);
  // Today and days after the last recompute are valued here, not by the engine: the engine's rule applies to them
  // too, value that appears without a matching flow is no return. That is a holding with a price for the first time
  // (e.g. a first live quote), or an external flow of the day stored without a value whose asset has a price now.
  const valuedHere = (day: string) => day === today || lastComputed === null || day > lastComputed;
  // Like the engine: yesterday's unpriced quantity of an asset (pooled over accounts) valued at today's price, also
  // when it moved to another account or was sold today.
  const firstPriced = (day: string) => {
    const unpriced = new Map<string, number>();
    for (const row of positionsOn(addDays(day, -1))) if (row.value === null) addTo(unpriced, row.assetId, Number(row.quantity));
    return [...unpriced].some(([assetId, quantity]) => Math.abs(quantity * (price(assetId, day) ?? 0)) >= MATERIAL_VALUE);
  };
  const unvaluedFlows = flows.filter((flow) => EXTERNAL_FLOWS.has(flow.kind) && flow.value === null);
  const unvaluedFlowPriced = (day: string) => unvaluedFlows.some((flow) => flow.day === day && price(flow.assetId, day) !== null);
  const isInvalid = (day: string) => invalidDays.has(day) || (valuedHere(day) && (firstPriced(day) || unvaluedFlowPriced(day)));
  const ownReturns = () => dailyReturns(totals).map((item) => (isInvalid(item.day) ? { day: item.day, r: null } : item));
  const totals = days.map((day) => ({ day, value: valueOn(day), flow: flowByDay.get(day) ?? 0 }));
  const hasData = positions.days.length > 0 || flows.length > 0;
  let returns: DayReturn[] | null = null;
  let realizedByAsset: Map<string, number> | null = null;
  let incomeByAsset: Map<string, number> | null = null;
  let gainByAsset: Map<string, number> | null = null;
  let feesByAsset: Map<string, number> | null = null;
  let paidByAsset: ReturnType<Portfolio['paidByAsset']> | null = null;
  const outside = (place: { accountId: string; assetId: string }) => hiddenInSettings(place) || notInView?.(place) === true;
  // Asked for every flow: read once.
  let ownersOfFees: ReturnType<typeof feeFacts>['owners'] | null = null;
  let entries: ReturnType<typeof entriesById> | null = null;
  const feeOwners = (flow: DailyFlow): FeeOwners => {
    const facts = (ownersOfFees ??= feeFacts(db).owners).get(flow.entryId) ?? { owners: [], inPriceOf: null };
    const away = outside(flow);
    // Nothing of it is hidden or out of the view.
    if (!away && !facts.owners.some(outside)) return facts;
    // The view has only its part of the fee (feesWithout): all of what it was paid for here, or what is left of it.
    const inside = facts.owners.filter((owner) => !outside(owner));
    const part = sum(inside.map((owner) => owner.part));
    const all = away ? part : 1 - sum(facts.owners.map((owner) => owner.part)) + part;
    return { inPriceOf: null, ofSale: facts.ofSale, owners: all > 0 ? inside.map((owner) => ({ ...owner, part: owner.part / all })) : [] };
  };
  const incomeAsset = (flow: DailyFlow) => (entries ??= entriesById(db)).get(flow.entryId)?.ofAsset ?? flow.assetId;
  const times = [...latest.values()].map((item) => item.time).sort();

  const p: Portfolio = {
    yahooOff: isYahooOff(db),
    view,
    beforeFees,
    leavesOut: (entry) => leavesOutEntry((item) => hiddenInSettings(item) || notInView?.(item) === true, entry),
    currency,
    now: now.toISOString(),
    today,
    asOf: times.pop() ?? now.toISOString(),
    firstDay,
    days,
    assets,
    accounts,
    // The source of manual entries too: its accounts hold entries like any other.
    sources: listSources(db, true),
    meta,
    flows,
    realized: stored.realized,
    realizedByAsset: () => (realizedByAsset ??= sumByAsset(stored.realized.filter((event) => !event.fee), (event) => event.pnl)),
    incomeAsset,
    feeOwners,
    gainByAsset: () => (gainByAsset ??= gainBy(p, { from: firstDay, to: today }, (row) => row.assetId)),
    paidByAsset: () => (paidByAsset ??= paidBy(p)),
    feesByAsset: () => (feesByAsset ??= feesBy(p, (row) => row.assetId)),
    incomeByAsset: () => (incomeByAsset ??= sumByAsset(flows.filter((flow) => flow.kind === 'income').map((flow) => ({ ...flow, assetId: incomeAsset(flow) })), (flow) => flow.value ?? 0)),
    positionsOn,
    positionsOf,
    eachValue,
    price,
    marketPrice: priceFrom(marketDailyPrice),
    current,
    totals,
    valueOn,
    returns: () => (returns ??= hasData ? ownReturns() : []),
  };
  return p;
}

// ---- Ranges ----

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A valid calendar day YYYY-MM-DD. */
export function isDay(value: unknown): value is string {
  return typeof value === 'string' && DAY_PATTERN.test(value) && dayOf(new Date(Date.parse(`${value}T00:00:00Z`) || 0)) === value;
}

/**
 * Days [from, to] of a range, clipped to the data (from `firstDay`, default the portfolio's first day, to today).
 * Default ALL. Throws RequestError for an unknown or invalid range.
 */
export function resolveRange(query: RangeQuery | undefined, p: Portfolio, firstDay = p.firstDay): RangeInfo {
  const key = query?.range ?? 'ALL';
  if (!(RANGE_KEYS as readonly string[]).includes(key)) throw new RequestError(400, `Unknown range "${key}"`);
  const clip = (day: string) => (day < firstDay ? firstDay : day > p.today ? p.today : day);
  if (key === 'ALL') return { key, from: firstDay, to: p.today };
  if (key === 'custom') {
    if (!isDay(query?.from) || !isDay(query?.to) || query.from > query.to) throw new RequestError(400, 'A custom range needs days from <= to');
    // Days picked before may lie before the first entry of a view: there it held nothing.
    if (p.view && query.to < firstDay) return { key, from: query.from, to: query.to };
    if (query.to < firstDay || query.from > p.today) throw new RequestError(400, `The range has no data (data from ${firstDay} to ${p.today})`);
    return { key, from: clip(query.from), to: clip(query.to) };
  }
  return { key, from: clip(addDays(dayBeforeRange(key, p.today), 1)), to: p.today };
}

export const inRange = (range: { from: string; to: string }, day: string) => day >= range.from && day <= range.to;

/** Days of the range within the data. */
export const rangeDays = (p: Portfolio, range: RangeInfo) => p.days.filter((day) => inRange(range, day));

/** V_end - V_start - flows in range, with V_start the value at the end of the day before the range. */
export function gainInRange(p: Portfolio, range: { from: string; to: string }): number {
  const flows = sum(p.totals.filter((total) => inRange(range, total.day)).map((total) => total.flow));
  return p.valueOn(range.to) - p.valueOn(addDays(range.from, -1)) - flows;
}

/**
 * Gain in range as a share of the money put in (DESIGN.md 2.5): gain / (value before the range + the highest total of
 * net inflows reached in the range, at least 0). Within a day the deposits count before the withdrawals. Money paid
 * in late counts in full, money paid in and taken out again counts once. The capital is at least the value before the
 * range plus the net inflows, so a portfolio without debt never shows a loss above 100 %. Null when the capital is
 * not positive (no money was in it).
 */
export function pctOfMoneyIn(p: Portfolio, range: { from: string; to: string }): number | null {
  const depositsOn = new Map<string, number>();
  for (const flow of p.flows) if (isExternal(flow) && (flow.value ?? 0) > 0 && inRange(range, flow.day)) addTo(depositsOn, flow.day, flow.value!);
  let paidIn = 0;
  let mostPaidIn = 0;
  for (const total of p.totals.filter((item) => inRange(range, item.day))) {
    mostPaidIn = Math.max(mostPaidIn, paidIn + (depositsOn.get(total.day) ?? 0), paidIn + total.flow);
    paidIn += total.flow;
  }
  const capital = p.valueOn(addDays(range.from, -1)) + mostPaidIn;
  return capital > 0 ? gainInRange(p, range) / capital : null;
}

type KeyOf = (row: { accountId: string; assetId: string }) => string;

/**
 * What everything gained or lost in the range, per `keyOf` of what holds it: the change of its unrealized P/L, what its
 * sales realized, its income, and the fees that were paid for it (or, before fees, none of them).
 */
export function gainBy(p: Portfolio, range: { from: string; to: string }, keyOf: KeyOf): Map<string, number> {
  const gains = new Map<string, number>();
  const unrealized = (day: string, sign: number) => {
    for (const row of p.positionsOn(day)) if (row.value !== null) addTo(gains, keyOf(row), sign * (row.value - row.cost));
  };
  unrealized(range.to, 1);
  if (addDays(range.from, -1) >= p.firstDay) unrealized(addDays(range.from, -1), -1);
  for (const event of p.realized) if (inRange(range, dayOf(event.time))) addTo(gains, keyOf(event), event.pnl);
  for (const flow of p.flows) {
    if (!inRange(range, flow.day) || !flow.value) continue;
    if (flow.kind === 'income') addTo(gains, keyOf({ ...flow, assetId: p.incomeAsset(flow) }), flow.value);
    if (!isFee(flow)) continue;
    // From where it was booked to what it was paid for.
    const booked = keyOf(p.feeOwners(flow).inPriceOf ?? flow);
    addTo(gains, booked, flow.value);
    if (!p.beforeFees) for (const [key, value] of feeParts(p, flow, keyOf)) addTo(gains, key, -value);
  }
  return gains;
}

/**
 * What was put into each asset over a range: its value when the range began, and what was bought since, with the fees
 * (before fees: without). Over the whole history the money behind the percent of assetRow.
 */
export function putInBy(p: Portfolio, range: { from: string; to: string }): Map<string, number> {
  const putIn = new Map<string, number>();
  const before = addDays(range.from, -1);
  if (before >= p.firstDay) for (const row of p.positionsOn(before)) addTo(putIn, row.assetId, (row.value ?? 0) - row.cost);
  for (const row of p.positionsOn(range.to)) addTo(putIn, row.assetId, row.cost);
  for (const [assetId, { cost, feesInCost, feesOutside }] of paidBy(p, range)) addTo(putIn, assetId, cost + (p.beforeFees ? -feesInCost : feesOutside));
  return putIn;
}

/** A fee split over what it was paid for. */
function feeParts(p: Portfolio, flow: DailyFlow, keyOf: KeyOf): [string, number][] {
  const { owners, inPriceOf } = p.feeOwners(flow);
  const value = flow.value ?? 0;
  const rest = 1 - sum(owners.map((owner) => owner.part));
  return [...owners.map((owner): [string, number] => [keyOf(owner), value * owner.part]), ...(rest > 1e-9 ? [[keyOf(inPriceOf ?? flow), value * rest] as [string, number]] : [])];
}

function paidBy(p: Portfolio, range?: { from: string; to: string }): ReturnType<Portfolio['paidByAsset']> {
  const counts = (day: string) => !range || inRange(range, day);
  const paid: ReturnType<Portfolio['paidByAsset']> = new Map();
  const of = (assetId: string) => paid.get(assetId) ?? paid.set(assetId, { cost: 0, feesInCost: 0, feesOutside: 0 }).get(assetId)!;
  // What left as a fee in the coin itself was put into it too.
  for (const event of p.realized) if (counts(dayOf(event.time))) of(event.assetId).cost += event.cost;
  for (const flow of p.flows) {
    if (!isFee(flow) || !counts(flow.day)) continue;
    const { inPriceOf, ofSale } = p.feeOwners(flow);
    if (ofSale) continue;
    for (const [assetId, value] of feeParts(p, flow, (row) => row.assetId)) if (assetId !== flow.assetId) of(assetId)[inPriceOf ? 'feesInCost' : 'feesOutside'] += value;
  }
  return paid;
}

function feesBy(p: Portfolio, keyOf: KeyOf): Map<string, number> {
  const fees = new Map<string, number>();
  for (const flow of p.flows) if (isFee(flow)) for (const [key, value] of feeParts(p, flow, keyOf)) addTo(fees, key, value);
  return fees;
}

// ---- Small builders ----

export const isFee = (flow: DailyFlow): flow is DailyFlow & { kind: FeeKind } => flow.kind in FEE_KINDS;
export const isExternal = (flow: DailyFlow) => EXTERNAL_FLOWS.has(flow.kind);
export const flowValue = (flows: DailyFlow[]) => sum(flows.map((flow) => flow.value ?? 0));
export { sum };

/** Bar rows sorted by value, empty values left out. */
export function bars(values: Map<string, number>, label: (key: string) => string): BarRow[] {
  const total = sum([...values.values()]);
  return [...values]
    .filter(([, value]) => Math.abs(value) > 1e-9)
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => ({ key, label: label(key), value, share: total ? value / total : null }));
}

/** Decimals the pages show: money to the cent. */
export const MONEY_DECIMALS = 2;
/** Decimals a chart value keeps beyond the shown ones. */
const SPARE_DECIMALS = 6;
/** How close to the middle between two shown figures (in units of the last shown digit) a value keeps every digit. */
const EDGE = 1e-4;

/**
 * A time series for a chart. With `shown` (the decimals the page shows) each value is cut to six decimals more: a
 * double carries about eight digits beyond that, which no page reads and which made a third of an answer. A value in
 * the middle between two shown figures (12.345) keeps every digit, since there the last digits decide which figure
 * shows, however the page rounds: so a cut value shows the same figure as the exact one. Sums and differences of a
 * few cut values are off by a few millionths of the last shown digit at most. Only for values a page shows, adds or
 * subtracts: prices, quantities and values a page divides by keep every digit (no `shown`).
 */
export function series(days: string[], items: TimeSeries['series'], shown?: number): TimeSeries {
  if (shown === undefined) return { days, series: items };
  const step = 10 ** shown;
  const cut = (value: number | null) => {
    if (value === null) return null;
    const onEdge = Math.abs((Math.abs(value * step) % 1) - 0.5) < EDGE;
    // toFixed reads the exact value, also where a product with 10^8 would no longer fit a double (hundreds of billions).
    return onEdge ? value : Number(value.toFixed(shown + SPARE_DECIMALS));
  };
  return { days, series: items.map((item) => ({ ...item, values: item.values.map(cut) })) };
}

export function sourceName(p: Portfolio, sourceId: string): string {
  if (sourceId === TRANSIT_SOURCE_ID) return 'Transit';
  return p.sources.find((source) => source.id === sourceId)?.name ?? sourceId;
}

export function accountSourceName(p: Portfolio, accountId: string): string {
  return sourceName(p, p.accounts.get(accountId)?.sourceId ?? TRANSIT_SOURCE_ID);
}

export const symbolOf = (p: Portfolio, assetId: string) => p.assets.get(assetId)?.symbol ?? assetId;

/** Price change from a day to another one (fraction). */
function priceChange(p: Portfolio, assetId: string, from: string, to = p.today): number | null {
  const now = p.marketPrice(assetId, to);
  const then = p.marketPrice(assetId, from);
  return now === null || then === null || then === 0 ? null : now / then - 1;
}

// ---- Asset rows ----

/** Holdings of today per asset (all accounts incl. transit). */
export function holdingsByAsset(p: Portfolio): Map<string, DailyPosition[]> {
  const result = new Map<string, DailyPosition[]>();
  for (const row of p.positionsOn(p.today)) pushTo(result, row.assetId, row);
  return result;
}

export function netWorth(p: Portfolio): number {
  return p.valueOn(p.today);
}

function assetIncomplete(p: Portfolio, assetId: string, holdings: DailyPosition[]): boolean {
  return (
    p.meta.incompleteAssets.includes(assetId) ||
    p.meta.oversold.some((item) => item.assetId === assetId) ||
    holdings.some((row) => p.accounts.get(row.accountId)?.backfillComplete === false)
  );
}

/**
 * The portfolio that prices an asset per unit: `market`, the one in the request's price currency. A fund keeps the
 * currency of the user's amounts, and so does money: its price is the exchange rate, not a market price.
 */
export function priceSide(p: Portfolio, market: Portfolio, asset: Asset): Portfolio {
  return asset.kind === 'crypto' ? market : p;
}

/** Price per unit, its day and changes, and the average buy price of an asset held as `holdings`, in `p`'s currency. */
function unitPrices(p: Portfolio, asset: Asset, holdings: DailyPosition[]) {
  const assetId = asset.id;
  const quantity = Number(sumQuantity(holdings.map((row) => row.quantity)));
  const cost = sum(holdings.map((row) => row.cost));
  const current = p.current(assetId);
  const priceDay = current ? dayOf(current.time) : null;
  // What a contract has made so far is no price that moves by percents.
  const change = (days: number) => (isFuturesPosition(assetId) ? null : priceChange(p, assetId, addDays(p.today, -days)));
  // An exchange closes: without a price of today it is the change of the last day that has one.
  const changeDay = (asset.kind === 'fund' || asset.kind === 'stock') && priceDay !== null && priceDay < p.today ? priceDay : null;
  return {
    priceCurrency: p.currency,
    price: current?.price ?? null,
    priceDay,
    priceStale: priceDay !== null && daysBetween(priceDay, p.today) > staleAfterDays(asset),
    ...(p.yahooOff && resolvePriceRef(asset)?.isin ? { priceOff: true as const } : {}),
    avgBuyPrice: quantity > 0 && cost > 0 ? cost / quantity : null,
    change24h: changeDay ? priceChange(p, assetId, addDays(changeDay, -1), changeDay) : change(1),
    changeDay,
    change7d: change(7),
    change30d: change(30),
    change1y: change(365),
  };
}

/** `market`: the portfolio in the request's price currency (see priceSide); amounts are in `p`'s currency. */
export function assetRow(p: Portfolio, asset: Asset, holdings: DailyPosition[], total: number, market = p): AssetRow {
  const quantity = sumQuantity(holdings.map((row) => row.quantity));
  const cost = sum(holdings.map((row) => row.cost));
  const own = unitPrices(p, asset, holdings);
  const side = priceSide(p, market, asset);
  const prices = side === p ? own : unitPrices(side, asset, holdingsByAsset(side).get(asset.id) ?? []);
  const value = own.price === null ? null : Number(quantity) * own.price;
  const unrealized = value === null ? null : value - cost;
  const gain = value === null ? null : (p.gainByAsset().get(asset.id) ?? 0);
  const fees = p.feesByAsset().get(asset.id) ?? 0;
  const income = p.incomeByAsset().get(asset.id) ?? 0;
  // All the money ever put into it: what it cost, with the fees that are not in that yet.
  const paid = p.paidByAsset().get(asset.id) ?? { cost: 0, feesInCost: 0, feesOutside: 0 };
  const putIn = cost + paid.cost + (p.beforeFees ? -paid.feesInCost : paid.feesOutside);
  return {
    assetId: asset.id,
    symbol: asset.symbol,
    name: asset.name,
    kind: asset.kind,
    quantity,
    ...prices,
    value,
    share: value === null || !total ? null : value / total,
    costBasis: cost,
    unrealizedPnl: { value: unrealized, pct: unrealized === null || cost <= 0 ? null : unrealized / cost },
    realizedPnl: p.realizedByAsset().get(asset.id) ?? 0,
    income,
    fees,
    gain: { value: gain, pct: gain === null || asset.kind === 'fiat' || putIn <= 0 ? null : gain / putIn },
    priceGain: gain === null ? null : gain - income + (p.beforeFees ? 0 : fees),
    unpriced: own.price === null,
    incomplete: assetIncomplete(p, asset.id, holdings),
    hidden: asset.hidden,
  };
}

/** Money per currency on every account stands for itself; anything else is one row, wherever it lies. */
export const holdingKey = (p: Portfolio) => (row: { accountId: string; assetId: string }) => (p.assets.get(row.assetId)?.kind === 'fiat' ? cashItem(row) : row.assetId);

/** The currencies every account ever held. */
const currenciesOf = keepUntilChanged(['account', 'asset', 'entry'], (db: Db): Map<string, Set<string>> => {
  const fiat = new Set(listAssets(db).filter((asset) => asset.kind === 'fiat').map((asset) => asset.id));
  const found = new Map<string, Set<string>>();
  for (const { accountId, assetId } of allEntries(db)) if (fiat.has(assetId)) found.set(accountId, (found.get(accountId) ?? new Set()).add(assetId));
  return found;
});

/** What the broker calls the account the money of a depot lies on. */
const DEPOT_CASH: Partial<Record<SourceKind, string>> = { finanzeninvest: 'Verrechnungskonto' };

/** Where a holding stands in the lists: its group, and for money the account with its name and who keeps it. */
export function holdingPlace(db: Db, p: Portfolio, { accountId, assetId }: { accountId: string; assetId: string }): HoldingPlace {
  const account = p.accounts.get(accountId);
  const asset = p.assets.get(assetId);
  const group = viewGroupOf(asset, account);
  if (asset?.kind !== 'fiat' || !account) return { group: asset?.kind === 'fiat' ? group : viewGroupOf(asset, undefined), account: null };
  const source = p.sources.find((item) => item.id === account.sourceId);
  const sourceKind = account.sourceId === MANUAL_SOURCE_ID || !source ? null : source.kind;
  const provider = accountSourceName(p, accountId);
  // Only one of several currencies, or beside coins: the name alone would not say which money it is.
  const several = (currenciesOf(db).get(accountId)?.size ?? 0) > 1;
  const beside = account.type === 'depot' || account.externalId === FUTURES_ACCOUNT ? false : account.type === 'exchange' || several;
  const name = (account.type === 'depot' && !account.label ? sourceKind && DEPOT_CASH[sourceKind] : null) ?? account.name;
  const own = listAccounts(db).find((item) => item.id === accountId)!.name;
  return {
    group,
    account: {
      id: accountId,
      name: beside && !name.includes(asset.symbol) ? `${name} ${asset.symbol}` : name,
      // The source's own name says more than its provider once the user gave another ("Revolut shared, your half").
      provider: account.label && own.startsWith(`${provider} `) ? own : provider,
      sourceKind,
    },
  };
}

/** The rows of Assets: every asset held today, and money per account. `market`: as in assetRow. */
export function holdingRows(db: Db, p: Portfolio, market = p): HoldingRow[] {
  const total = netWorth(p);
  const cash = [...holdingsByAsset(p).values()].flat().filter((row) => p.assets.get(row.assetId)?.kind === 'fiat' && Number(row.quantity) !== 0);
  return [
    ...assetRows(p, market)
      .filter((row) => row.kind !== 'fiat')
      .map((row) => ({ ...row, ...holdingPlace(db, p, { accountId: '', assetId: row.assetId }) })),
    // Gains, income and fees are known per currency only, not of one account.
    ...cash.map((row) => ({ ...assetRow(p, p.assets.get(row.assetId)!, [row], total, market), gain: { value: null, pct: null }, priceGain: null, realizedPnl: 0, income: 0, fees: 0, ...holdingPlace(db, p, row) })),
  ].sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.symbol.localeCompare(b.symbol));
}

/** Rows of every asset held today, largest value first. `market`: as in assetRow. */
export function assetRows(p: Portfolio, market = p): AssetRow[] {
  const total = netWorth(p);
  return [...holdingsByAsset(p)]
    .filter(([assetId, rows]) => p.assets.has(assetId) && Number(sumQuantity(rows.map((row) => row.quantity))) !== 0)
    .map(([assetId, rows]) => assetRow(p, p.assets.get(assetId)!, rows, total, market))
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || a.symbol.localeCompare(b.symbol));
}

// ---- Transaction rows ----

export interface TransactionContext {
  p: Portfolio;
  overrides: Map<string, EntryOverride>;
  transfers: Map<string, NonNullable<TransactionRow['transfer']>>;
  lost(): ReturnType<typeof feeFacts>['lost'];
  chosen: ReadonlyMap<string, string>;
  /** The user's own notes, by entry. */
  notes: ReadonlyMap<string, string>;
  entries(): ReadonlyMap<string, Entry>;
  /** The booking (its id) that an entry is the other half of. */
  half(entry: Entry): string | undefined;
}

/** Entry ids by account and external id. */
const bookingIds = keepUntilChanged(['account', 'entry'], (db: Db): ReadonlyMap<string, string> => new Map(allEntries(db).map((entry) => [`${entry.accountId}|${entry.externalId}`, entry.id])));

/** Matched transfers: user-confirmed links and the engine's auto links. */
export function transactionContext(db: Db, p: Portfolio): TransactionContext {
  const transfers = new Map<string, NonNullable<TransactionRow['transfer']>>();
  // A withdrawal can pay several deposits, and several withdrawals of one account one deposit: both sides list all.
  const add = (id: string, otherIds: string[], state: 'auto' | 'confirmed') => {
    const known = transfers.get(id);
    transfers.set(id, {
      otherEntryIds: [...new Set([...(known?.otherEntryIds ?? []), ...otherIds])],
      state: known?.state ?? state,
    });
  };
  const link = (outId: string, inIds: string[], state: 'auto' | 'confirmed') => {
    add(outId, inIds, state);
    for (const id of inIds) add(id, [outId], state);
  };
  for (const item of activeLinks(db, p.view ? engineEntries(db).filter((entry) => !p.leavesOut(entry)) : undefined)) if (item.state === 'confirmed') link(item.outEntryId, [item.inEntryId], 'confirmed');
  for (const item of p.meta.autoLinks) link(item.outEntryId, item.inEntryIds, 'auto');
  // Asked for every booking: read once.
  let byId: ReturnType<typeof entriesById> | null = null;
  let lost: ReturnType<typeof feeFacts>['lost'] | null = null;
  return { p, overrides: new Map(listOverrides(db).map((item) => [item.entryId, item])), transfers, lost: () => (lost ??= feeFacts(db).lost), chosen: partyCategories(db), notes: listNotes(db), entries: () => (byId ??= entriesById(db)), half: (entry) => bookingIds(db).get(`${entry.accountId}|${entry.externalId.slice(0, -HALF_ID.length)}`) };
}

export const sourceKindOf = (p: Portfolio, accountId: string) => p.sources.find((source) => source.id === p.accounts.get(accountId)?.sourceId)?.kind ?? null;

/** What a booking of a bank was (bank/spending.ts); null for one of another account, or of an asset. */
export function moneyUse({ p, transfers, chosen, entries }: TransactionContext, entry: Entry): MoneyUse | null {
  if (p.accounts.get(entry.accountId)?.type !== 'bank' || p.assets.get(entry.assetId)?.kind !== 'fiat') return null;
  const others = (transfers.get(entry.id)?.otherEntryIds ?? []).map((id) => p.accounts.get(entries().get(id)?.accountId ?? '')?.type);
  const otherSide = others.length === 0 ? null : others.every((type) => type === 'bank') ? 'bank' : 'invested';
  return useOf(entry, { party: partyOf(sourceKindOf(p, entry.accountId), entry.note), otherSide, chosen });
}

export function effectiveKind(context: TransactionContext, entry: Entry): EntryKind {
  if (context.transfers.has(entry.id)) return entry.amount.startsWith('-') ? 'transfer_out' : 'transfer_in';
  return context.overrides.get(entry.id)?.kindOverride ?? entry.kind;
}

/** The half of somebody else in money that was only moved to a shared account: given away (as in money.ts). */
function isGivenHalf(context: TransactionContext, entry: Entry): boolean {
  if (!entry.amount.startsWith('-') || !entry.externalId.endsWith(HALF_ID)) return false;
  const booking = context.entries().get(context.half(entry) ?? '');
  return booking !== undefined && moneyUse(context, booking)?.kind === 'own';
}

/** The category of a booking that spent money, or of what a shop gave back. */
export function spentOn(context: TransactionContext, entry: Entry): string | null {
  if (context.overrides.get(entry.id)?.ignored) return null;
  if (entry.kind === 'adjustment') return isGivenHalf(context, entry) ? 'people' : null;
  const use = entry.kind === 'deposit' || entry.kind === 'withdrawal' ? moneyUse(context, entry) : null;
  return use?.kind === 'spent' ? use.category : null;
}

/** Money a bank booking put into investments, or got back from them. */
export const isInvested = (context: TransactionContext, entry: Entry): boolean =>
  !context.overrides.get(entry.id)?.ignored && entry.kind !== 'adjustment' && entry.kind !== 'fee' && moneyUse(context, entry)?.kind === 'invested';

export function transactionRow(context: TransactionContext, entry: Entry): TransactionRow {
  const { p } = context;
  const account = p.accounts.get(entry.accountId);
  const unit = p.price(entry.assetId, dayOf(entry.time));
  const transfer = context.transfers.get(entry.id);
  const lost = transfer && context.lost().get(entry.id);
  return {
    entryId: entry.id,
    time: entry.time,
    groupId: entry.groupId,
    sourceId: account?.sourceId ?? '',
    sourceName: accountSourceName(p, entry.accountId),
    sourceKind: account?.sourceId === MANUAL_SOURCE_ID ? null : (p.sources.find((source) => source.id === account?.sourceId)?.kind ?? null),
    accountId: entry.accountId,
    accountName: account?.name ?? entry.accountId,
    kind: effectiveKind(context, entry),
    originalKind: entry.kind,
    assetId: entry.assetId,
    symbol: symbolOf(p, entry.assetId),
    amount: entry.amount,
    value: unit === null ? null : Number(entry.amount) * unit,
    txHash: entry.txHash,
    note: entry.note,
    userNote: context.notes.get(entry.id) ?? null,
    override: context.overrides.get(entry.id) ?? null,
    transfer: transfer ? { ...transfer, ...(lost ? { fee: lost.quantity } : {}) } : null,
    origin: entryOrigin(entry.externalId),
    party: partyOf(sourceKindOf(p, entry.accountId), entry.note),
    ofSymbol: entry.ofAsset ? symbolOf(p, entry.ofAsset) : null,
    category: spentOn(context, entry),
  };
}

// ---- Warnings ----

/**
 * "computed 1.19 % below reported": a percent of the reported balance, like the Reconciliation page; raw numbers
 * only when the reported balance is 0.
 */
export function driftText(row: Pick<ReconciliationRow, 'computed' | 'reported'>): string {
  const reported = new Big(row.reported ?? 0);
  if (reported.eq(0)) return `reported 0, computed ${row.computed}`;
  const share = new Big(row.computed).minus(reported).div(reported.abs()).toNumber();
  return `computed ${(Math.abs(share) * 100).toFixed(2)} % ${share < 0 ? 'below' : 'above'} reported`;
}

/**
 * The unpriced warning: a mapping that cannot work without a CoinGecko key, why the automatic search found nothing, or
 * that a found source has not delivered yet.
 */
export function unpricedText(symbol: string, asset: Asset | undefined, coingeckoUsable: boolean): string {
  const name = asset?.name ?? symbol;
  const unusable = asset && mappingWithoutKeyNote(asset, coingeckoUsable);
  if (unusable) return `${symbol} (${name}) has no price. ${unusable}`;
  if (asset && resolvePriceRef(asset) !== null) return `${symbol} (${name}) has no price yet; the next price refresh asks its source again.`;
  const note = asset && !asset.priceRef ? asset.autoPrice?.note : null;
  return note ? `${symbol} (${name}) has no price source: ${note}` : `${symbol} (${name}) has no price source. Map it in Settings.`;
}

/** The end of a bank's access is named this many days before. */
const ACCESS_WARNING_DAYS = 14;

/** `rows`: the asset rows of `p` (assetRows), which the overview has at hand already. `accessEnds`: per source, of a bank. */
export function warnings(db: Db, p: Portfolio, coingeckoUsable: boolean, rows: AssetRow[], accessEnds: (source: SourceRow) => string | null): Warning[] {
  const result: Warning[] = [];
  for (const row of rows) {
    if (row.hidden) continue;
    if (row.unpriced) result.push({ kind: 'unpriced', message: row.priceOff ? `${row.symbol} (${row.name}) has no price. ${YAHOO_OFF}.` : unpricedText(row.symbol, p.assets.get(row.assetId), coingeckoUsable), ref: row.assetId });
    // Switched off on purpose: the mark beside the price says so, no warning on every page.
    else if (row.priceStale && !row.priceOff) result.push({ kind: 'stale_price', message: `${row.symbol}: the newest price is from ${row.priceDay}.`, ref: row.assetId });
  }
  for (const row of reconcile(db).filter((item) => item.status === 'drift')) {
    result.push({ kind: 'reconciliation', message: `${row.sourceName} ${row.symbol}: ${driftText(row)}.`, ref: row.accountId });
  }
  for (const source of p.sources) {
    const error = source.enabled ? getSyncState(db, source.id)?.lastError : null;
    const end = source.enabled && !error ? accessEnds(source) : null;
    if (end && Date.parse(end) < Date.parse(p.now) + ACCESS_WARNING_DAYS * DAY_MS) result.push({ kind: 'access_ends', message: `${source.name}: access expires on ${end.slice(0, 10)}. Renew access in Sources.`, ref: source.id });
    if (error) result.push({ kind: 'sync_failed', message: `${source.name}: ${error}`, ref: source.id });
  }
  for (const account of p.accounts.values()) {
    if (account.id !== TRANSIT_ACCOUNT_ID && !account.backfillComplete) {
      result.push({ kind: 'incomplete_history', message: `${account.name}: the history is not complete, P/L may be incomplete.`, ref: account.id });
    }
  }
  for (const item of p.meta.oversold) {
    result.push({
      kind: 'oversold',
      message: `${p.accounts.get(item.accountId)?.name ?? item.accountId} sent ${item.quantity} ${symbolOf(p, item.assetId)} more than it held.`,
      ref: item.firstEntryId,
    });
  }
  const review = p.meta.reviewCandidates.length;
  if (review > 0) result.push({ kind: 'transfer_review', message: `${review} transfer${review === 1 ? ' needs' : 's need'} your review.`, ref: null });
  for (const group of p.meta.unbalancedInternalGroups) {
    result.push({
      kind: 'unbalanced_internal',
      message: `An internal move of ${symbolOf(p, group.assetId)} does not balance (${group.residual}); booked as adjustment.`,
      ref: group.groupId,
    });
  }
  return result;
}

