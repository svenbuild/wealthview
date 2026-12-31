// What the pages of a fund, of a coin and of an account show beyond the figures every asset has.
import Big from 'big.js';
import { addDays, HELD_BEFORE_NOTE, type AccountDetailResponse, type AnalyticsBase, type Asset, type AssetDetailResponse, type Entry, type FundFacts, type RangeInfo } from '@wealthview/shared';
import { CASH_NOTE, plannedBuys, plansOf } from '../../connectors/finanzeninvest/depot';
import type { Db } from '../../db/db';
import { listSources } from '../../db/repo/sources';
import { groupBy } from '../../engine/lists';
import { dayOf } from '../../prices/util';
import { addTo } from '../../sync/maps';
import { engineEntries } from '../../sync/recompute';
import { reconcile } from '../../sync/reconcile';
import { flowValue, holdingPlace, inRange, isFee, MONEY_DECIMALS, rangeDays, series, sum, sumQuantity, symbolOf, type Portfolio } from './portfolio';

const ISIN = 'ISIN:';
/** A plan buys every month: its next purchase is within this many days. */
const PLAN_AHEAD_DAYS = 62;

export function savingsPlan(db: Db, assetId: string, today: string): FundFacts['savingsPlan'] {
  const plans = listSources(db).filter((source) => source.kind === 'finanzeninvest').flatMap((source) => plansOf(source.config));
  const next = plannedBuys(plans, [], addDays(today, PLAN_AHEAD_DAYS)).find((buy) => `${ISIN}${buy.isin}` === assetId && buy.day >= today);
  if (!next) return null;
  const plan = plans.filter((item) => item.isin === next.isin && item.from <= next.day).sort((a, b) => a.from.localeCompare(b.from)).at(-1)!;
  return { amount: next.amount.toFixed(), currency: 'EUR', dayOfMonth: plan.dayOfMonth, next: next.day };
}

export function incomePerYear(p: Portfolio, assetId: string): AssetDetailResponse['incomePerYear'] {
  const years = new Map<string, number>();
  for (const flow of p.flows) if (flow.kind === 'income' && p.incomeAsset(flow) === assetId) addTo(years, flow.day.slice(0, 4), flow.value ?? 0);
  return [...years].map(([year, value]) => ({ year, value })).sort((a, b) => b.year.localeCompare(a.year));
}

/** `paidFor`: what the trade of these entries was worth. */
export function fundFacts(db: Db, p: Portfolio, asset: Asset, range: RangeInfo, paidFor: (legs: Entry[]) => number | null): FundFacts | null {
  if (asset.kind !== 'fund' && asset.kind !== 'stock') return null;
  const entries = engineEntries(db);
  const counted = entries.filter((entry) => !p.leavesOut(entry));
  // What was paid lies at the bank, which a view can leave out.
  const groups = groupBy(entries, (entry) => entry.groupId);
  return {
    isin: asset.id.startsWith(ISIN) ? asset.id.slice(ISIN.length) : null,
    purchases: counted
      .filter((entry) => entry.assetId === asset.id && inRange(range, dayOf(entry.time)) && new Big(entry.amount).gt(0) && (entry.kind === 'trade' || entry.note === HELD_BEFORE_NOTE))
      .reverse()
      .map((entry) => {
        const heldBefore = entry.kind !== 'trade';
        const costChf = entry.chfValueOverride ?? entry.quoteChf;
        const rate = p.price('CHF', dayOf(entry.time));
        return {
          time: entry.time,
          accountName: p.accounts.get(entry.accountId)?.name ?? entry.accountId,
          quantity: entry.amount,
          paid: !heldBefore ? paidFor(groups.get(entry.groupId)!) : costChf === null || rate === null ? null : costChf * rate,
          heldBefore,
        };
      }),
    savingsPlan: savingsPlan(db, asset.id, p.today),
  };
}

/** The money of one currency on one account; `entries`: all there are of it, oldest first. */
export function accountDetail(db: Db, p: Portfolio, range: RangeInfo, accountId: string, assetId: string, entries: Entry[]): Omit<AccountDetailResponse, keyof AnalyticsBase> {
  const days = rangeDays(p, range);
  const heldOn = (day: string) => p.positionsOf(assetId, day).find((row) => row.accountId === accountId);
  const now = heldOn(p.today);
  // A purchase counts with its fee, a shared booking with the own half.
  const moved = [...groupBy(entries.filter((entry) => entry.note !== HELD_BEFORE_NOTE && entry.note !== CASH_NOTE && inRange(range, dayOf(entry.time))), (entry) => entry.groupId).values()].map((legs) => {
    const day = dayOf(legs[0]!.time);
    return { month: day.slice(0, 7), value: Number(sumQuantity(legs.map((leg) => leg.amount))) * (p.price(assetId, day) ?? 0) };
  });
  const totals = (items: typeof moved) => ({ inflow: sum(items.map((item) => Math.max(0, item.value))), outflow: sum(items.map((item) => Math.max(0, -item.value))) });
  const byMonth = groupBy(moved, (item) => item.month);
  const flows = p.flows.filter((flow) => flow.accountId === accountId && flow.assetId === assetId && inRange(range, flow.day));
  return {
    ...holdingPlace(db, p, { accountId, assetId }),
    assetId,
    symbol: symbolOf(p, assetId),
    quantity: now?.quantity ?? '0',
    value: now ? now.value : 0,
    chart: series(days, [{ key: 'balance', label: 'Balance', values: days.map((day) => { const row = heldOn(day); return row ? row.value : 0; }) }], MONEY_DECIMALS),
    monthly: [...new Set(days.map((day) => day.slice(0, 7)))].map((month) => ({ month, ...totals(byMonth.get(month) ?? []) })),
    ...totals(moved),
    interest: flowValue(flows.filter((flow) => flow.kind === 'income' && p.incomeAsset(flow) === assetId)),
    fees: flowValue(flows.filter(isFee)),
    reconciliation: reconcile(db).find((row) => row.accountId === accountId && row.assetId === assetId) ?? null,
  };
}
