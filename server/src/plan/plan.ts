// The plan (page "Plan"): what is free until the next salary, from the bookings of the banks and what the user entered.
import { addDays, DAY_MS, HELD_BEFORE_NOTE, PLAN_MESSAGE_KINDS, utcToSwiss, type BankParty, type PlanAnswer, type PlanComing, type PlanCost, type PlanBooking, type PlanMonth, type PlanOverview, type PlanPart, type PlanOutlook, type PlanQuestion, type PlanReport, type PlanResponse, type PlanSettings, type PlanSettingsInput } from '@wealthview/shared';
import { bankMoves, categoriesOf } from '../api/routes/money';
import { isSharedId } from '../connectors/revolut/convert';
import { isFee, loadPortfolio, sourceKindOf, type Portfolio, transactionContext } from '../api/routes/portfolio';
import { isShop, partyOf } from '../bank/party';
import { partyKey } from '../bank/spending';
import { dayOfId, isinIn, START_ID } from '../connectors/raiffeisen/bookings';
import type { Db } from '../db/db';
import { keepUntilChanged } from '../db/kept';
import { entriesById, listOverrides } from '../db/repo/entries';
import { listNotes } from '../db/repo/notes';
import { listAnswers, listCosts, listGoals, listMoves, listTaxes } from '../db/repo/plan';
import { getSetting, setSetting } from '../db/repo/settings';
import { dayOf } from '../prices/util';
import { engineEntries, runOf } from '../sync/recompute';
import { askedOf, chargedAgain, dailyPurchases, duesOf, priced, STEP_MONTHS, suggestionsOf, type Cost, type Due, type Move } from './costs';
import { monthAfter, paydayIn, paydayOf, salaryMonths, type Salary, type SalaryMonth } from './months';
import { goalsOf, potsOf, reachedOf, savedPerMonth } from './pots';
import { regularShops } from './shops';

const CURRENCY = 'CHF';
const SETTING = 'plan';
const PAYDAY = 24;
/** The user is asked where a larger amount goes; smaller ones are what friends give back. */
export const LARGE = 500;
const COMING_DAYS = 30;
/** A price that rose this much is no exchange rate. */
const DEARER = 1.1;
const DEARER_DAYS = 60;
const DUES_BACK_DAYS = 760;
const DUES_AHEAD_DAYS = 400;
/** A payment that is not booked this long after its day does not come. */
const LATE_DAYS = 10;
/** A question that is not answered stays this long after its month is over. */
const QUESTION_DAYS = 14;
export const SALARY = 'Salary';
/** What was sent to the broker this long ago still goes there every month. */
const BROKER_DAYS = 45;

interface Stored {
  /** Until a salary comes after `day`: then that one counts. */
  salary: { amount: number; day: string } | null;
  /** Null: as the salaries come. */
  payday: number | null;
  thirteenth: PlanSettings['thirteenth'];
  savingsAccountId: string | null;
  /** Older settings stored null even when the user had never chosen an account. */
  autoSavings: boolean;
  /** Day the first goal was made: earlier bookings of the savings account are no question. */
  potsFrom: string | null;
  messages: Partial<PlanSettings['messages']>;
  hideAmounts: boolean;
}

const DEFAULTS: Stored = { salary: null, payday: null, thirteenth: null, savingsAccountId: null, autoSavings: true, potsFrom: null, messages: {}, hideAmounts: true };
const storedOf = (db: Db): Stored => ({ ...DEFAULTS, ...(JSON.parse(getSetting(db, SETTING) ?? '{}') as Partial<Stored>) });

export function saveSettings(db: Db, { salary, messages, ...others }: PlanSettingsInput, today: string): void {
  const stored = storedOf(db);
  const next: Stored = { ...stored, ...others, messages: { ...stored.messages, ...messages } };
  if (others.savingsAccountId !== undefined) next.autoSavings = false;
  if (salary !== undefined) next.salary = salary === null ? null : { amount: salary, day: today };
  setSetting(db, SETTING, JSON.stringify(next));
}

export function startPots(db: Db, today: string): void {
  const stored = storedOf(db);
  if (!stored.potsFrom) setSetting(db, SETTING, JSON.stringify({ ...stored, potsFrom: today }));
}

export const swissToday = (now: Date) => utcToSwiss(now.getTime()).slice(0, 10);
const round = (value: number) => Math.round(value * 100) / 100;
const total = (values: number[]) => round(values.reduce((sum, value) => sum + value, 0));

interface Bookings {
  moves: Move[];
  salaries: Salary[];
  /** The account the last salary came to. */
  checkingId: string | null;
}

/** Google Play takes money for others: "Google *x" went to X. */
function recipientOf(party: BankParty | null, note: string | null): BankParty | null {
  const product = /^google\W+(.+)$/i.exec(note ?? '')?.[1]?.replace(/\W+/g, ' ').trim();
  return party && product ? { by: party.by, name: `Google ${product.charAt(0).toUpperCase()}${product.slice(1)}` } : party;
}

/** What came to and left the banks, without moves between own accounts and without the accounts `apart`; the salary by itself. */
function bookingsOf(db: Db, { p, byParty, employers }: Facts, apart: ReadonlySet<string>): Bookings {
  const entries = entriesById(db);
  const withParty = byParty.filter(({ flow }) => !apart.has(flow.accountId));
  const fromEmployer = withParty.filter(({ use, party }) => use.kind === 'in' && party !== null && employers.has(partyKey(party)));
  // Expenses the employer pays back are no salary.
  const usual = fromEmployer.slice(-12).map(({ flow }) => flow.value).sort((a, b) => a - b);
  const least = (usual[Math.floor(usual.length / 2)] ?? 0) / 4;
  const isSalary = new Set(fromEmployer.filter(({ flow, party }) => party?.by === 'salary' || flow.value >= least));
  const byBooking = new Map<string, Move>();
  for (const { flow, booking, use, party } of withParty.filter((item) => !isSalary.has(item))) {
    // A booking can be several flows (a part of it was matched with another account).
    const key = `${booking.id}:${use.kind}`;
    byBooking.set(key, {
      entryId: booking.id,
      day: flow.day,
      amount: (byBooking.get(key)?.amount ?? 0) + flow.value,
      use: use.kind as Move['use'],
      category: use.kind === 'spent' ? use.category : null,
      party: party ? partyKey(party) : null,
      name: party?.name ?? null,
      ordered: party?.by === 'standing' || party?.by === 'bill',
      isShop: party !== null && isShop(party, booking.note),
      toBroker: use.kind === 'invested' && (/einzahlung sparplan|baader bank/i.test(booking.note ?? '') || isinIn(booking.note ?? '') !== null),
    });
  }
  const moves = [...byBooking.values()];
  const plain = { category: null, party: null, name: null, ordered: false, isShop: false, toBroker: false };
  for (const flow of p.flows) {
    if (flow.value === null || apart.has(flow.accountId) || entries.get(flow.entryId)?.ofAsset) continue;
    if (flow.kind === 'income') moves.push({ ...plain, entryId: flow.entryId, day: flow.day, amount: flow.value, use: 'in' });
    if (isFee(flow)) moves.push({ ...plain, entryId: flow.entryId, day: flow.day, amount: -flow.value, use: 'spent' });
  }
  const salaries = [...isSalary];
  return {
    moves: moves.sort((a, b) => a.day.localeCompare(b.day)),
    salaries: salaries.map(({ flow, booking }) => ({ day: flow.day, amount: flow.value, entryId: booking.id })),
    checkingId: salaries.at(-1)?.booking.accountId ?? null,
  };
}

/** The salary to expect: what the user entered, else the last one; one that is much higher once has a 13th in it. */
function expectedSalary(months: SalaryMonth[], entered: Stored['salary']): number {
  let usual = 0;
  let before = 0;
  let known = false;
  for (const { salary } of months) {
    if (!salary) continue;
    if (!known && entered && entered.day <= salary.day) [usual, known] = [entered.amount, true];
    const isExtra = usual > 0 && salary.amount >= usual + LARGE && Math.abs(before - salary.amount) > before * 0.1;
    before = salary.amount;
    if (!isExtra) usual = salary.amount;
  }
  return entered && !known ? entered.amount : usual;
}

const balanceOn = (p: Portfolio, accountId: string, day: string) => Number(p.positionsOf(CURRENCY, day).find((position) => position.accountId === accountId)?.quantity ?? 0);

/** The bank accounts with francs, and the savings account of them: the one the user picked, else the one that is named so. */
function savingsAccount(db: Db, all: Portfolio, { savingsAccountId, autoSavings }: Stored) {
  // A zero balance has no position, but the last withdrawal still belongs to this account.
  const withFrancs = new Set(engineEntries(db).filter((entry) => entry.assetId === CURRENCY && entry.time.slice(0, 10) <= all.today && !all.leavesOut(entry)).map((entry) => entry.accountId));
  const accounts = [...all.accounts.values()].filter((account) => account.type === 'bank' && withFrancs.has(account.id));
  const picked = accounts.find((account) => account.id === savingsAccountId);
  const suggested = autoSavings ? accounts.find((account) => /spar|saving/i.test(account.name) && !/fond|fund/i.test(account.name)) : null;
  return { accounts, account: picked ?? suggested ?? null };
}

/** The time the facts are read with: they are kept for the whole day. */
const factsTime = (today: string) => `${today}T00:00:00.001Z`;

/**
 * What the plan reads and nobody changes on its page. Kept in memory until one of these tables changes, so a saved goal
 * does not read all bookings again. Shared: never change it.
 */
const FACT_TABLES = ['engine tables', 'account', 'asset', 'entry', 'entry_override', 'party_category', 'price_daily', 'price_latest', 'source', 'transfer_link'] as const;
const factsOf = keepUntilChanged(
  FACT_TABLES,
  (db: Db, today: string, _run: string) => {
    const now = new Date(factsTime(today));
    const all = loadPortfolio(db, CURRENCY, now);
    const p = loadPortfolio(db, CURRENCY, now, { group: 'bank', without: [] });
    const atBanks = bankMoves(db, p, all);
    const byParty = atBanks.filter(({ use }) => use.kind !== 'own').map((item) => ({ ...item, party: recipientOf(partyOf(sourceKindOf(all, item.booking.accountId), item.booking.note), item.booking.note) }));
    const entries = engineEntries(db);
    // The bank named it a salary once; its mails give only the name of the employer.
    const employers = new Set<string>();
    for (const entry of entries) {
      const party = all.accounts.get(entry.accountId)?.type === 'bank' ? partyOf(sourceKindOf(all, entry.accountId), entry.note) : null;
      if (party?.by === 'salary') employers.add(partyKey(party));
    }
    const byId = entriesById(db);
    const { transfers } = transactionContext(db, all);
    /** The bookings of a move between own accounts, with its other side. */
    const moved = entries.filter((entry) => transfers.has(entry.id)).map((entry) => ({ entry, others: transfers.get(entry.id)!.otherEntryIds.flatMap((id) => byId.get(id) ?? []) }));
    return { all, p, atBanks, byParty, employers, moved };
  },
  1,
);
type Facts = ReturnType<typeof factsOf>;

/** Everything the banks booked, for the shops in it. */
export function bankHistory(db: Db, now: Date): Move[] {
  return bookingsOf(db, factsOf(db, dayOf(now), runOf(db)), new Set()).moves;
}

/** Everything in the plan that no goal, no tax put aside and no answer changes. Kept like the facts, and shared: never change it. */
const booksOf = keepUntilChanged(
  [...FACT_TABLES, 'plan_cost', 'setting', 'shop_answer'],
  (db: Db, today: string, day: string, run: string) => {
    const facts = factsOf(db, day, run);
    const { all, atBanks } = facts;
    const stored = storedOf(db);
    const { accounts, account } = savingsAccount(db, all, stored);
    // The money of the savings account is in the pots; an account funds are bought from lives by itself.
    const apart = new Set(engineEntries(db).filter((entry) => all.assets.get(entry.assetId)?.kind === 'fund' && all.accounts.get(entry.accountId)?.type === 'bank').map((entry) => entry.accountId));
    if (account) apart.add(account.id);
    const { moves, salaries, checkingId } = bookingsOf(db, facts, apart);
    // Moves between it and the user's other accounts: what somebody else paid in, or was paid from it, is neither saved nor taken back.
    const others = new Set(atBanks.filter(({ use, flow }) => use.kind !== 'own' && flow.accountId === account?.id).map(({ booking }) => booking.id));
    const savingsMoves = engineEntries(db).filter((entry) => entry.accountId === account?.id && entry.assetId === CURRENCY && entry.note !== HELD_BEFORE_NOTE && (entry.kind === 'deposit' || entry.kind === 'withdrawal'))
      .map((entry) => ({ entryId: entry.id, day: entry.time.slice(0, 10), amount: Number(entry.amount) }));
    const toSavings = savingsMoves.filter((move) => !others.has(move.entryId));
    const payday = stored.payday ?? paydayOf(salaries, PAYDAY);
    const months = salaryMonths(salaries, payday, today, stored.salary !== null);
    const current = months.at(-1)!;
    const expected = expectedSalary(months, stored.salary);
    // After the grace period the previous pay is a forecast only. A manual budget still applies.
    const manualSalary = stored.salary && !salaries.some((salary) => salary.day >= stored.salary!.day) ? stored.salary.amount : null;
    const nameAt = (day: string) => months.filter((month) => month.from <= day).at(-1)?.name ?? months[0]!.name;

    const known = listCosts(db);
    const costs: Cost[] = known.filter((cost) => cost.state === 'on');
    const brokerName = all.sources.find((source) => source.kind === 'finanzeninvest')?.name ?? 'broker';
    /** Every due day of two years, with the booking that paid it: a payment some days late still belongs to its month. */
    const dues = duesOf(costs, moves, addDays(today, -DUES_BACK_DAYS), addDays(today, DUES_AHEAD_DAYS), today);
    const paying = new Set(dues.map((due) => due.paidBy));
    const unwanted = duesOf(known.filter((cost) => cost.state === 'off'), moves.filter((move) => !paying.has(move)), addDays(today, -DUES_BACK_DAYS), addDays(today, 1), today);
    // What is paid once a year is no monthly cost: open it is kept free, paid it is spent like anything else.
    const monthly = new Set(dues.flatMap(({ paidBy, cost }) => (paidBy && cost.every === 'month' ? [paidBy] : [])));

    const own = everydayAccounts(db, facts, apart, account?.id);
    const daily = dailyPurchases(moves, today);
    const suggestions = suggestionsOf(moves, new Set([...dues, ...unwanted].flatMap(({ paidBy }) => paidBy?.entryId ?? [])), known, today, regularShops(db));
    const again = chargedAgain(known.filter((cost) => cost.state === 'cancelled'), moves, today);
    return { ...facts, accounts, account, moves, salaries, checkingId, savingsMoves, toSavings, payday, months, current, expected, manualSalary, nameAt, known, costs, brokerName, dues, monthly, own, daily, suggestions, again };
  },
  1,
);

export function buildPlan(db: Db, now: Date): PlanResponse {
  const today = swissToday(now);
  const { all, p, accounts, account, moves, salaries, checkingId, savingsMoves, toSavings, payday, months, current, expected, manualSalary, nameAt, known, costs, brokerName, dues, monthly, own, daily, suggestions, again } = booksOf(db, today, dayOf(now), runOf(db));
  const stored = storedOf(db);

  // Pots
  const answers = listAnswers(db);
  // Keep the choice for undo, but set nothing aside for an ignored booking.
  for (const override of listOverrides(db)) if (override.ignored) answers.delete(override.entryId);
  const goals = listGoals(db);
  const firstDay = (goals.length > 0 && stored.potsFrom) || '9999';
  const saved = savingsMoves.filter((move) => move.day > firstDay);
  const came = [...answers.values()].flatMap(({ to, came: asked }) => (asked ? [{ to, day: asked.day, amount: asked.amount }] : []));
  const toGoals = came.flatMap(({ to, day, amount }) => (typeof to === 'object' ? [{ day, amount, goalId: to.goalId }] : []));
  const byHand = listTaxes(db);
  const taxes = [...byHand, ...came.filter(({ to }) => to === 'taxes')];
  const taken = new Map([...answers].map(([id, { to }]) => [id, to] as const).filter((item): item is [string, Exclude<PlanAnswer, 'free'>] => item[1] !== 'free'));
  const pots = potsOf({ goals, bookings: saved, balance: account ? round(balanceOn(p, account.id, today)) : 0, moves: [...listMoves(db), ...toGoals], taken, taxes, monthOf: nameAt });

  const takenOf = new Map(goals.map((goal) => [goal.id, saved.flatMap(({ entryId, day, amount }) => {
    const to = amount < 0 ? taken.get(entryId) : undefined;
    return typeof to === 'object' && to.goalId === goal.id ? [{ entryId, day, amount: -amount, other: to.other === true }] : [];
  }).reverse()]));

  const sumOf = (month: SalaryMonth): { sum: PlanMonth; overview: PlanOverview; spentOn: Move[]; asked: PlanQuestion[] } => {
    const isRunning = month === current;
    const isIn = (item: { day: string }) => item.day >= month.from && item.day < month.until;
    // An account shared with somebody is on neither side of what is left: what goes there is gone, what it pays is not seen.
    const isSeen = (move: Move) => !isRunning || !own.isShared(move.entryId);
    const inside = moves.filter((move) => isIn(move) && isSeen(move));
    // To an account that is no everyday one (funds, shared), or back: more there is paid, more back can be spent.
    const elsewhere = isRunning ? own.elsewhere.filter(isIn) : [];
    const toOthers = total(elsewhere.map((item) => -item.amount));
    // A bill from before the salary that is booked only after it was paid from what was there.
    const isLate = (due: Due) => isRunning && due.day < month.from && due.amount > 0 && (!due.paidBy || (due.cost.every === 'month' && due.paidBy.day >= month.from));
    // One of this month that was paid before the salary is off the accounts already.
    const isEarly = (due: Due) => isRunning && due.paidBy !== null && due.paidBy.day < month.from;
    const counted = dues.filter((due) => ((isIn(due) && !isEarly(due)) || isLate(due)) && (!due.paidBy || isSeen(due.paidBy)) && (due.cost.every === 'month' || !due.paidBy));
    // A large amount waits for the user to say where it goes.
    const mayAsk = (item: { entryId: string; day: string }) => !answers.has(item.entryId) && (isRunning || item.day > addDays(today, -QUESTION_DAYS));
    const asked = inside.filter((move) => move.use === 'in' && move.amount >= LARGE && mayAsk(move)).map((move) => question('came', move));
    const more = month.salary ? round(month.salary.amount - expected) : 0;
    if (more >= LARGE && expected > 0 && mayAsk(month.salary!)) asked.push({ ...question('came', { ...month.salary!, amount: more }), name: 'Salary above average' });
    const waiting = new Set(asked.map((item) => item.entryId));
    const salary = month.salary ? { amount: round(waiting.has(month.salary.entryId) ? expected : month.salary.amount), arrived: true } : { amount: isRunning ? (manualSalary ?? 0) : 0, arrived: false };
    const movedIn = toSavings.filter(isIn);
    const net = total(movedIn.map((item) => item.amount));
    // More came back from the savings account than went there: it can be spent. A finished month that needed it did not
    // get along with what came in, and its report says so.
    const wentIn = total(movedIn.map((item) => Math.max(0, item.amount)));
    const aside = total(taxes.filter(isIn).map((item) => item.amount));
    // What went there is for the taxes first.
    const forGoals = round(Math.max(0, wentIn - aside) - (wentIn - net));
    const back = isRunning ? Math.max(0, -forGoals) : 0;
    const otherIn = total([back, Math.max(0, -toOthers), ...inside.filter((move) => move.use === 'in' && !waiting.has(move.entryId)).map((move) => move.amount)]);
    const spentOn = inside.filter((move) => move.use === 'spent' && !monthly.has(move));
    const spentHere = total(spentOn.map((move) => -move.amount));
    const spent = total([spentHere, Math.max(0, toOthers)]);
    const day = isRunning ? today : addDays(month.until, -1);
    // As it was before this month's transfers: one that fills the last goal changes nothing until the next salary.
    const before = new Map([...reachedOf(pots)].map(([id, reached]) => [id, reached - (isRunning ? (pots.given(month.name).get(id) ?? 0) : 0)]));
    const planned = total([savedPerMonth(goals.filter((goal) => goal.rules[0]!.fromDay <= day), before, day), ...toGoals.filter(isIn).map((item) => item.amount)]);
    const invested = inside.filter((move) => move.use === 'invested' && !monthly.has(move));
    const [broker, crypto] = [true, false].map((toBroker) => total(invested.filter((move) => move.toBroker === toBroker).map((move) => -move.amount))) as [number, number];
    // What was planned, or more when more went to the savings account; the part put aside for taxes counts there.
    const moved = Math.max(0, forGoals);
    const forTaxes = round(net - moved);
    // Taxes put aside that did not go to the savings account yet: they lie on the everyday accounts still.
    const taxesToMove = isRunning ? Math.max(0, round(aside - wentIn)) : 0;
    // What was taken back this month is not to be moved again.
    const goalSum = round(moved + Math.max(0, planned - (isRunning ? Math.max(0, wentIn - aside) : moved)));
    // The purchases of every day, up to the day before the salary.
    const buying = isRunning ? daily.map((item) => ({ ...item, amount: item.perDay * Math.max(0, daysBetween(item.from < month.from ? month.from : item.from, month.until)) })).filter((item) => item.amount > 0) : [];
    const dailySum = buying.length > 0 ? { perDay: total(buying.map((item) => item.perDay)), amount: total(buying.map((item) => item.amount)) } : null;
    const saving = { goals: goalSum, broker, brokerName, crypto, total: total([goalSum, broker, crypto]) };
    const fixedSum = total(counted.map((due) => due.amount));
    const free = total([salary.amount, otherIn, -fixedSum, -aside, -saving.total, -spent, -(dailySum?.amount ?? 0)]);
    const daysLeft = Math.max(1, daysBetween(day, month.until));
    const old = isRunning ? own.startingBalance(month.from) : 0;
    const left = round(old + free);
    const open = counted.filter((due) => !due.paidBy);
    const investedIn = (toBroker: boolean) => invested.filter((move) => move.toBroker === toBroker).map(bookingOf);
    const salaries = month.salary ? [{ entryId: month.salary.entryId, day: month.salary.day, name: SALARY, amount: salary.amount }] : [];
    const paid: PlanPart[] = [
      { key: 'fixed', name: 'Fixed costs', amount: total(counted.filter((due) => due.paidBy).map((due) => due.amount)), entries: counted.flatMap((due) => (due.paidBy ? [{ ...bookingOf(due.paidBy), name: due.cost.name }] : [])) },
      { key: 'spent', name: 'Shops, food, cash', amount: spentHere, entries: spentOn.map(bookingOf) },
      { key: 'crypto', name: 'Crypto', amount: crypto, entries: investedIn(false) },
      { key: 'broker', name: brokerName, amount: broker, entries: investedIn(true) },
      { key: 'goals', name: 'Savings account', amount: moved, entries: [...movedIn.map((item) => ({ entryId: item.entryId, day: item.day, name: account?.name ?? '', amount: -item.amount })), ...(forTaxes > 0 ? [{ entryId: '', day, name: 'Of which taxes', amount: forTaxes }] : [])] },
      { key: 'other', name: 'Other accounts', amount: Math.max(0, toOthers), entries: elsewhere },
      { key: 'taxes', name: 'Taxes set aside', amount: round(aside - taxesToMove), entries: [...taxes.filter(isIn).map((item) => ({ entryId: '', day: item.day, name: 'Taxes', amount: -item.amount })), ...(taxesToMove > 0 ? [{ entryId: '', day, name: 'Not moved to savings yet', amount: taxesToMove }] : [])] },
    ];
    const toCome: PlanComing[] = [
      ...(dailySum ? [{ ...PLAIN, day: buying.map((item) => (item.from < today ? today : item.from)).sort()[0]!, name: 'Crypto', amount: -dailySum.amount, kind: 'daily' as const }] : []),
      ...(goalSum > moved ? [{ ...PLAIN, day: today, name: 'Savings goals', amount: -round(goalSum - moved), kind: 'goals' as const }] : []),
      ...(taxesToMove > 0 ? [{ ...PLAIN, day: today, name: 'Taxes, to savings', amount: -taxesToMove, kind: 'goals' as const }] : []),
      ...open.filter((due) => due.amount > 0 || due.isOpen).map(rowOf(today)).sort((a, b) => a.day.localeCompare(b.day)),
    ];
    return {
      sum: { from: month.from, until: month.until, daysLeft, salary, otherIn, fixed: { total: fixedSum, open: total(open.map((due) => due.amount)) }, taxes: aside, saving, spent, daily: dailySum, free, perDay: round(free / daysLeft), before: old, left, leftPerDay: round(left / daysLeft) },
      overview: { cameIn: { amount: total([salary.amount, otherIn]), entries: [...salaries, ...inside.filter((move) => move.use === 'in' && !waiting.has(move.entryId)).map(bookingOf), ...(toOthers < 0 ? elsewhere : []), ...(back > 0 ? [...movedIn.map((item) => ({ entryId: item.entryId, day: item.day, name: account?.name ?? '', amount: -item.amount })), ...(back + net > 0 ? [{ entryId: '', day, name: 'Of which taxes', amount: round(back + net) }] : [])] : [])] }, paid: paid.filter((part) => part.amount !== 0), toCome },
      spentOn,
      asked,
    };
  };
  const running = sumOf(current);

  const planCosts = costs.map((item): PlanCost => {
    // What it is now, or from its first month on.
    const cost = { ...priced(item, [today, `${item.from ?? ''}-01`].sort().at(-1)!) };
    const own = dues.filter((due) => due.cost === item);
    const [last, before] = own.flatMap((due) => (due.paidBy ? [due.paidBy] : [])).slice(-2).reverse();
    const isDearer = cost.kind === 'subscription' && last && before && -last.amount > -before.amount * DEARER && last.day > addDays(today, -DEARER_DAYS);
    const next = own.find((due) => !due.paidBy && due.day >= addDays(today, -LATE_DAYS))?.day ?? null;
    return {
      id: cost.id, kind: cost.kind, name: cost.name, amount: cost.isOpen ? null : round(last && cost.kind !== 'fixed' && last.day >= cost.setDay ? -last.amount : cost.amount), every: cost.every, asked: askedOf(item, today), from: cost.from, until: cost.until,
      next: next && next < today ? today : next,
      paid: own.some((due) => due.paidBy && due.day >= current.from && due.day < current.until),
      before: isDearer ? round(-before.amount) : null,
    };
  }).sort((a, b) => perMonth(b) - perMonth(a));

  const everyday = own.valueOn(today);
  const coming = comingOf(dues, [{ day: current.until, name: SALARY, amount: expected }, ...thirteenthOf(stored, payday, months, expected, today)], current.until, today);
  markShort([...running.overview.toCome, ...coming], everyday, today, running.sum.daily);
  const previous = months.at(-2);
  const firstMove = [moves[0]?.day, salaries[0]?.day, today].filter((day) => day !== undefined).sort()[0]!;
  const gone = known.filter((cost) => cost.state === 'cancelled' && cost.setDay >= current.from);
  const cancelled = gone.length > 0 ? { count: gone.length, amount: total(gone.map((cost) => cost.amount / STEP_MONTHS[cost.every])) } : null;
  const notes = listNotes(db);
  const withNote = (entry: PlanBooking): PlanBooking => ({ ...entry, ...noteOf(notes, entry.entryId) });
  // Every finished month, the last one first: all of them from this one computation.
  const finished = months.slice(0, -1).filter((month) => month.from >= firstMove).reverse();
  const sums = finished.map(sumOf);
  const names = new Map(categoriesOf(db).map((category) => [category.id, category.name]));
  const balanceOf = [checkingId, account?.id].flatMap((id) => (id ? [{ name: all.accounts.get(id)!.name, on: bookedBalance(db, p, id, today) }] : []));
  const reports = finished.map((month, index) => {
    const balances = balanceOf.map(({ name, on }) => ({ name, balance: on(addDays(month.until, -1)) }));
    return reportOf({ names, notes, months: sums.slice(index, index + 4), accounts: balances, cancelled: index === 0 ? cancelled : null });
  });
  return {
    ready: accounts.length > 0,
    // Without any price it is the time of the question.
    asOf: all.asOf === factsTime(all.today) ? now.toISOString() : all.asOf,
    today,
    month: running.sum,
    overview: { ...running.overview, cameIn: { ...running.overview.cameIn, entries: running.overview.cameIn.entries.map(withNote) }, paid: running.overview.paid.map((part) => ({ ...part, entries: part.entries.map(withNote) })) },
    costs: planCosts,
    suggestions,
    again,
    coming,
    everyday,
    savings: {
      account: account ? { id: account.id, assetId: CURRENCY, name: account.name, sourceKind: sourceKindOf(all, account.id)! } : null,
      balance: pots.balance,
      taxes: {
        saved: pots.taxes,
        thisYear: total(taxes.filter((item) => item.day.startsWith(today.slice(0, 4))).map((item) => item.amount)),
        entries: byHand.filter((item) => item.day.startsWith(today.slice(0, 4))),
      },
      goals: goalsOf(goals, pots, current.name, today, takenOf),
      unassigned: pots.unassigned,
    },
    questions: [...saved.filter((move) => move.amount < 0 && !answers.has(move.entryId)).map((move) => question('taken', move)), ...(previous ? sumOf(previous).asked : []), ...running.asked],
    reports,
    outlook: outlookOf(db, all, -(moves.filter((move) => move.toBroker && move.day > addDays(today, -BROKER_DAYS)).at(-1)?.amount ?? 0), today),
    settings: {
      salary: manualSalary,
      payday,
      thirteenth: stored.thirteenth,
      savingsAccountId: account?.id ?? null,
      accounts: accounts.map(({ id, name }) => ({ id, name })),
      messages: Object.fromEntries(PLAN_MESSAGE_KINDS.map((kind) => [kind, stored.messages[kind] ?? true])) as PlanSettings['messages'],
      hideAmounts: stored.hideAmounts,
    },
  };
}

/** One side of a move between two of the everyday accounts can be booked this many days after the other. */
const UNDERWAY_DAYS = 10;

/** The accounts the money of every day is on: all at banks but those `apart` and those shared with somebody. */
function everydayAccounts(db: Db, { p, all, atBanks, moved: everyMove }: Facts, apart: ReadonlySet<string>, savingsId: string | undefined) {
  const entries = entriesById(db);
  const shared = new Set([...all.accounts.values()].filter((account) => isSharedId(account.externalId)).map((account) => account.id));
  const isEveryday = (accountId: string) => all.accounts.get(accountId)?.type === 'bank' && !apart.has(accountId) && !shared.has(accountId);
  // The bookings of a move that both sides are known of.
  const moved = everyMove.filter(({ entry }) => isEveryday(entry.accountId));
  const dayOf = (entry: { time: string }) => entry.time.slice(0, 10);
  const worth = (entry: { assetId: string; amount: string; time: string }) => Number(entry.amount) * (p.price(entry.assetId, dayOf(entry)) ?? 0);
  return {
    isShared: (entryId: string) => shared.has(entries.get(entryId)?.accountId ?? ''),
    /** Money moved to an account at a bank that is neither an everyday one nor the savings account, or back. */
    elsewhere: moved.flatMap(({ entry, others }): PlanBooking[] => {
      const other = others.map((item) => all.accounts.get(item.accountId)).find((item) => item?.type === 'bank' && item.id !== savingsId && !isEveryday(item.id));
      return other ? [{ entryId: entry.id, day: dayOf(entry), name: other.name, amount: worth(entry) }] : [];
    }),
    /** A bank added mid-month brings what it already held, without earning it this month. */
    startingBalance(from: string): number {
      const openings = atBanks.filter(({ booking, flow }) => booking.note === HELD_BEFORE_NOTE && isEveryday(flow.accountId) && flow.day >= from);
      return total([this.valueOn(addDays(from, -1)), ...openings.map(({ flow }) => flow.value)]);
    },
    /** At the end of a day, in francs. What only one side has booked yet is left out: it is on the way, and would count twice. */
    valueOn(day: string): number {
      const held = p.positionsOn(day).filter((position) => isEveryday(position.accountId)).map((position) => position.value ?? 0);
      const alone = atBanks.filter(({ use, flow, booking }) => use.kind === 'own' && booking.note !== HELD_BEFORE_NOTE && isEveryday(flow.accountId) && flow.day <= day && flow.day > addDays(day, -UNDERWAY_DAYS)).map(({ flow }) => flow.value);
      // Money that arrives before it is booked as sent stands on one side only from the start (engine/replay.ts).
      const later = moved.filter(({ entry, others }) => entry.amount.startsWith('-') && dayOf(entry) <= day && others.length > 0 && others.every((other) => isEveryday(other.accountId) && dayOf(other) > day)).map(({ entry }) => worth(entry));
      return round(total(held) - total(alone) - total(later));
    },
  };
}

const perMonth = ({ every, amount }: PlanCost) => (amount ?? 0) / STEP_MONTHS[every];
const question = (kind: PlanQuestion['kind'], move: { entryId: string; day: string; amount: number; name?: string | null }): PlanQuestion => ({ entryId: move.entryId, kind, day: move.day, amount: round(Math.abs(move.amount)), name: move.name ?? null });

/** The additional salary, on its next day; not again in the month it came. */
function thirteenthOf({ thirteenth }: Stored, payday: number, months: SalaryMonth[], expected: number, today: string) {
  if (!thirteenth) return [];
  const came = months.filter(({ salary }) => salary && salary.amount >= expected + thirteenth.amount / 2).map(({ name }) => name);
  const month = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((count) => monthAfter(today.slice(0, 7), count)).find((name) => Number(name.slice(5)) === thirteenth.month && paydayIn(name, payday) >= today && !came.includes(name));
  return month ? [{ day: paydayIn(month, payday), name: '13th salary', amount: thirteenth.amount }] : [];
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const PLAIN = { costId: null, every: 'month' as const, until: null, short: false };
const bookingOf = (move: Move): PlanBooking => ({ entryId: move.entryId, day: move.day, name: move.name ?? '', amount: move.amount });

/** A charge that is not booked yet; one that is some days late can still come today. */
const rowOf = (today: string) => ({ cost, day, amount, isOpen }: Due): PlanComing => {
  const month = day.slice(0, 7);
  return { day: day < today ? today : day, name: cost.name, costId: cost.id, amount: isOpen ? null : -amount, every: cost.every, until: cost.until, kind: cost.until === month ? 'ends' : cost.from === month ? 'starts' : 'cost', short: false };
};

/** From the next salary on: the salary, and every cost once with its first charge after it, however far away within a year. */
function comingOf(dues: Due[], salaries: { day: string; name: string; amount: number }[], from: string, today: string): PlanComing[] {
  const shown = new Set<Cost>();
  const rows = dues.filter((due) => !due.paidBy && due.day >= from && due.day <= addDays(today, 366)).flatMap((due): PlanComing[] => {
    if (shown.has(due.cost)) return [];
    shown.add(due.cost);
    return [rowOf(today)(due)];
  });
  rows.push(...salaries.filter((item) => item.amount > 0).map((item) => ({ ...PLAIN, ...item, kind: 'salary' as const })));
  return rows.sort((a, b) => a.day.localeCompare(b.day) || (b.amount ?? 0) - (a.amount ?? 0));
}

/** Marks what the everyday accounts are too short for, in the order it is charged, within 30 days. */
function markShort(rows: PlanComing[], everyday: number, today: string, daily: PlanMonth['daily']): void {
  let left = everyday;
  // What is bought every day goes day by day; what is planned for a goal is moved when the user wants.
  const charges = rows.filter((row) => row.kind !== 'goals').flatMap((row) => {
    const days = row.kind === 'daily' && daily ? Math.max(1, Math.round(daily.amount / daily.perDay)) : 1;
    return Array.from({ length: days }, (_, index) => ({ row, day: addDays(row.day, index), amount: (row.amount ?? 0) / days }));
  });
  for (const { row, day, amount } of charges.sort((a, b) => a.day.localeCompare(b.day) || b.amount - a.amount)) {
    if (day > addDays(today, COMING_DAYS)) break;
    left = round(left + amount);
    if (amount < 0 && left < 0) row.short = true;
  }
}

/** Less than this off the usual is chance. */
const OFF_LEAST = 50;
const OFF_PART = 0.2;
const USUAL_MONTHS = 3;
const MOST_DIFFERENT = 3;
/** A single payment of this size stands out, unless the same is paid in other months too. */
const LARGE_PAYMENT = 200;
/** It explains the month only from this part of what came in. */
const REASON_PART = 0.08;
/** Another payment to the same shop of at least this part: one goes there regularly. */
const SAME_KIND = 0.1;

const noteOf = (notes: ReadonlyMap<string, string>, entryId: string) => (notes.has(entryId) ? { note: notes.get(entryId)! } : {});

interface ReportFacts {
  names: ReadonlyMap<string, string>;
  /** The user's own, by booking. */
  notes: ReadonlyMap<string, string>;
  /** The month, and up to three before it. */
  months: { sum: PlanMonth; spentOn: Move[] }[];
  accounts: PlanReport['accounts'];
  cancelled: PlanReport['cancelled'];
}

function reportOf({ names, notes, months, accounts, cancelled }: ReportFacts): PlanReport {
  const [{ sum, spentOn }, ...before] = months as [ReportFacts['months'][0], ...ReportFacts['months']];
  const all = months.flatMap((month) => month.spentOn);
  /** Paid once in these months: no part of what is usual. */
  const isOnce = (move: Move) => -move.amount >= LARGE_PAYMENT && !all.some((other) => other !== move && other.party === move.party && other.amount <= move.amount * SAME_KIND);
  const byCategory = (moves: Move[]) => {
    const result = new Map<string, number>();
    for (const move of moves) result.set(move.category ?? 'other', (result.get(move.category ?? 'other') ?? 0) - move.amount);
    return result;
  };
  const usual = byCategory(before.flatMap((month) => month.spentOn.filter((move) => !isOnce(move))));
  const spent = byCategory(spentOn);
  const once = spentOn.filter(isOnce).sort((a, b) => a.amount - b.amount);
  const lines = [...new Set([...spent.keys(), ...usual.keys()])].map((category) => {
    const large = once.find((move) => (move.category ?? 'other') === category);
    return {
    category,
    name: names.get(category) ?? category,
    spent: round(spent.get(category) ?? 0),
    usual: round((usual.get(category) ?? 0) / Math.max(1, before.length)),
    reason: large?.name ?? null,
    ...(large?.name ? noteOf(notes, large.entryId) : {}),
    };
  });
  const off = (line: { spent: number; usual: number }) => Math.abs(line.spent - line.usual);
  const different = before.length < USUAL_MONTHS ? [] : lines.filter((line) => off(line) >= OFF_LEAST && off(line) > line.usual * OFF_PART).sort((a, b) => off(b) - off(a)).slice(0, MOST_DIFFERENT);
  const others = lines.filter((line) => !different.includes(line));
  const cause = once.find((move) => -move.amount >= (sum.salary.amount + sum.otherIn) * REASON_PART);
  return {
    from: sum.from,
    to: addDays(sum.until, -1),
    result: sum.free,
    cameIn: total([sum.salary.amount, sum.otherIn]),
    fixed: sum.fixed.total,
    saved: total([sum.taxes, sum.saving.total]),
    spent: sum.spent,
    reason: cause?.name ? { name: cause.name, amount: round(-cause.amount), without: round(sum.free - cause.amount), ...noteOf(notes, cause.entryId) } : null,
    different,
    rest: { spent: total(others.map((line) => line.spent)), usual: total(others.map((line) => line.usual)) },
    accounts,
    cancelled,
  };
}

/** The balance of an account as the bank had booked it at the end of a day: a card payment is booked a day or more later. */
function bookedBalance(db: Db, p: Portfolio, accountId: string, today: string): (day: string) => number {
  const isRaiffeisen = sourceKindOf(p, accountId) === 'raiffeisen';
  const booked = engineEntries(db).filter((entry) => entry.accountId === accountId && entry.assetId === CURRENCY).map((entry) => ({ day: isRaiffeisen && entry.externalId !== START_ID ? dayOfId(entry.externalId) : entry.time.slice(0, 10), amount: Number(entry.amount) }));
  const now = balanceOn(p, accountId, today);
  return (day) => round(now - booked.reduce((sum, entry) => (entry.day > day ? sum + entry.amount : sum), 0));
}

/** What was bought this long ago still is every month. */
const BUYING_DAYS = 35;
function outlookOf(db: Db, all: Portfolio, toBroker: number, today: string): PlanOutlook[] {
  const isFund = (assetId: string) => ['fund', 'stock'].includes(all.assets.get(assetId)?.kind ?? '');
  const values = new Map<string, Map<string, number>>();
  const costs = new Map<string, number>();
  for (const { accountId, assetId, value, cost } of all.positionsOn(all.today)) {
    const sourceId = all.accounts.get(accountId)?.sourceId;
    if (!sourceId || !isFund(assetId) || value === null || value < 1) continue;
    const held = values.get(sourceId) ?? new Map<string, number>();
    values.set(sourceId, held.set(assetId, (held.get(assetId) ?? 0) + value));
    costs.set(sourceId, (costs.get(sourceId) ?? 0) + cost);
  }
  // At a bank the purchase and its money are one booking.
  const since = addDays(today, -BUYING_DAYS);
  const recent = engineEntries(db).filter((entry) => entry.kind === 'trade' && entry.time.slice(0, 10) > since && all.accounts.get(entry.accountId)?.type === 'bank');
  // Of every fund the last purchase: two can lie within these days.
  const last = new Map(recent.filter((entry) => isFund(entry.assetId) && !entry.amount.startsWith('-')).sort((a, b) => a.time.localeCompare(b.time)).map((entry) => [entry.assetId, entry.groupId]));
  const bought = new Set(last.values());
  return all.sources.flatMap((source): PlanOutlook[] => {
    const held = [...(values.get(source.id) ?? [])].sort((a, b) => b[1] - a[1]);
    if (held.length === 0) return [];
    const paid = total(recent.filter((entry) => bought.has(entry.groupId) && entry.assetId === CURRENCY && all.accounts.get(entry.accountId)!.sourceId === source.id).map((entry) => -Number(entry.amount)));
    return [{ name: source.name, sourceId: source.id, sourceKind: source.kind, holdings: [...new Set(held.map(([assetId]) => all.assets.get(assetId)!).sort((a, b) => a.kind.localeCompare(b.kind)).map((asset) => (asset.kind === 'stock' ? 'Shares' : asset.name)))], now: total(held.map(([, value]) => value)), paidIn: round(costs.get(source.id) ?? 0), perMonth: source.kind === 'finanzeninvest' ? round(toBroker) : paid }];
  }).sort((a, b) => b.now - a.now);
}
