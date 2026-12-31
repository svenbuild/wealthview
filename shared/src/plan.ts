// The plan (page "Plan"): what is free until the next salary, fixed costs, pots on the savings account, what is coming.
// Everything in CHF: a budget is made in the money the salary comes in. Days are Swiss days (YYYY-MM-DD).
import type { SpendingCategory } from './api';
import type { SourceKind } from './model';

/** What the salary month from one salary to the next leaves. `free` is salary + otherIn - fixed - taxes - saving - spent - daily. */
export interface PlanMonth {
  /** Day the salary came, or was expected. */
  from: string;
  /** Day the next salary is expected; not part of the month. */
  until: string;
  /** From today to the day before `until`, at least 1. */
  daysLeft: number;
  /** `arrived` false: the expected one, not here yet. */
  salary: { amount: number; arrived: boolean };
  /** What else came in: from friends, and a large amount only once the user said that it is free. */
  otherIn: number;
  /** `open`: the part not charged yet. */
  fixed: { total: number; open: number };
  /** Put aside by hand in this month. */
  taxes: number;
  /** goals: the amounts per goal, as the user entered them, or what went to the savings account when that is more. Bookings of this month: broker (sent there, or charged by its savings plans) and crypto (everything else that was invested). */
  saving: { total: number; goals: number; broker: number; brokerName: string; crypto: number };
  /** With what went to other own accounts at banks that are no everyday ones (funds, shared), in the running month. */
  spent: number;
  /** Coins bought every day for the same amount go on until the next salary: what is still to be charged. */
  daily: { perDay: number; amount: number } | null;
  free: number;
  /** free / daysLeft. */
  perDay: number;
  /** What was on the everyday accounts just before the salary (as in `everyday`). Only of the running month, else 0. */
  before: number;
  /** before + free: what is really left on them until the next salary. */
  left: number;
  /** left / daysLeft. */
  leftPerDay: number;
}

/** One kind of what is paid already, with the bookings behind it. */
export interface PlanPart {
  key: 'fixed' | 'spent' | 'crypto' | 'broker' | 'goals' | 'taxes' | 'other';
  name: string;
  amount: number;
  entries: PlanBooking[];
}
/** Signed as the bank booked it. */
export interface PlanBooking {
  entryId: string;
  day: string;
  name: string;
  amount: number;
  /** What the user wrote about it. */
  note?: string;
}
/** The running month at a glance: cameIn = the paid parts + what is to come + month.free. With month.before on both sides it is what lies on the accounts. Every payment is in one of them. */
export interface PlanOverview {
  cameIn: { amount: number; entries: PlanBooking[] };
  paid: PlanPart[];
  /** Oldest first. */
  toCome: PlanComing[];
}

export type PlanCostKind = 'fixed' | 'subscription';
export type PlanEvery = 'month' | 'halfyear' | 'year';

export interface PlanCost {
  id: string;
  kind: PlanCostKind;
  name: string;
  /** What is charged each time; null: the user does not know it yet, so it is missing in every sum. */
  amount: number | null;
  every: PlanEvery;
  /** It has another amount every calendar year: the one the user is asked for (from November on that of the next year). Null: one amount for good. */
  asked: { year: number; amount: number | null } | null;
  /** Next day it is charged; null: it has ended. */
  next: string | null;
  /** The last month it is charged (YYYY-MM). */
  until: string | null;
  /** The first month it is charged (YYYY-MM), for one that has not begun. */
  from: string | null;
  /** Charged in this salary month already. */
  paid: boolean;
  /** Of a subscription: the price before, when it became dearer in the last 60 days. */
  before: number | null;
}

/** A payment that repeats, found in the bookings and not confirmed yet. */
export interface PlanSuggestion {
  id: string;
  /** new: paid once so far. unsure: not every month, or by chance. These two come last. */
  note: 'new' | 'unsure' | null;
  /** Who it goes to, as the server knows it. */
  party: string;
  kind: 'fixed' | 'subscription';
  name: string;
  amount: number;
  every: PlanEvery;
  next: string;
}

export interface PlanComing {
  day: string;
  name: string;
  /** The cost it is of; null: a salary. */
  costId: string | null;
  /** Signed: a charge is negative, the salary positive. Null: a cost whose amount is not known yet. */
  amount: number | null;
  every: PlanEvery;
  /** The last month it is charged (YYYY-MM). */
  until: string | null;
  /**
   * cost: charged on that day; daily: `amount` is all of it, from `day` on; goals: what is planned and not moved yet; salary; ends: the last charge of a cost; starts: the first one.
   */
  kind: 'cost' | 'daily' | 'goals' | 'salary' | 'ends' | 'starts';
  /** The user's everyday accounts together would be below zero after it. */
  short: boolean;
}

export interface PlanGoal {
  id: string;
  name: string;
  target: number;
  /** Put into it every month. 0: only what is left over (the main goal). */
  perMonth: number;
  /** In the pot now. */
  saved: number;
  /** Taken out of it for its purpose: reached is saved + used. 0 with `refill`. */
  used: number;
  /** Has to be filled up again after use (the emergency fund). */
  refill: boolean;
  /** What was taken out of it, the last one first; `other`: for something else. */
  taken: { entryId: string; day: string; amount: number; other: boolean }[];
  /** The one that gets the rest. Exactly one, as soon as there is any. */
  main: boolean;
  /** Month it is full at `perMonth` (YYYY-MM); null: full already, or not known. */
  doneIn: string | null;
}

/** `taxes` and the pots together are exactly `balance`. Without goals everything is `unassigned`. */
export interface PlanSavings {
  account: { id: string; assetId: string; name: string; sourceKind: string } | null;
  balance: number;
  taxes: {
    /** On the savings account now. */
    saved: number;
    /** Put aside in this calendar year. */
    thisYear: number;
    entries: { id: string; day: string; amount: number }[];
  };
  goals: PlanGoal[];
  unassigned: number;
}

/** taken: money left the savings account; came: a large amount came in (also what a salary is above the usual). */
export interface PlanQuestion {
  entryId: string;
  kind: 'taken' | 'came';
  day: string;
  /** Positive. */
  amount: number;
  /** Who it came from; null for money taken. */
  name: string | null;
}

/** A finished salary month. `result` is came in - fixed costs - saved - spent; the words are those of the running month. */
export interface PlanReport {
  from: string;
  /** Last day. */
  to: string;
  result: number;
  cameIn: number;
  fixed: number;
  /** Put into pots and taxes, to the broker and into crypto. */
  saved: number;
  spent: number;
  /** One large payment that does not come every month; `without`: the result if it had not been. Null: nothing stands out. */
  reason: { name: string; amount: number; without: number; note?: string } | null;
  /** The categories furthest above or below the three months before, at most three; one-time payments are in no "usual". */
  different: { category: string; name: string; spent: number; usual: number; reason: string | null; note?: string }[];
  /** Everything else that was spent. */
  rest: { spent: number; usual: number };
  /** As the bank had booked it on the last day: the account of the salary, and the savings account. */
  accounts: { name: string; balance: number }[];
  /** What the user has cancelled since: so much less a month from now on. */
  cancelled: { count: number; amount: number } | null;
}

/** Funds and shares of one provider (no coins), and what goes into them every month. */
export interface PlanOutlook {
  name: string;
  sourceId: string;
  sourceKind: SourceKind;
  /** The names of the funds, the largest first; shares are only "Shares". */
  holdings: string[];
  now: number;
  /** What was paid for what is held now (as on Investments). */
  paidIn: number;
  perMonth: number;
}

export const PLAN_MESSAGE_KINDS = ['salary', 'report', 'taken', 'came', 'tight', 'over', 'subscription', 'goal', 'bank', 'shop'] as const;
export type PlanMessageKind = (typeof PLAN_MESSAGE_KINDS)[number];

export interface PlanSettings {
  /** Expected net salary; null: the last one that came. */
  salary: number | null;
  /** Day of the month it comes; on a weekend the next working day. */
  payday: number;
  /** An additional salary once a year; `month` 1 to 12. */
  thirteenth: { amount: number; month: number } | null;
  savingsAccountId: string | null;
  /** The bank accounts that can be the savings account. */
  accounts: { id: string; name: string }[];
  /** Which messages the phone shows. */
  messages: Record<PlanMessageKind, boolean>;
  /** Messages without amounts on the lock screen. */
  hideAmounts: boolean;
}

export interface PlanResponse {
  /** False without a bank account: nothing to plan with. */
  ready: boolean;
  asOf: string;
  today: string;
  month: PlanMonth;
  overview: PlanOverview;
  /** Confirmed ones, the dearest first. */
  costs: PlanCost[];
  suggestions: PlanSuggestion[];
  /** What was charged in the last two weeks although the user cancelled it. */
  again: { id: string; name: string; day: string; amount: number }[];
  /** From the next salary on, oldest first: the salary, and every cost once with its first charge after it, within a year. */
  coming: PlanComing[];
  /** What is on the everyday accounts: all at banks but the savings account, those funds are bought from and those shared with somebody. Money on its way between them counts once. */
  everyday: number;
  savings: PlanSavings;
  questions: PlanQuestion[];
  /** Every finished month there are bookings of, the last one first. */
  reports: PlanReport[];
  /** Largest first. */
  outlook: PlanOutlook[];
  settings: PlanSettings;
}

/**
 * `party` only for one taken from a suggestion. `state`: on (default); off: not a fixed cost, do not suggest it again;
 * cancelled: neither, and say so when it is charged again.
 */
export interface PlanCostInput {
  party?: string | null;
  kind: 'fixed' | 'subscription';
  name: string;
  amount: number | null;
  every: PlanEvery;
  /** Another amount every calendar year; `amount` is then the one of `asked`. */
  newEveryYear?: boolean;
  /** Next day it is charged. */
  next: string;
  until?: string | null;
  from?: string | null;
  state?: PlanCostState;
}

export interface PlanGoalInput {
  name: string;
  target: number;
  perMonth: number;
  /** What is in the pot now: the difference comes from the main goal, or goes to it. Not for the main goal itself. */
  saved?: number;
  main?: boolean;
  /** Not given: as it is. */
  refill?: boolean;
}

export type PlanCostState = 'on' | 'off' | 'cancelled';

/** Where money goes to or came from: a goal, the taxes, or neither (`free`: only for money that came). */
export type PlanAnswer = { goalId: string; other?: boolean } | 'taxes' | 'free';

export type PlanSettingsInput = Partial<Pick<PlanSettings, 'salary' | 'payday' | 'thirteenth' | 'savingsAccountId' | 'messages' | 'hideAmounts'>>;

export interface PlanMessage {
  /** Grows with every message: the phone asks for those after the last one it has shown. */
  id: number;
  kind: PlanMessageKind;
  title: string;
  text: string;
  /** Without any amount, for the lock screen; the same as `title` when that has none. */
  hiddenTitle: string;
  /** Page of the app a tap opens. */
  path: string;
  /** Answers to a question that can be given in the message (at most 3): PUT planAnswer with `entryId` and `to`. */
  answers: (PlanMessageAnswer | PlanMessageCall)[];
}
export interface PlanMessageAnswer {
  entryId: string;
  label: string;
  to: PlanAnswer;
}
/** Any other button (app 1.0.40 and up): PUT `body` to `path` (below /api/plan/). `input`: a field to type in opens, its text goes into that field of the body. */
export interface PlanMessageCall {
  label: string;
  path: string;
  body: Record<string, unknown>;
  input?: string;
}

/** A shop in "Other" that neither the rules nor the user have sorted, by its last payment. */
export interface UnknownShop {
  entryId: string;
  name: string;
  day: string;
  /** Paid there in the last three months. */
  amount: number;
  /** What the user wrote; it is not sorted yet. */
  text: string | null;
}
export interface UnknownShopsResponse {
  shops: UnknownShop[];
  categories: SpendingCategory[];
  /** As in SpendingCategoriesResponse. */
  words: boolean;
}
/** One of them: a category picked, or words for the AI. */
export interface ShopAnswerRequest {
  category?: string;
  text?: string;
}
/** `category` null: kept, and sorted as soon as the AI can be reached. */
export interface ShopAnswerResponse {
  name: string;
  category: SpendingCategory | null;
  /** Why the AI did not answer, when it is for the user to mend (key, credit, model). */
  problem?: string;
}

/** `last`: to be sent as `after` next time. Without `after` there are no messages: a new phone starts from now. */
export interface PlanMessagesResponse {
  messages: PlanMessage[];
  last: number;
  hideAmounts: boolean;
}

/** The plan for another service of the user's own server (WV_PLAN_FEED_KEY_FILE). Amounts in CHF. */
export interface PlanFeedResponse {
  asOf: string;
  salary: { perMonth: number; last: { day: string; amount: number } | null; next: string; thirteenth: { amount: number; month: number } | null };
  fixedCosts: { id: string; name: string; kind: 'fixed' | 'subscription'; amount: number | null; every: PlanEvery; next: string | null; from: string | null; until: string | null }[];
  taxes: { saved: number; thisYear: number };
  /** used: taken out for the goal's purpose already; it is not in `saved`, but reached is both together. */
  goals: { id: string; name: string; target: number; perMonth: number; saved: number; used: number; main: boolean }[];
  /** Balance of the savings account: taxes and pots together, plus `unassigned` while there are no goals. */
  savings: { balance: number; unassigned: number };
  /** Money taken from the savings account that the user has not said a goal for; it counts on the main goal until then. */
  openQuestions: { entryId: string; day: string; amount: number }[];
}
