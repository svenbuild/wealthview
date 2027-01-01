// The page "Plan" (server/src/plan): reading it, and what the user enters there. Every change answers with the new plan.
import type { FastifyPluginAsync } from 'fastify';
import { addDays, newId, PLAN_MESSAGE_KINDS, type PlanAnswer, type PlanCostInput, type PlanGoalInput, type PlanSettingsInput } from '@wealthview/shared';
import { isShop, partyOf } from '../../bank/party';
import { partyKey } from '../../bank/spending';
import { getEntry } from '../../db/repo/entries';
import * as repo from '../../db/repo/plan';
import { partyCategories } from '../../db/repo/categories';
import { getSource, listSources } from '../../db/repo/sources';
import { askedOf, STEP_MONTHS, type Cost } from '../../plan/costs';
import { aiOf } from '../../ai/index';
import { makeMessages } from '../../plan/messages';
import { createShopSorter, likelyCategories, sortedByAi, unknownShops } from '../../plan/shops';
import { bankHistory, buildPlan, saveSettings, startPots, swissToday } from '../../plan/plan';
import { consentEnd } from '../../sync/consent';
import { RequestError } from '../../sync/index';
import { routeAnswers } from '../answerCache';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';
import { categoriesOf } from './money';
import { isDay } from './portfolio';

const MAX_NAME = 40;
const MAX_AMOUNT = 10_000_000;
const MAX_COSTS = 50;
const MAX_WORDS = 200;
/** A shop paid for the first time this long ago is asked about. */
const NEW_SHOP_DAYS = 14;

const fail = (message: string): never => {
  throw new RequestError(400, message);
};
function amountOf(value: unknown, what: string, least = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < least || value > MAX_AMOUNT) fail(`${what} must be an amount${least > 0 ? ' above 0' : ''}`);
  return Math.round((value as number) * 100) / 100;
}
function nameOf(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name === '' || name.length > MAX_NAME) fail(`A name needs 1 to ${MAX_NAME} characters`);
  return name;
}
const dayOf = (value: unknown): string => (typeof value === 'string' && isDay(value) ? value : fail('Not a day (YYYY-MM-DD)'));
const monthOf = (value: unknown): string | null => (value === null || value === undefined ? null : typeof value === 'string' && isDay(`${value}-01`) ? value : fail('Not a month (YYYY-MM)'));
const wholeOf = (value: unknown, most: number, what: string): number => (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= most ? (value as number) : fail(`${what} must be 1 to ${most}`));

function costOf(input: Partial<PlanCostInput> | undefined): PlanCostInput {
  const { party, kind, every, state = 'on' } = input ?? {};
  if ((kind !== 'fixed' && kind !== 'subscription') || typeof every !== 'string' || !Object.hasOwn(STEP_MONTHS, every) || !['on', 'off', 'cancelled'].includes(state)) return fail('Unknown kind of cost');
  // The name of a shop can be longer than what the user may type.
  return { party: typeof party === 'string' && party !== '' ? party.slice(0, 200) : null, kind, name: nameOf(typeof input?.name === 'string' ? input.name.slice(0, party ? MAX_NAME : undefined) : null), amount: input?.amount === null ? null : amountOf(input?.amount, 'The amount', 0.01), every: every!, next: dayOf(input?.next), from: monthOf(input?.from), until: monthOf(input?.until), state, newEveryYear: input?.newEveryYear === true };
}

export const planRoutes: FastifyPluginAsync<ApiDeps> = async (app, { db, config, connectors, masterKey }) => {
  useErrorAnswers(app);
  const kept = routeAnswers(db, config.now);
  const today = () => swissToday(config.now());
  const plan = () => kept('plan', {}, () => buildPlan(db, config.now()));
  /** All or nothing, then the new plan. */
  const change = (work: () => void) => {
    db.transaction(work)();
    return plan();
  };
  const known = <T extends { id: string }>(list: T[], id: string, what: string): T => {
    const found = list.find((item) => item.id === id);
    if (!found) throw new RequestError(404, `Unknown ${what}`);
    return found;
  };

  defineRoute(app, 'plan', async () => plan());

  defineRoute(app, 'updatePlanSettings', async (request) => {
    const body = request.body ?? {};
    const input: PlanSettingsInput = {};
    if (body.salary !== undefined) input.salary = body.salary === null ? null : amountOf(body.salary, 'The salary', 0.01);
    if (body.payday !== undefined) input.payday = wholeOf(body.payday, 31, 'The day');
    if (body.thirteenth !== undefined) input.thirteenth = body.thirteenth === null ? null : { amount: amountOf(body.thirteenth.amount, 'The 13th salary', 0.01), month: wholeOf(body.thirteenth.month, 12, 'The month') };
    if (body.savingsAccountId !== undefined) input.savingsAccountId = body.savingsAccountId === null ? null : known(plan().settings.accounts, body.savingsAccountId, 'account').id;
    if (body.hideAmounts !== undefined) input.hideAmounts = body.hideAmounts === true;
    if (body.messages !== undefined) {
      const wanted: Partial<Record<string, unknown>> = body.messages ?? {};
      const messages = { ...plan().settings.messages };
      for (const kind of PLAN_MESSAGE_KINDS) if (typeof wanted[kind] === 'boolean') messages[kind] = wanted[kind];
      input.messages = messages;
    }
    return change(() => saveSettings(db, input, today()));
  });

  /** The amounts by year with the one that was asked for. */
  const yearsOf = (cost: PlanCostInput, stored: Cost | null) => {
    if (!cost.newEveryYear) return null;
    const years = { ...stored?.years };
    const { year } = askedOf({ years, from: cost.from ?? null }, today())!;
    if (cost.amount === null) delete years[year];
    else years[year] = cost.amount;
    return years;
  };

  defineRoute(app, 'addPlanCosts', async (request) => {
    const list = request.body?.costs;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_COSTS) return fail('Send 1 to 50 costs');
    const costs = list.map(costOf);
    const added: string[] = [];
    const next = change(() => {
      const known = repo.listCosts(db);
      // Tapped twice, or on two devices: once is enough.
      for (const cost of costs) if (!cost.party || !known.some((item) => item.party === cost.party && item.amount === cost.amount && item.nextDay === cost.next && item.state === cost.state)) added.push(repo.addCost(db, cost, today(), yearsOf(cost, null)));
    });
    return { ...next, added };
  });
  defineRoute(app, 'updatePlanCost', async (request) => {
    const stored = known(repo.listCosts(db), request.params.costId, 'cost');
    const cost = { ...costOf(request.body), party: stored.party };
    return change(() => repo.updateCost(db, stored.id, cost, today(), yearsOf(cost, stored)));
  });
  defineRoute(app, 'deletePlanCost', async (request) => {
    const { id } = known(repo.listCosts(db), request.params.costId, 'cost');
    return change(() => repo.removeCost(db, id));
  });

  const saveGoal = (id: string | null, input: Partial<PlanGoalInput> | undefined) => {
    const goal = { name: nameOf(input?.name), target: amountOf(input?.target, 'The goal', 0.01), perMonth: amountOf(input?.perMonth, 'The amount per month') };
    const saved = input?.saved === undefined ? undefined : amountOf(input.saved, 'What is in it');
    const before = plan().savings.goals;
    const main = before.find((item) => item.main);
    const goalId = id ?? newId();
    const saving = db.transaction(() => {
      startPots(db, today());
      // The first one is the main goal; another becomes it only when the user says so.
      const isMain = !main || main.id === id || input?.main === true;
      repo.saveGoal(db, { id: goalId, name: goal.name, main: isMain, refill: input?.refill ?? before.find((item) => item.id === id)?.refill ?? false }, { fromDay: today(), target: goal.target, perMonth: goal.perMonth });
      // What is in a pot stays, unless the user says something else: the difference is with the main goal.
      const wanted = new Map(before.map((item) => [item.id, item.saved]));
      if (saved !== undefined) wanted.set(goalId, saved);
      const after = buildPlan(db, config.now());
      const moves = after.savings.goals.map((item) => ({ item, difference: Math.round(((wanted.get(item.id) ?? item.saved) - item.saved) * 100) / 100 })).filter(({ item, difference }) => !item.main && difference !== 0);
      for (const { item, difference } of moves) repo.addMove(db, item.id, today(), difference);
      return moves.length === 0 ? after : null;
    });
    // Nothing moved between the pots: the plan is the one just made.
    return saving() ?? plan();
  };
  defineRoute(app, 'addPlanGoal', async (request) => saveGoal(null, request.body));
  defineRoute(app, 'updatePlanGoal', async (request) => saveGoal(known(repo.listGoals(db), request.params.goalId, 'goal').id, request.body));
  defineRoute(app, 'deletePlanGoal', async (request) => {
    const goals = repo.listGoals(db);
    const { id, main } = known(goals, request.params.goalId, 'goal');
    if (main && goals.length > 1) return fail('Make another goal the main one first');
    return change(() => repo.deleteGoal(db, id));
  });

  defineRoute(app, 'addPlanTaxes', async (request) => {
    const amount = amountOf(request.body?.amount, 'The amount', 0.01);
    const day = request.body?.day === undefined ? today() : dayOf(request.body.day);
    if (day > today()) return fail('The date can\'t be in the future');
    return change(() => repo.addTaxes(db, day, amount));
  });
  defineRoute(app, 'deletePlanTaxes', async (request) => change(() => void (repo.deleteTaxes(db, request.params.taxId) || fail('Unknown entry'))));

  defineRoute(app, 'planAnswer', async (request) => {
    const entry = getEntry(db, request.params.entryId);
    if (!entry) throw new RequestError(404, 'Unknown transaction');
    const to = request.body?.to as PlanAnswer | null | undefined;
    const isKnown = to === null || to === 'taxes' || (to === 'free' && !entry.amount.startsWith('-')) || (typeof to === 'object' && !(to.other && !entry.amount.startsWith('-')) && repo.listGoals(db).some((goal) => goal.id === to.goalId));
    if (to === undefined || !isKnown) return fail('Unknown answer');
    // What was asked about; another answer later is for the same amount.
    const asked = plan().questions.find((question) => question.entryId === entry.id && question.kind === 'came');
    return change(() => repo.setAnswer(db, entry.id, to, asked ?? repo.listAnswers(db).get(entry.id)?.came ?? null));
  });

  const ai = () => aiOf({ db, config, masterKey });
  const sorter = createShopSorter({ db, ai, now: config.now, log: { warn: (message, data) => app.log.warn(data ?? {}, message) }, categories: () => categoriesOf(db) });
  const shopsNow = () =>
    kept('shops', {}, () => {
      const moves = bankHistory(db, config.now());
      const last = new Map(moves.flatMap((move) => (move.party ? [[move.party, move.entryId] as const] : [])));
      return { unknown: unknownShops(db, moves, partyCategories(db), today()), likely: likelyCategories(moves, categoriesOf(db), 3), last };
    });
  defineRoute(app, 'unknownShops', async () => {
    void sorter.again();
    const words = ai() !== null;
    // Without an AI what was written waits for nobody: the shop is to be picked like any other.
    return { shops: shopsNow().unknown.map(({ entryId, name, day, amount, text }) => ({ entryId, name, day, amount, text: words ? text : null })), categories: categoriesOf(db), words };
  });
  defineRoute(app, 'answerShop', async (request) => {
    const entry = getEntry(db, request.params.entryId);
    const account = entry && (db.prepare('SELECT source_id AS sourceId FROM account WHERE id = ?').get(entry.accountId) as { sourceId: string } | undefined);
    const party = entry && account ? partyOf(getSource(db, account.sourceId)?.kind ?? null, entry.note) : null;
    if (!entry || !party || !isShop(party, entry.note)) return fail('This transaction isn\'t from a shop');
    const { category, text } = request.body ?? {};
    if (category !== undefined) {
      const found = known(categoriesOf(db), category, 'category');
      sorter.pick(partyKey(party), found.id);
      return { name: party.name, category: found };
    }
    if (!ai()) return fail('Pick a category: no AI is set up');
    const words = typeof text === 'string' ? text.trim() : '';
    if (words === '' || words.length > MAX_WORDS) return fail(`Write up to ${MAX_WORDS} characters`);
    return sorter.write(partyKey(party), party.name, words, request.headers['x-wealthview-widget'] === undefined);
  });

  defineRoute(app, 'planMessages', async (request) => {
    void sorter.again();
    const current = plan();
    if (current.ready) {
      const access = listSources(db).flatMap((source) => {
        const { consent } = connectors[source.kind];
        const until = consent && source.enabled ? consentEnd(consent, source, masterKey) : null;
        return until ? [{ sourceId: source.id, name: source.name, until: until.slice(0, 10) }] : [];
      });
      const { unknown, likely, last } = shopsNow();
      const categories = new Map(categoriesOf(db).map((item) => [item.id, item]));
      const shops = {
        unknown: unknown.filter((shop) => shop.first > addDays(current.today, -NEW_SHOP_DAYS) && (shop.text === null || !ai())),
        words: ai() !== null,
        sorted: sortedByAi(db).flatMap((row) => (categories.has(row.category) ? [{ party: row.party, name: row.name, category: categories.get(row.category)!, entryId: last.get(row.party) ?? null }] : [])),
        likely,
      };
      db.transaction(() => makeMessages(db, current, access, config.now(), shops))();
    }
    const after = Number(request.query.after);
    const messages = request.query.after !== undefined && Number.isInteger(after) ? repo.messagesAfter(db, after) : [];
    return { messages, last: repo.lastMessageId(db), hideAmounts: current.settings.hideAmounts };
  });
};
