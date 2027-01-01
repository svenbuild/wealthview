// The messages of the phone app: made when it asks, from the plan as it is then. Each is made once (its key).
import { addDays, utcToSwiss, type PlanAnswer, type PlanGoal, type PlanMessage, type PlanMessageKind, type PlanResponse, type SpendingCategory } from '@wealthview/shared';
import type { Db } from '../db/db';
import { addMessage, messageKeys } from '../db/repo/plan';
import { monthAfter } from './months';

/** Bank accesses that end: name, day, and the source. */
export interface BankAccess {
  sourceId: string;
  name: string;
  until: string;
}

type Draft = Omit<PlanMessage, 'id' | 'path' | 'answers'> & Partial<Pick<PlanMessage, 'path' | 'answers'>> & { key: string; /** Told in the same message. */ also?: string[] };

/** The shops a message can be about. */
export interface ShopNews {
  /** Paid for the first time in the last two weeks. */
  unknown: { party: string; entryId: string; name: string; amount: number }[];
  /** What the AI made of the user's words. */
  sorted: { party: string; entryId: string | null; name: string; category: SpendingCategory }[];
  /** What a new one probably is. */
  likely: SpendingCategory[];
  /** Words can be answered too: an AI is set up. */
  words: boolean;
}
const NO_SHOPS: ShopNews = { unknown: [], sorted: [], likely: [], words: false };

/** News are news for some days only: afterwards nobody wants them. */
const FRESH_DAYS = 4;
const QUESTION_DAYS = 14;
const TIGHT_DAYS = 5;
const ACCESS_DAYS = 14;
/** Nobody is woken up. */
const FROM_HOUR = 8;
const TO_HOUR = 21;
/** Android shows no more buttons. */
const MOST_ANSWERS = 3;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dayText = (day: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
const money = (value: number) => {
  const text = Number.isInteger(value) || Math.abs(value) >= 100 ? String(Math.round(Math.abs(value))) : Math.abs(value).toFixed(2);
  return `${value < 0 ? '-' : ''}${text.replace(/\B(?=(\d{3})+(?!\d))/g, "'")}`;
};

function answersFor(entryId: string, goals: PlanGoal[], last: Extract<PlanAnswer, string>[]): PlanMessage['answers'] {
  const words = { taxes: 'Taxes', free: 'Free' };
  const own = last.slice(0, Math.max(0, MOST_ANSWERS - 1));
  const picked = [...goals].sort((a, b) => Number(b.main) - Number(a.main)).slice(0, MOST_ANSWERS - own.length);
  return [...picked.map((goal) => ({ entryId, label: goal.name, to: { goalId: goal.id } })), ...own.map((to) => ({ entryId, label: words[to], to }))];
}
/** Taken money: used for a goal; for something else it is missing in the main one. All answers are on the page. */
function takenFor(entryId: string, goals: PlanGoal[]): PlanMessage['answers'] {
  const main = goals.find((goal) => goal.main);
  const something = main ? [{ entryId, label: 'Something else', to: { goalId: main.id, other: true } }] : [];
  return [...answersFor(entryId, goals, []), ...something, { entryId, label: 'Taxes', to: 'taxes' as const }].slice(0, MOST_ANSWERS);
}

const shopPath = (entryId: string) => `/money?shop=${encodeURIComponent(entryId)}`;

/** All there could be now, the most urgent first. */
export function draftsOf(plan: PlanResponse, access: BankAccess[], shops: ShopNews = NO_SHOPS): Draft[] {
  const { today, month, savings } = plan;
  const report = plan.reports[0];
  const drafts: Draft[] = [];
  const add = (kind: PlanMessageKind, key: string, title: string, hiddenTitle: string, text: string, more: Pick<Draft, 'path' | 'answers' | 'also'> = {}) => drafts.push({ kind, key: `${kind}:${key}`, title, hiddenTitle, text, ...more });
  const isFresh = (day: string, days = FRESH_DAYS) => day <= today && day > addDays(today, -days);

  // Only the first: whatever follows it is short too. Once per bill and salary month, also when it stays open.
  // Coins bought every day are no bill.
  for (const item of [...plan.overview.toCome, ...plan.coming].filter(({ short, kind }) => short && kind !== 'daily').slice(0, 1)) {
    if (item.day <= addDays(today, TIGHT_DAYS)) add('tight', `${month.from}:${item.name}`, 'Money is running low', 'Money is running low', `${item.name}: ${money(-(item.amount ?? 0))} on ${dayText(item.day)}, your accounts hold ${money(plan.everyday)}`);
  }
  for (const { entryId, kind, day, amount } of plan.questions) {
    if (!isFresh(day, QUESTION_DAYS)) continue;
    const path = `/plan?ask=${encodeURIComponent(entryId)}`;
    if (kind === 'taken') add('taken', entryId, `${money(amount)} withdrawn from savings`, 'Withdrawn from savings', 'For which goal?', { path, answers: takenFor(entryId, savings.goals) });
    else add('came', entryId, `${money(amount)} received`, 'Money received', 'For a goal, taxes or free to spend?', { path, answers: answersFor(entryId, savings.goals, ['taxes', 'free']) });
  }
  if (month.salary.arrived && isFresh(month.from)) add('salary', month.from, 'Salary received', 'Salary received', `Left until ${dayText(month.until)}: ${money(Math.trunc(month.leftPerDay))} a day`);
  if (month.left <= -1) add('over', month.from, `${money(-month.left)} short until ${dayText(month.until)}`, 'Short until payday', 'Including everything still to come');
  for (const goal of savings.goals) {
    const main = savings.goals.find((item) => item.main);
    if (goal.target > 0 && goal.saved + goal.used >= goal.target) add('goal', `${goal.id}:${goal.target}`, `${goal.name} is full`, 'A goal is full', goal.perMonth > 0 && main && main !== goal ? `${money(goal.perMonth)} a month now goes to ${main.name}` : `${money(goal.target)} reached`);
  }
  if (report && today > month.from && isFresh(month.from, FRESH_DAYS + 1)) {
    const { result, reason } = report;
    const left = (value: number, words: [string, string]) => (value < 0 ? `${money(-value)} ${words[1]}` : `${money(value)} ${words[0]}`);
    add('report', report.from, left(result, ['left over last month', 'spent more than came in']), 'Last month', reason ? `Mostly due to ${reason.name}, ${money(reason.amount)}. Without it ${left(reason.without, ['would have been left', 'overspent'])}.` : 'Tap to see the month', { path: '/plan?report=1' });
  }
  for (const cost of plan.costs) if (cost.before !== null && cost.kind === 'subscription') add('subscription', `${cost.id}:${cost.amount}`, `${cost.name} got more expensive`, 'A subscription got more expensive', `${money(cost.amount ?? 0)} instead of ${money(cost.before)}`);
  // In November the amounts of the next year are known.
  const nextYear = Number(monthAfter(today.slice(0, 7), 2).slice(0, 4));
  for (const { id, name, asked, until } of plan.costs) if (asked?.year === nextYear && asked.amount === null && nextYear > Number(today.slice(0, 4)) && (until === null || until >= `${nextYear}`)) add('subscription', `asked:${id}:${nextYear}`, `${name} ${nextYear}`, 'A new amount', 'What\'s the new amount? Tap to enter it.');
  for (const item of plan.again) add('subscription', `again:${item.id}`, `${item.name} was charged again`, 'Charged despite cancellation', `${money(item.amount)} on ${dayText(item.day)}, even though it's canceled`);
  for (const item of plan.suggestions) if (item.note === 'new' && !shops.sorted.some((shop) => shop.party === item.party)) add('subscription', item.id, `New subscription: ${item.name}`, 'New subscription', `${money(item.amount)} a ${item.every}`);
  for (const { party, entryId, name, category } of shops.sorted) add('shop', `sorted:${party}`, `${name}: ${category.name}`, 'A shop was sorted', 'Applies to all payments there. Tap to change it.', { path: entryId ? `/transactions?category=${encodeURIComponent(category.id)}&entry=${encodeURIComponent(entryId)}` : '/money' });
  const [first, ...others] = shops.unknown;
  if (first && others.length === 0) {
    const path = `/api/plan/shops/${encodeURIComponent(first.entryId)}`;
    const answers = [...shops.likely.slice(0, shops.words ? MOST_ANSWERS - 1 : MOST_ANSWERS).map((item) => ({ label: item.name, path, body: { category: item.id } })), ...(shops.words ? [{ label: 'Write', path, body: {}, input: 'text' as const }] : [])];
    add('shop', first.party, `New: ${first.name}, ${money(first.amount)}`, 'A new shop', 'What is it?', { path: shopPath(first.entryId), answers });
  } else if (first) {
    add('shop', first.party, `${shops.unknown.length} new shops`, 'New shops', `What are ${shops.unknown.map((shop) => shop.name).join(', ')}?`, { path: '/money?shop=', also: others.map((shop) => `shop:${shop.party}`) });
  }
  for (const { sourceId, name, until } of access) if (until <= addDays(today, ACCESS_DAYS)) add('bank', `${sourceId}:${until}`, `${name}: access expires on ${dayText(until)}`, 'Bank access expiring', 'Renew it under Sources', { path: '/sources' });
  return drafts;
}

/**
 * Keeps the messages that are new. One a day, in the daytime; that it gets tight never waits. The first time everything
 * there is counts as known: nobody wants ten messages about old news.
 */
export function makeMessages(db: Db, plan: PlanResponse, access: BankAccess[], now: Date, shops: ShopNews = NO_SHOPS): void {
  const known = messageKeys(db);
  const keys = new Set(known.map((item) => item.key));
  // Never asked twice.
  const drafts = draftsOf(plan, access, { ...shops, unknown: shops.unknown.filter((shop) => !keys.has(`shop:${shop.party}`)) });
  if (known.length === 0) {
    addMessage(db, 'start', plan.today, null);
    for (const { key, also = [] } of drafts) for (const item of [key, ...also]) addMessage(db, item, plan.today, null);
    return;
  }
  const hour = Number(utcToSwiss(now.getTime()).slice(11, 13));
  if (hour < FROM_HOUR || hour >= TO_HOUR) return;
  // What the user just answered is confirmed at once.
  const isExtra = (key: string) => key.startsWith('tight:') || key.startsWith('shop:sorted:');
  let isTold = known.some((item) => item.shown === 1 && item.day === plan.today && !isExtra(item.key));
  for (const { key, also = [], ...draft } of drafts) {
    if (keys.has(key) || !plan.settings.messages[draft.kind] || (isTold && !isExtra(key))) continue;
    addMessage(db, key, plan.today, { path: '/plan', answers: [], ...draft });
    for (const other of also) addMessage(db, other, plan.today, null);
    if (!isExtra(key)) isTold = true;
  }
}

