// What money at the banks did (bank/spending.ts), and the categories of spending the user can change.
import type { FastifyPluginAsync } from 'fastify';
import { newId, type DailyFlow, type Entry, type MoneyResponse, type MoneySums, type SpendingCategory } from '@wealthview/shared';
import { aiOf } from '../../ai/index';
import { CATEGORIES } from '../../bank/categories';
import { partyOf } from '../../bank/party';
import { NO_SPENDING, partyKey, type MoneyUse } from '../../bank/spending';
import type { Db } from '../../db/db';
import { deleteCategory, listCategoryNames, nameCategory, pickCategory } from '../../db/repo/categories';
import { allEntries, entriesById, getEntry } from '../../db/repo/entries';
import { getSource } from '../../db/repo/sources';
import { addTo } from '../../sync/maps';
import { RequestError } from '../../sync/index';
import { routeAnswers } from '../answerCache';
import { currencyOf, defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';
import { inRange, isExternal, isFee, loadPortfolio, moneyUse, rangeDays, resolveRange, transactionContext, type Portfolio } from './portfolio';
import { viewOf } from './views';

const MAX_NAME = 40;
const OTHER = 'other';

export function categoriesOf(db: Db): SpendingCategory[] {
  const names = listCategoryNames(db);
  const fixed = CATEGORIES.map(({ id, name }) => ({ id: id as string, name: names.get(id) ?? name, own: false }));
  const own = [...names].filter(([id]) => !fixed.some((item) => item.id === id)).map(([id, name]) => ({ id, name, own: true }));
  // "Other" stays the last.
  return [...fixed.filter((item) => item.id !== OTHER), ...own, ...fixed.filter((item) => item.id === OTHER)];
}

/** What a flow of money at a bank was: `booking` is the one the bank wrote, of which the entry can be a part. */
interface BankMove {
  flow: DailyFlow & { value: number };
  booking: Entry;
  use: MoneyUse;
}

/** Everything that left or reached the banks, oldest first. `p`: only the banks, so money to an exchange or into a fund leaves it. */
export function bankMoves(db: Db, p: Portfolio, all: Portfolio): BankMove[] {
  const context = transactionContext(db, all);
  const byId = entriesById(db);
  // Half of a shared booking is another entry of the same group: the booking says what it was.
  const groups = new Map<string, string>();
  for (const entry of allEntries(db)) if (entry.kind !== 'adjustment' && entry.kind !== 'fee' && all.assets.get(entry.assetId)?.kind === 'fiat' && !groups.has(entry.groupId)) groups.set(entry.groupId, entry.id);
  return p.flows.filter(isExternal).flatMap((flow): BankMove[] => {
    const entry = byId.get(flow.entryId);
    if (!entry || flow.value === null) return [];
    const booking = byId.get(groups.get(entry.groupId) ?? entry.id) ?? entry;
    let use = moneyUse(context, entry.ofAsset || entry.kind === 'trade' ? entry : booking);
    // Money moved to an account shared with somebody: their half is given away, and comes in when it is moved back.
    if (use?.kind === 'own' && booking !== entry && entry.kind === 'adjustment') use = flow.value < 0 ? { kind: 'spent', category: 'people' } : { kind: 'in' };
    return use ? [{ flow: { ...flow, value: flow.value }, booking, use }] : [];
  });
}

function money(db: Db, p: Portfolio, all: Portfolio, range: ReturnType<typeof resolveRange>): Omit<MoneyResponse, 'currency' | 'range' | 'days' | 'asOf'> {
  const months = [...new Set(rangeDays(p, range).map((day) => day.slice(0, 7)))];
  const monthly = new Map(months.map((month) => [month, { month, in: 0, out: 0, invested: 0, returned: 0, interest: 0, fees: 0 }]));
  const spending = new Map<string, Map<string, number>>();
  for (const { flow, use } of bankMoves(db, p, all)) {
    const row = monthly.get(flow.day.slice(0, 7));
    if (!row || !inRange(range, flow.day)) continue;
    if (use.kind === 'in') row.in += flow.value;
    if (use.kind === 'invested') row[flow.value < 0 ? 'invested' : 'returned'] += Math.abs(flow.value);
    if (use.kind !== 'spent') continue;
    row.out -= flow.value;
    const ofMonth = spending.get(row.month) ?? new Map<string, number>();
    spending.set(row.month, ofMonth);
    addTo(ofMonth, use.category, -flow.value);
  }
  for (const flow of p.flows.filter((item) => inRange(range, item.day))) {
    const row = monthly.get(flow.day.slice(0, 7));
    if (row && flow.kind === 'income') row.interest += flow.value ?? 0;
    if (row && isFee(flow)) row.fees += flow.value ?? 0;
  }
  const rows = [...monthly.values()];
  const total = (key: keyof MoneySums) => rows.reduce((sum, row) => sum + row[key], 0);
  return {
    tiles: { in: total('in'), out: total('out'), invested: total('invested'), returned: total('returned'), interest: total('interest'), fees: total('fees') },
    monthly: rows,
    spending: [...spending].flatMap(([month, values]) => [...values].filter(([, value]) => Math.abs(value) > 0.005).map(([category, value]) => ({ month, category, value }))),
    categories: categoriesOf(db),
  };
}

export const moneyRoutes: FastifyPluginAsync<ApiDeps> = async (app, { db, config, masterKey }) => {
  useErrorAnswers(app);
  const kept = routeAnswers(db, config.now);

  defineRoute(app, 'money', async (request) =>
    kept('money', request, () => {
      const { query } = request;
      const view = viewOf(query);
      const load = (group: 'bank' | null) => loadPortfolio(db, currencyOf(query, db), config.now(), group || view ? { group, without: view?.without ?? [] } : null);
      const p = load('bank');
      const range = resolveRange(query, p);
      return { currency: p.currency, range, days: { first: p.firstDay, last: p.today }, asOf: p.asOf, ...money(db, p, loadPortfolio(db, p.currency, config.now()), range) };
    }),
  );

  const nameOf = (value: unknown, id: string | null) => {
    const name = typeof value === 'string' ? value.trim() : '';
    if (name === '' || name.length > MAX_NAME) throw new RequestError(400, `A category needs a name of at most ${MAX_NAME} characters`);
    if (categoriesOf(db).some((item) => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) throw new RequestError(400, 'A category with this name already exists');
    return name;
  };
  const known = (id: unknown) => {
    const category = categoriesOf(db).find((item) => item.id === id);
    if (!category) throw new RequestError(404, 'Unknown category');
    return category;
  };
  const categoriesNow = () => ({ categories: categoriesOf(db), words: aiOf({ db, config, masterKey }) !== null });
  defineRoute(app, 'categories', async () => categoriesNow());
  defineRoute(app, 'addCategory', async (request) => {
    const id = newId();
    nameCategory(db, id, nameOf(request.body?.name, null));
    return { id, ...categoriesNow() };
  });
  defineRoute(app, 'renameCategory', async (request) => {
    const { id } = known(request.params.categoryId);
    nameCategory(db, id, nameOf(request.body?.name, id));
    return categoriesNow();
  });
  defineRoute(app, 'deleteCategory', async (request) => {
    if (!known(request.params.categoryId).own) throw new RequestError(400, 'This category can only be renamed');
    db.transaction(() => deleteCategory(db, request.params.categoryId))();
    return categoriesNow();
  });
  defineRoute(app, 'setCategory', async (request) => {
    const entry = getEntry(db, request.params.entryId);
    const account = entry && (db.prepare('SELECT source_id AS sourceId FROM account WHERE id = ?').get(entry.accountId) as { sourceId: string });
    const party = entry && account ? partyOf(getSource(db, account.sourceId)?.kind ?? null, entry.note) : null;
    if (!party) throw new RequestError(400, 'The bank doesn\'t say who this transaction was with');
    const { category } = request.body ?? {};
    const picked = category === null || category === NO_SPENDING ? category : known(category).id;
    db.transaction(() => pickCategory(db, partyKey(party), picked))();
    return { ok: true as const };
  });
};
