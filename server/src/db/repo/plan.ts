// Repo for the tables of the page "Plan" (0114_plan.sql).
import { newId, type PlanAnswer, type PlanCostInput, type PlanCostState, type PlanEvery, type PlanMessage } from '@wealthview/shared';
import type { Cost } from '../../plan/costs';
import type { GoalRow, GoalRule } from '../../plan/pots';
import type { Db } from '../db';

interface CostRow {
  id: string;
  party: string | null;
  kind: 'fixed' | 'subscription';
  name: string;
  amount: number | null;
  every: PlanEvery;
  next_day: string;
  from_month: string | null;
  until_month: string | null;
  state: PlanCostState;
  set_day: string;
  year_amounts: string | null;
}

export function listCosts(db: Db): (Cost & { state: PlanCostState })[] {
  const rows = db.prepare('SELECT * FROM plan_cost ORDER BY rowid').all() as CostRow[];
  return rows.map(({ next_day, from_month, until_month, set_day, amount, year_amounts, ...row }) => ({ ...row, amount: amount ?? 0, isOpen: amount === null, years: year_amounts === null ? null : (JSON.parse(year_amounts) as Record<string, number>), setDay: set_day, nextDay: next_day, from: from_month, until: until_month }));
}

const costValues = (cost: PlanCostInput, years: Cost['years']) => [cost.party ?? null, cost.kind, cost.name, cost.amount, cost.every, cost.next, cost.from ?? null, cost.until ?? null, cost.state ?? 'on', years ? JSON.stringify(years) : null];

/** Returns its id. */
export function addCost(db: Db, cost: PlanCostInput, today: string, years: Cost['years'] = null): string {
  const id = newId();
  db.prepare('INSERT INTO plan_cost (id, party, kind, name, amount, every, next_day, from_month, until_month, state, year_amounts, set_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, ...costValues(cost, years), today);
  return id;
}

export function updateCost(db: Db, id: string, cost: PlanCostInput, today: string, years: Cost['years'] = null): void {
  db.prepare('UPDATE plan_cost SET party = ?, kind = ?, name = ?, amount = ?, every = ?, next_day = ?, from_month = ?, until_month = ?, state = ?, year_amounts = ?, set_day = ? WHERE id = ?').run(...costValues(cost, years), today, id);
}

/** One from the bookings is kept as unwanted, or it would be suggested again; one marked as cancelled by mistake goes, and is. */
export function removeCost(db: Db, id: string): void {
  if (db.prepare("DELETE FROM plan_cost WHERE id = ? AND state = 'cancelled'").run(id).changes > 0) return;
  db.prepare("UPDATE plan_cost SET state = 'off' WHERE id = ? AND party IS NOT NULL").run(id);
  db.prepare('DELETE FROM plan_cost WHERE id = ? AND party IS NULL').run(id);
}

export function listGoals(db: Db): GoalRow[] {
  const rules = db.prepare('SELECT goal_id AS goalId, from_day AS fromDay, target, per_month AS perMonth FROM plan_goal_rule ORDER BY from_day').all() as (GoalRule & { goalId: string })[];
  const goals = db.prepare('SELECT id, name, main, refill FROM plan_goal ORDER BY rowid').all() as { id: string; name: string; main: number; refill: number }[];
  return goals.map(({ id, name, main, refill }) => ({ id, name, main: main === 1, refill: refill === 1, rules: rules.filter((rule) => rule.goalId === id).map(({ fromDay, target, perMonth }) => ({ fromDay, target, perMonth })) }));
}

export function saveGoal(db: Db, goal: Omit<GoalRow, 'rules'>, rule: GoalRule): void {
  if (goal.main) db.prepare('UPDATE plan_goal SET main = 0').run();
  db.prepare('INSERT INTO plan_goal (id, name, main, refill) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, main = excluded.main, refill = excluded.refill').run(goal.id, goal.name, goal.main ? 1 : 0, goal.refill ? 1 : 0);
  db.prepare('INSERT INTO plan_goal_rule (goal_id, from_day, target, per_month) VALUES (?, ?, ?, ?) ON CONFLICT (goal_id, from_day) DO UPDATE SET target = excluded.target, per_month = excluded.per_month').run(goal.id, rule.fromDay, rule.target, rule.perMonth);
}

/** What was taken out of it is missing in the main goal from now on, as what is in it goes there; it was not used for that one. */
export function deleteGoal(db: Db, id: string): void {
  db.prepare("UPDATE plan_answer SET choice = CASE WHEN came_day IS NULL THEN 'other' ELSE choice END, goal_id = (SELECT id FROM plan_goal WHERE main = 1 AND id <> ?) WHERE goal_id = ? AND EXISTS (SELECT 1 FROM plan_goal WHERE main = 1 AND id <> ?)").run(id, id, id);
  db.prepare('DELETE FROM plan_goal WHERE id = ?').run(id);
}

export const listMoves = (db: Db) => db.prepare('SELECT goal_id AS goalId, day, amount FROM plan_move ORDER BY day, rowid').all() as { goalId: string; day: string; amount: number }[];
export const addMove = (db: Db, goalId: string, day: string, amount: number) => void db.prepare('INSERT INTO plan_move (id, goal_id, day, amount) VALUES (?, ?, ?, ?)').run(newId(), goalId, day, amount);

export const listTaxes = (db: Db) => db.prepare('SELECT id, day, amount FROM plan_tax ORDER BY day, rowid').all() as { id: string; day: string; amount: number }[];
export const addTaxes = (db: Db, day: string, amount: number) => void db.prepare('INSERT INTO plan_tax (id, day, amount) VALUES (?, ?, ?)').run(newId(), day, amount);
export const deleteTaxes = (db: Db, id: string) => db.prepare('DELETE FROM plan_tax WHERE id = ?').run(id).changes > 0;

interface Answer {
  to: PlanAnswer;
  /** Of money that came: what was asked about. */
  came: { day: string; amount: number } | null;
}

export function listAnswers(db: Db): Map<string, Answer> {
  const rows = db.prepare('SELECT entry_id AS entryId, choice, goal_id AS goalId, came_day AS day, came_amount AS amount FROM plan_answer').all() as { entryId: string; choice: 'goal' | 'other' | 'taxes' | 'free'; goalId: string | null; day: string | null; amount: number | null }[];
  return new Map(rows.map(({ entryId, choice, goalId, day, amount }) => [entryId, { to: choice === 'goal' ? { goalId: goalId! } : choice === 'other' ? { goalId: goalId!, other: true } : choice, came: day !== null && amount !== null ? { day, amount } : null }]));
}

export function setAnswer(db: Db, entryId: string, to: PlanAnswer | null, came: Answer['came']): void {
  db.prepare('DELETE FROM plan_answer WHERE entry_id = ?').run(entryId);
  if (to !== null) db.prepare('INSERT INTO plan_answer (entry_id, choice, goal_id, came_day, came_amount) VALUES (?, ?, ?, ?, ?)').run(entryId, typeof to === 'string' ? to : to.other ? 'other' : 'goal', typeof to === 'string' ? null : to.goalId, came?.day ?? null, came?.amount ?? null);
}

/** Null content: known when the messages began, never shown. */
export const addMessage = (db: Db, key: string, day: string, content: Omit<PlanMessage, 'id'> | null) => void db.prepare('INSERT INTO plan_message (key, day, content_json) VALUES (?, ?, ?)').run(key, day, JSON.stringify(content));
export const messageKeys = (db: Db) => db.prepare('SELECT key, day, content_json <> \'null\' AS shown FROM plan_message').all() as { key: string; day: string; shown: number }[];
export const lastMessageId = (db: Db) => (db.prepare('SELECT max(id) FROM plan_message').pluck().get() as number | null) ?? 0;
export function messagesAfter(db: Db, id: number): PlanMessage[] {
  const rows = db.prepare("SELECT id, content_json AS content FROM plan_message WHERE id > ? AND content_json <> 'null' ORDER BY id").all(id) as { id: number; content: string }[];
  return rows.map((row) => ({ id: row.id, ...(JSON.parse(row.content) as Omit<PlanMessage, 'id'>) }));
}
