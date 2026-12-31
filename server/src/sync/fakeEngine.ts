// Test double of engine/index.ts for the route and sync tests (vi.mock), so they control the engine meta.
// recompute() is a small, plain replay: quantities per account, one average cost per asset and account, flows for deposits,
// withdrawals, income and fees. Entries of confirmed user links are transfers (no flow). Not the real accounting rules.
import Big from 'big.js';
import { dayRange, type DailyFlow, type DailyPosition, type RealizedEvent } from '@wealthview/shared';
import { EMPTY_META } from '../db/repo/derived';
import type { EngineInput, EngineMeta, EngineResult } from '../engine/index';

/** Tests set this to make the fake engine report review candidates, oversold accounts and so on. */
export const fakeMeta: { value: Partial<EngineMeta> } = { value: {} };
/** Every input the fake engine received (tests inspect it). */
export const fakeInputs: EngineInput[] = [];

export function recompute(input: EngineInput): EngineResult {
  fakeInputs.push(input);
  const { currency, today } = input;
  // Prices of the current day of the replay, carried forward (the display currency costs 1, today uses latest).
  const observed = new Map<string, Map<string, number>>();
  for (const row of input.prices) {
    if (!observed.has(row.day)) observed.set(row.day, new Map());
    observed.get(row.day)!.set(row.assetId, row.price);
  }
  const latest = new Map(input.latest.map((row) => [row.assetId, row.price]));
  const carried = new Map<string, number>();
  const price = (assetId: string, day: string): number | null => {
    if (assetId === currency) return 1;
    if (day === today && latest.has(assetId)) return latest.get(assetId)!;
    return carried.get(assetId) ?? null;
  };
  const transfers = new Set(input.userLinks.filter((link) => link.state === 'confirmed').flatMap((link) => [link.outEntryId, link.inEntryId]));
  const entries = [...input.entries].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const holdings = new Map<string, { accountId: string; assetId: string; quantity: Big; cost: number }>();
  const positions: DailyPosition[] = [];
  const realized: RealizedEvent[] = [];
  const flows: DailyFlow[] = [];
  const first = [entries[0]?.time.slice(0, 10), ...observed.keys()].filter((day): day is string => day !== undefined).sort()[0];
  let index = 0;
  for (const day of first && entries.length ? dayRange(first, today) : []) {
    for (const [assetId, value] of observed.get(day) ?? []) carried.set(assetId, value);
    for (; index < entries.length && entries[index]!.time.slice(0, 10) === day; index++) {
      const entry = entries[index]!;
      const key = `${entry.accountId}|${entry.assetId}`;
      const holding = holdings.get(key) ?? { accountId: entry.accountId, assetId: entry.assetId, quantity: new Big(0), cost: 0 };
      holdings.set(key, holding);
      const amount = new Big(entry.amount);
      const unit = price(entry.assetId, day);
      const market = unit === null ? null : Math.abs(amount.toNumber()) * unit;
      if (amount.gt(0)) {
        holding.quantity = holding.quantity.plus(amount);
        holding.cost += market ?? 0;
      } else {
        const average = holding.quantity.gt(0) ? holding.cost / holding.quantity.toNumber() : 0;
        const cost = average * amount.abs().toNumber();
        holding.quantity = holding.quantity.plus(amount);
        holding.cost -= cost;
        const proceeds = entry.kind === 'fee' ? 0 : (market ?? 0);
        realized.push({ currency, entryGroup: entry.groupId, time: entry.time, accountId: entry.accountId, assetId: entry.assetId, quantity: amount.abs().toFixed(), proceeds, cost, pnl: proceeds - cost, fee: entry.kind === 'fee' });
      }
      const flow = (kind: DailyFlow['kind'], value: number | null) =>
        flows.push({ currency, day, accountId: entry.accountId, assetId: entry.assetId, entryId: entry.id, kind, quantity: amount.abs().toFixed(), value });
      if (transfers.has(entry.id)) continue;
      if (entry.kind === 'deposit' || entry.kind === 'adjustment') flow(amount.gt(0) ? 'deposit' : 'withdrawal', market === null ? null : amount.gt(0) ? market : -market);
      if (entry.kind === 'withdrawal') flow('withdrawal', market === null ? null : -market);
      if (entry.kind === 'income') flow('income', market);
      if (entry.kind === 'fee') flow('fee_network', market);
    }
    for (const holding of holdings.values()) {
      if (holding.quantity.eq(0)) continue;
      const unit = price(holding.assetId, day);
      positions.push({
        currency,
        day,
        accountId: holding.accountId,
        assetId: holding.assetId,
        quantity: holding.quantity.toFixed(),
        value: unit === null ? null : holding.quantity.toNumber() * unit,
        cost: holding.cost,
      });
    }
  }
  return { currency, positions, realized, flows, meta: { ...EMPTY_META, ...fakeMeta.value } };
}

// The range statistics are the real ones (pure functions).
export { dailyReturns, MATERIAL_VALUE, rangeReturn } from '../engine/returns';
