// Analytics routes (DESIGN.md 5) on the published engine tables, in the display currency of the request.
import Big from 'big.js';
import type { FastifyPluginAsync } from 'fastify';
import {
  addDays,
  dayRange,
  FEE_MODES,
  isFuturesPosition,
  PRESET_RANGES,
  type AnalyticsBase,
  type ApiTypes,
  type Asset,
  type AssetDetailResponse,
  type AssetRow,
  type Entry,
  type OverviewResponse,
  type PresetRange,
  type RangeChange,
  type RangeInfo,
  type RangeQuery,
  type RouteName,
  type ViewGroup,
  type ViewItem,
} from '@wealthview/shared';
import type { Db } from '../../db/db';
import { allEntries, listEntries } from '../../db/repo/entries';
import { pricedAssetIds } from '../../db/repo/prices';
import { hiddenSourceIds } from '../../db/repo/sources';
import { rangeReturn } from '../../engine/index';
import { compareText } from '../../engine/lists';
import { tradeSides, tradeValue, type Valuation } from '../../engine/tradeValue';
import { masterKeyWarning } from '../../secrets/copied';
import { RequestError } from '../../sync/index';
import { dayOf } from '../../prices/util';
import { addTo } from '../../sync/maps';
import { consentEnd } from '../../sync/consent';
import { engineEntries, usedViewGroups } from '../../sync/recompute';
import { currencyOf, defineRoute, priceCurrencyOf, type ApiRequest } from '../define';
import type { ApiDeps } from '../index';
import { coingeckoKeyOrNull } from '../../prices/key';
import { routeAnswers } from '../answerCache';
import { useErrorAnswers } from './errors';
import { accountDetail, fundFacts, incomePerYear } from './holdingDetails';
import { investments, investmentsView } from './investments';
import { viewOf } from './views';
import {
  accountSourceName,
  assetRow,
  assetRows,
  bars,
  effectiveKind,
  flowValue,
  gainBy,
  gainInRange,
  holdingsByAsset,
  holdingKey,
  holdingPlace,
  holdingRows,
  isExternal,
  isFee,
  loadPortfolio,
  MONEY_DECIMALS,
  pctOfMoneyIn,
  netWorth,
  putInBy,
  priceHistory,
  priceSide,
  type PriceHistory,
  rangeDays,
  resolveRange,
  series,
  sourceKindOf,
  sourceName,
  sum,
  sumQuantity,
  symbolOf,
  transactionContext,
  warnings,
  type Portfolio,
  type TransactionContext,
} from './portfolio';

const GROUP_NAMES: Record<ViewGroup, string> = { crypto: 'Crypto', bank: 'Bank', funds: 'Invest' };
/** Net invested (sum of external flows) at the end of every day. */
function investedByDay(p: Portfolio): Map<string, number> {
  let running = 0;
  return new Map(p.totals.map((total) => [total.day, (running += total.flow)]));
}

// ---- Overview ----

/** Names of the sources and assets the filter leaves out; of the assets only money and priced coins, not spam tokens. */
function hiddenNames(db: Db, p: Portfolio): string[] {
  const hiddenSources = hiddenSourceIds(db);
  const priced = pricedAssetIds(db);
  return [
    ...p.sources.filter((source) => hiddenSources.has(source.id)).map((source) => source.name),
    ...[...p.assets.values()].filter((asset) => asset.hidden && (priced.has(asset.id) || asset.kind === 'fiat')).map((asset) => asset.symbol),
  ];
}

/** Account and currency of a cashItem. */
const cashOf = (key: string) => {
  const [, accountId = '', assetId = ''] = key.split(':');
  return { accountId, assetId };
};

/** What was taken out of a view, by its name on screen. */
function itemName(db: Db, p: Portfolio, key: ViewItem): string {
  const id = key.slice(key.indexOf(':') + 1);
  if (key.startsWith('group:')) return GROUP_NAMES[id as ViewGroup];
  if (key.startsWith('account:')) return p.accounts.get(id)?.name ?? id;
  if (key.startsWith('cash:')) return holdingPlace(db, p, cashOf(key)).account?.name ?? id;
  return key.startsWith('asset:') ? symbolOf(p, id) : sourceName(p, id);
}

const BANK_ITEM = 'group:bank' satisfies ViewItem;

/** The day the change of "Today" is of: the last one with prices when everything held is a fund or share without one of today. */
function lastPriceDay(rows: AssetRow[], today: string): string {
  const priced = rows.filter((row) => row.kind !== 'fiat' && row.price !== null);
  return priced.length > 0 && priced.every((row) => row.changeDay) ? priced.map((row) => row.changeDay!).sort().at(-1)! : today;
}

/** One value per preset range (the range pills show them all at once). */
const perRange = <T>(value: (key: PresetRange) => T) => Object.fromEntries(PRESET_RANGES.map((key) => [key, value(key)])) as Record<PresetRange, T>;

/** Gain of `p` over a span with its percent, which only what is invested has: none at a bank, or when its money turns the sign. */
function gainOf(p: Portfolio, invested: Portfolio, span: { from: string; to: string }): Pick<RangeChange, 'value' | 'pctOfMoneyIn'> {
  const value = gainInRange(p, span);
  const pct = pctOfMoneyIn(invested, span);
  return { value, pctOfMoneyIn: pct !== null && pct * value < 0 ? null : pct };
}

/** `inv`: what the percents are of, `p` without the money at the bank. */
function overview(db: Db, p: Portfolio, inv: Portfolio, all: Portfolio, range: RangeInfo, groups: OverviewResponse['groups'], deps: ApiDeps): Omit<OverviewResponse, keyof AnalyticsBase> {
  const { connectors, masterKey } = deps;
  const total = netWorth(p);
  const returns = inv.returns();
  const invested = flowValue(p.flows.filter(isExternal));
  const feesPaid = flowValue(p.flows.filter(isFee));
  const income = flowValue(p.flows.filter((flow) => flow.kind === 'income'));
  const gain = total - invested + (p.beforeFees ? feesPaid : 0);
  const holdings = p.positionsOn(p.today);
  const rows = assetRows(p);
  const names = new Map(rows.map((row) => [row.assetId, row.name]));
  const lastDay = lastPriceDay(rows, p.today);
  const days = rangeDays(p, range);
  const investedOn = investedByDay(p);
  const keyOf = holdingKey(p);
  const gainsToday = gainBy(p, { from: lastDay, to: lastDay }, keyOf);
  const gains = gainBy(p, range, keyOf);
  const putIn = putInBy(p, range);
  const byRow = new Map<string, number>();
  for (const row of holdings) addTo(byRow, keyOf(row), row.value ?? 0);

  const bySource = new Map<string, number>();
  for (const row of holdings) addTo(bySource, p.accounts.get(row.accountId)?.sourceId ?? '', row.value ?? 0);

  return {
    tiles: {
      netWorth: total,
      changeToday: {
        ...gainOf(p, inv, { from: lastDay, to: lastDay }),
        pct: returns.find((item) => item.day === lastDay)?.r ?? null,
        day: lastDay === p.today ? null : lastDay,
      },
      changeRange: {
        ...gainOf(p, inv, range),
        pct: returns.length ? rangeReturn(returns, range.from, range.to) : null,
      },
      netInvested: invested,
      totalPnl: {
        value: gain,
        pct: invested > 0 ? gain / invested : null,
        pctOfMoneyIn: gainOf(p, inv, { from: p.firstDay, to: p.today }).pctOfMoneyIn,
      },
      priceGain: total - invested + feesPaid - income,
      unrealizedPnl: sum(holdings.filter((row) => row.value !== null).map((row) => row.value! - row.cost)),
      realizedPnl: sum(p.realized.filter((event) => !event.fee).map((event) => event.pnl)),
      income,
      feesPaid,
    },
    ranges: perRange((key) => {
      return gainOf(p, inv, resolveRange({ range: key }, p));
    }),
    chart: series(
      days,
      [
        { key: 'netWorth', label: p.view ? 'Value' : 'Net worth', values: days.map((day) => p.valueOn(day)) },
        { key: 'netInvested', label: p.beforeFees ? 'Net invested, minus fees' : 'Net invested', values: days.map((day) => investedOn.get(day) ?? 0) },
      ],
      MONEY_DECIMALS,
    ),
    allocationByAsset: bars(byRow, (key) => symbolOf(p, key)).map((row) => {
      const cash = row.key.startsWith('cash:') ? cashOf(row.key) : null;
      const place = holdingPlace(db, p, cash ?? { accountId: '', assetId: row.key });
      const gain = gains.get(row.key) ?? 0;
      const paid = cash ? 0 : (putIn.get(row.key) ?? 0);
      return { ...row, ...place, label: place.account?.name ?? row.label, name: place.account?.provider ?? names.get(row.key) ?? row.label, gainToday: gainsToday.get(row.key) ?? 0, gain, pct: paid > 0 ? gain / paid : null };
    }),
    allocationBySource: bars(bySource, (key) => sourceName(p, key)),
    groups,
    hidden: hiddenNames(db, p),
    // Of all, whatever the view: a transfer to a source outside of it would look like one that needs a review.
    warnings: [...warnings(db, all, coingeckoKeyOrNull(deps) !== null, all === p ? rows : assetRows(all), (source) => {
      const consent = connectors[source.kind]?.consent;
      return consent ? consentEnd(consent, source, masterKey) : null;
    }), ...masterKeyWarning(db, deps.config)],
  };
}

// ---- Asset detail ----

/** Quantity and cost of an asset over all accounts at the end of a day; each day is read once, both charts ask for it. */
function heldByDay(p: Portfolio, assetId: string): (day: string) => { quantity: number; cost: number } {
  const known = new Map<string, { quantity: number; cost: number }>();
  return (day) => {
    let held = known.get(day);
    if (!held) {
      const rows = p.positionsOf(assetId, day);
      known.set(day, (held = { quantity: Number(sumQuantity(rows.map((row) => row.quantity))), cost: sum(rows.map((row) => row.cost)) }));
    }
    return held;
  };
}

/**
 * The range reaches back to the asset's oldest stored price (`history`): the market price is public, so its chart
 * covers the whole range, also before the first entry. The average buy price starts with the first entry.
 */
function assetDetail(db: Db, p: Portfolio, market: Portfolio, range: RangeInfo, asset: Asset, history: PriceHistory, firstDay: string): Omit<AssetDetailResponse, keyof AnalyticsBase> {
  const assetId = asset.id;
  const holdings = holdingsByAsset(p).get(assetId) ?? [];
  const days = rangeDays(p, range);
  // Money has no price of its own.
  const isMoney = asset.kind === 'fiat';
  const priceDays = isMoney ? [] : dayRange(range.from, range.to);
  const context = transactionContext(db, p);
  const priceOn = (day: string) => market.marketPrice(assetId, day) ?? history.price(day);
  const listed = assetRows(p).filter((row) => row.kind !== 'fiat');
  const place = listed.findIndex((row) => row.assetId === assetId);
  const neighbour = (at: number) => {
    const row = place < 0 ? undefined : listed[at];
    return row ? { assetId: row.assetId, symbol: row.symbol } : null;
  };
  const entries = isMoney ? [] : listEntries(db, { assetId, from: range.from, to: range.to }).rows.filter((entry) => !p.leavesOut(entry));
  const held = heldByDay(p, assetId);
  // Price, average buy price and trade marks: per unit, in the price currency (`market`).
  const marketHeld = market === p ? held : heldByDay(market, assetId);
  return {
    asset: assetRow(p, asset, holdings, netWorth(p), market),
    previous: neighbour(place - 1),
    next: neighbour(place + 1),
    priceChanges: perRange((key) => {
      if (isFuturesPosition(assetId)) return null;
      const span = resolveRange({ range: key }, p, firstDay);
      // From the day before the range, like every change. "All" starts with the first known price; a coin younger than
      // another range has no change over it.
      const start = priceOn(addDays(span.from, -1)) ?? (key === 'ALL' ? dayRange(span.from, span.to).map(priceOn).find((price) => price !== null) : priceOn(span.from));
      const end = priceOn(span.to);
      return start && end !== null ? end / start - 1 : null;
    }),
    priceChart: series(priceDays, [
      { key: 'price', label: asset.kind === 'crypto' ? `${asset.symbol} price` : 'Price', values: priceDays.map(priceOn) },
      {
        key: 'avgBuyPrice',
        label: 'Average buy price',
        values: priceDays.map((day) => {
          const { quantity, cost } = marketHeld(day);
          return quantity > 0 ? cost / quantity : null;
        }),
      },
    ]),
    markers: entries
      .filter((entry) => effectiveKind(context, entry) === 'trade')
      .reverse()
      .map((entry) => ({
        time: entry.time,
        side: entry.amount.startsWith('-') ? ('sell' as const) : ('buy' as const),
        quantity: entry.amount.replace(/^-/, ''),
        price: market.price(assetId, dayOf(entry.time)),
      })),
    quantityChart: series(days, [
      { key: 'quantity', label: asset.symbol, values: days.map((day) => held(day).quantity) },
    ]),
    holdingsByAccount: holdings.map((row) => ({
      accountId: row.accountId,
      accountName: holdingPlace(db, p, row).account?.name ?? p.accounts.get(row.accountId)?.name ?? row.accountId,
      sourceName: accountSourceName(p, row.accountId),
      sourceKind: sourceKindOf(p, row.accountId),
      quantity: row.quantity,
      value: row.value,
      incomplete:
        p.accounts.get(row.accountId)?.backfillComplete === false ||
        p.meta.oversold.some((item) => item.accountId === row.accountId && item.assetId === assetId),
    })),
    incomePerYear: incomePerYear(p, assetId),
    fund: fundFacts(db, p, asset, range, (legs) => tradeOf(context, legs)?.value() ?? null),
  };
}

/**
 * The trade of an entry group (`legs`: its counted legs): its time and value by the rules its bookings follow
 * (engine/replay.ts): the time of its first leg, no legs of 0. Null: no trade legs. `whole`: both sides are there; else
 * its legs are booked one by one (own day, own value), without the fees, and `value` adds up the known ones.
 */
export function tradeOf(context: TransactionContext, legs: Entry[]): { time: string; whole: boolean; value(): number | null } | null {
  const { p } = context;
  const amountOf = (leg: { amount: string }) => new Big(leg.amount);
  const sorted = legs
    .filter((leg) => !amountOf(leg).eq(0))
    .map((leg) => ({ ...leg, kind: effectiveKind(context, leg), chfValueOverride: context.overrides.get(leg.id)?.chfValueOverride ?? null }))
    .sort((a, b) => compareText(a.id, b.id));
  const outgoing = (leg: { amount: string }) => amountOf(leg).lt(0);
  const trade = sorted.filter((leg) => leg.kind === 'trade');
  if (trade.length === 0) return null;
  const given = trade.filter(outgoing);
  const received = trade.filter((leg) => !outgoing(leg));
  const principal = [...given, ...received];
  const whole = given.length > 0 && received.length > 0;
  const fees = whole ? sorted.filter((leg) => leg.kind === 'fee' && outgoing(leg)) : [];
  const time = [...principal, ...fees].map((leg) => leg.time).sort(compareText)[0]!;
  const valuation = (day: string): Valuation => {
    const rate = p.price('CHF', day);
    return {
      fromChf: (chf) => (chf === null || rate === null ? null : chf * rate),
      marketValue: (assetId, quantity) => {
        const price = p.price(assetId, day);
        return price === null ? null : price * Number(quantity.abs());
      },
      isFiat: (assetId) => p.assets.get(assetId)?.kind === 'fiat',
    };
  };
  const value = () => {
    if (whole) return tradeValue([...principal, ...fees], tradeSides(principal, amountOf), valuation(dayOf(time)));
    const known = principal.map((leg) => tradeValue([leg], tradeSides([leg], amountOf), valuation(dayOf(leg.time)))).filter((item) => item !== null);
    return known.length > 0 ? sum(known) : null;
  };
  return { time, whole, value };
}

function isBeforeFees(query: RangeQuery | undefined): boolean {
  const { fees: mode } = query ?? {};
  if (mode && !FEE_MODES.includes(mode)) throw new RequestError(400, 'fees must be after or before');
  return mode === 'before';
}

// ---- Routes ----

export const analyticsRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  /** Answers kept until the data changes (api/answerCache.ts). */
  const kept = routeAnswers(deps.db, deps.config.now);
  /** Loads the portfolio in the request's currency and resolves its range. */
  const portfolio = (query: RangeQuery | undefined, view = viewOf(query)) => loadPortfolio(deps.db, currencyOf(query, deps.db), deps.config.now(), view, isBeforeFees(query));
  /** The portfolio in the request's price currency: `p` itself when that is the currency of the amounts. */
  const marketOf = (query: RangeQuery | undefined, p: Portfolio) => {
    const currency = priceCurrencyOf(query, deps.db);
    return currency === p.currency ? p : loadPortfolio(deps.db, currency, new Date(p.now), p.view, p.beforeFees);
  };
  /**
   * What the percents of a page are of: `p` without the money at the bank, which would only thin them out (nothing, so no
   * percents, in the Bank view).
   */
  const investedOf = (p: Portfolio) => {
    const group = p.view?.group ?? null;
    if ((group !== null && group !== 'bank') || !usedViewGroups(deps.db).includes('bank')) return p;
    return loadPortfolio(deps.db, p.currency, new Date(p.now), { group, without: [...(p.view?.without ?? []), BANK_ITEM] }, p.beforeFees);
  };
  const baseOf = (p: Portfolio, range: RangeInfo, firstDay = p.firstDay): AnalyticsBase => ({ currency: p.currency, range, days: { first: firstDay, last: p.today }, ...(p.beforeFees ? { gains: 'before' as const } : {}), asOf: p.asOf, ...(p.view ? { view: { group: p.view.group, without: p.view.without.map((key) => ({ key, label: itemName(deps.db, p, key) })) } } : {}) });
  const context = (query: RangeQuery | undefined) => {
    const p = portfolio(query);
    const range = resolveRange(query, p);
    return { p, range, base: baseOf(p, range) };
  };

  const keptRoute = <N extends RouteName>(name: N, answer: (request: ApiRequest<N>) => ApiTypes[N]['response']) =>
    defineRoute(app, name, async (request) => kept(name, request, () => answer(request)));

  /** What each kind made of the money put in; money at a bank has no percent. */
  const pctOfGroups = (p: Portfolio, query: RangeQuery | undefined, range = query) =>
    (['crypto', 'funds'] as const).filter((group) => (p.view?.group ?? group) === group).flatMap((group) => {
      const own = p.view?.group ? p : portfolio(query, { group, without: (p.view?.without ?? []).filter((item) => item !== BANK_ITEM) });
      const pct = pctOfMoneyIn(own, resolveRange(range, own));
      return pct === null ? [] : [{ group, pct }];
    });

  keptRoute('overview', (request) => {
    const { p, range, base } = context(request.query);
    const groups = pctOfGroups(p, request.query);
    return { ...base, ...overview(deps.db, p, investedOf(p), p.view ? portfolio(request.query, null) : p, range, groups, deps) };
  });
  keptRoute('investments', (request) => {
    const p = portfolio(request.query, investmentsView(viewOf(request.query)));
    const range = resolveRange(request.query, p);
    const { view: _view, ...base } = baseOf(p, range);
    return { ...base, ranges: perRange((key) => pctOfMoneyIn(p, resolveRange({ range: key }, p))), groups: pctOfGroups(p, request.query, { range: 'ALL' }), ...investments(deps.db, p, range) };
  });
  keptRoute('assets', (request) => {
    const { p, base } = context(request.query);
    return { ...base, rows: holdingRows(deps.db, p, marketOf(request.query, p)) };
  });
  keptRoute('assetDetail', (request) => {
    let p = portfolio(request.query);
    const asset = p.assets.get(request.params.assetId);
    if (!asset) throw new RequestError(404, 'Unknown asset');
    // An asset outside of the view has a page all the same (a link from elsewhere): with everything of it.
    if (p.view && !allEntries(deps.db).some((entry) => entry.assetId === asset.id && !p.leavesOut(entry))) p = portfolio(request.query, null);
    const market = priceSide(p, marketOf(request.query, p), asset);
    const history = priceHistory(deps.db, asset.id, market.currency, p.today);
    const firstDay = history.firstDay !== null && history.firstDay < p.firstDay ? history.firstDay : p.firstDay;
    const range = resolveRange(request.query, p, firstDay);
    return { ...baseOf(p, range, firstDay), ...assetDetail(deps.db, p, market, range, asset, history, firstDay) };
  });
  keptRoute('accountDetail', (request) => {
    const { accountId, assetId } = request.params;
    // An account is itself in every view.
    const p = portfolio(request.query, null);
    const entries = engineEntries(deps.db).filter((entry) => entry.accountId === accountId && entry.assetId === assetId && !p.leavesOut(entry));
    if (entries.length === 0 || p.assets.get(assetId)?.kind !== 'fiat') throw new RequestError(404, 'Unknown account');
    const firstDay = dayOf(entries[0]!.time);
    const range = resolveRange(request.query, p, firstDay);
    return { ...baseOf(p, range, firstDay), ...accountDetail(deps.db, p, range, accountId, assetId, entries) };
  });
};
