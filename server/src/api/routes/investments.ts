// Investments: what coins, funds and shares have made, as a sum anybody can check: what they are worth, and the
// dividends they paid out, less what was paid in. No money at a bank counts; that is the page Money.
import { addDays, type AnalyticsBase, type InvestmentRow, type InvestmentsResponse, type RangeInfo, type ViewFilter } from '@wealthview/shared';
import type { Db } from '../../db/db';
import { entriesById } from '../../db/repo/entries';
import { addTo } from '../../sync/maps';
import { accountSourceName, flowValue, gainInRange, holdingRows, inRange, isExternal, isFee, MONEY_DECIMALS, pctOfMoneyIn, rangeDays, series, sourceKindOf, sum, type Portfolio } from './portfolio';

const NO_BANK = 'group:bank' as const;

/** The view of the page: the one that is picked, without any bank. */
export function investmentsView(view: ViewFilter | null): ViewFilter {
  const group = view?.group === 'bank' ? null : (view?.group ?? null);
  return { group, without: [...new Set([...(view?.without ?? []), ...(group === null ? [NO_BANK] : [])])] };
}

export function investments(db: Db, p: Portfolio, range: RangeInfo): Omit<InvestmentsResponse, keyof AnalyticsBase | 'ranges' | 'groups'> {
  const entries = entriesById(db);
  /** A dividend that went to a bank is money the investments made and gave away. */
  const isDividend = (entryId: string) => {
    const entry = entries.get(entryId);
    return entry?.kind === 'income' && !!entry.ofAsset;
  };
  const moved = p.flows.filter(isExternal);
  const dividends = moved.filter((flow) => isDividend(flow.entryId));
  const paid = moved.filter((flow) => !isDividend(flow.entryId));
  const inside = (flows: Portfolio['flows']) => flowValue(flows.filter((flow) => inRange(range, flow.day)));

  const days = rangeDays(p, range);
  const paidOn = new Map<string, number>();
  let soFar = 0;
  const byDay = new Map<string, number>();
  for (const flow of paid) addTo(byDay, flow.day, flow.value ?? 0);
  for (const day of p.days) paidOn.set(day, (soFar += byDay.get(day) ?? 0));

  const rows = holdingRows(db, p).map((row): InvestmentRow => {
    const { assetId, symbol, name, group, account, value, quantity, unpriced, priceStale, priceOff, incomplete } = row;
    const given = row.kind === 'fund' || row.kind === 'stock' ? row.income : 0;
    const gain = row.gain.value;
    return {
      assetId,
      symbol,
      name,
      group,
      account,
      quantity,
      value,
      gain,
      pct: row.gain.pct,
      unpriced,
      priceStale,
      ...(priceOff ? { priceOff } : {}),
      incomplete,
      paidIn: gain === null || value === null ? null : value + given + (p.beforeFees ? row.fees : 0) - gain,
    };
  });
  const everything = { from: p.firstDay, to: p.today };
  const years = [...new Set(p.days.map((day) => day.slice(0, 4)))];
  const counted = new Map(p.positionsOn(p.today).filter((row) => row.value).map((row) => [accountSourceName(p, row.accountId), { kind: sourceKindOf(p, row.accountId), sourceId: p.accounts.get(row.accountId)!.sourceId }]));
  return {
    counted: [...counted].map(([name, source]) => ({ name, ...source })),
    gain: { value: gainInRange(p, range), pct: pctOfMoneyIn(p, range) },
    sum: {
      value: p.valueOn(range.to),
      before: p.valueOn(addDays(range.from, -1)),
      dividends: -inside(dividends),
      fees: p.beforeFees ? inside(p.flows.filter(isFee)) : 0,
      paidIn: inside(paid),
    },
    chart: series(
      days,
      [
        { key: 'value', label: 'Value', values: days.map((day) => p.valueOn(day)) },
        { key: 'paidIn', label: 'Paid in', values: days.map((day) => paidOn.get(day) ?? soFar) },
      ],
      MONEY_DECIMALS,
    ),
    rows,
    // What is not in the rows: what was sold earlier, and what cash won or lost.
    rest: gainInRange(p, everything) - sum(rows.map((row) => row.gain ?? 0)),
    years: years.map((year) => {
      const from = `${year}-01-01` < p.firstDay ? p.firstDay : `${year}-01-01`;
      const to = `${year}-12-31` > p.today ? p.today : `${year}-12-31`;
      return { year, gain: gainInRange(p, { from, to }) };
    }).reverse(),
  };
}
