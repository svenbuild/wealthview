// What the tests of the numbers read from the portfolio itself, in CHF.
import type { ViewFilter } from '@wealthview/shared';
import type { Db } from '../../db/db';
import { allEntries } from '../../db/repo/entries';
import { groupBy } from '../../engine/lists';
import { dayOf } from '../../prices/util';
import { tradeOf } from './analytics';
import { flowValue, isExternal, loadPortfolio, transactionContext } from './portfolio';

/** What came in from outside of the view and what went out. */
export function movedOutside(db: Db, now: Date, view: ViewFilter | null = null): { deposited: number; withdrawn: number } {
  const external = loadPortfolio(db, 'CHF', now, view).flows.filter(isExternal);
  return { deposited: flowValue(external.filter((flow) => (flow.value ?? 0) > 0)), withdrawn: Math.abs(flowValue(external.filter((flow) => (flow.value ?? 0) < 0))) };
}

/** What the trades were worth together, of all days or of those whose first leg is on `day`. */
export function tradeVolume(db: Db, now: Date, day?: string): number {
  const context = transactionContext(db, loadPortfolio(db, 'CHF', now));
  const counted = allEntries(db).filter((entry) => !context.overrides.get(entry.id)?.ignored);
  return [...groupBy(counted, (entry) => entry.groupId).values()]
    .map((legs) => tradeOf(context, legs))
    .filter((trade) => trade !== null && (day === undefined || dayOf(trade.time) === day))
    .reduce((sum, trade) => sum + (trade!.value() ?? 0), 0);
}
