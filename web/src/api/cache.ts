// The last answers of the display pages' GET requests, in memory only, so a page opened again shows its numbers at
// once while useApi asks the server for fresh ones. Any change sent to the server (every non-GET request) and every
// 401 empties it, so an answer from before a change is never shown; an answer of a request that was already running
// then is not kept either.
import type { RouteName } from '@wealthview/shared';

/**
 * Routes whose answers only show numbers. Forms, editors and lookups that guard a save (settings, sources, tax,
 * two-factor, health) always wait for the server's answer.
 */
export const KEPT_ROUTES: ReadonlySet<RouteName> = new Set<RouteName>([
  'overview',
  'assets',
  'assetDetail',
  'accountDetail',
  'investments',
  'money',
  'operations',
  'plan',
  'reconciliation',
  'unknownShops',
]);

/** Enough for every page in a few ranges and currencies; the oldest answer goes first. */
const MAX_ANSWERS = 80;

/**
 * An answer with the ETag the server gave it (null: none, e.g. an older server). They are kept and forgotten together.
 * Never change `data`: a 304 shows this very object again.
 */
export interface TaggedAnswer<T = unknown> {
  data: T;
  etag: string | null;
}

const answers = new Map<string, { answer: TaggedAnswer; at: number }>();
/** Counts the emptyings: an answer is kept only if none happened since its request started. */
let generation = 0;

export function answerGeneration(): number {
  return generation;
}

export function cachedAnswer(key: string): TaggedAnswer | undefined {
  return answers.get(key)?.answer;
}

/** Whether the answer is kept and was asked for at `time` (ms) or later. */
export function keptSince(key: string, time: number): boolean {
  return (answers.get(key)?.at ?? -1) >= time;
}

/**
 * `since`: answerGeneration() when the request started; `asked`: the time then. An answer that was overtaken by one asked
 * for later is not kept.
 */
export function rememberAnswer(key: string, answer: TaggedAnswer, since: number, asked = Date.now()): void {
  if (since !== generation || keptSince(key, asked + 1)) return;
  answers.delete(key);
  answers.set(key, { answer, at: asked });
  if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value!);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * The answer `next` (JSON) with every part that equals the shown one taken from there, the whole of it when nothing
 * changed: a page opened again asks once more, and its charts are drawn anew only when their numbers are other ones.
 */
export function keepEqualParts<T>(shown: unknown, next: T): T {
  if (Object.is(shown, next)) return next;
  if (!isObject(shown) || !isObject(next) || Array.isArray(shown) !== Array.isArray(next)) return next;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(shown).length;
  const result: Record<string, unknown> = Array.isArray(next) ? ([] as unknown as Record<string, unknown>) : {};
  for (const key of keys) {
    result[key] = keepEqualParts(shown[key], next[key]);
    same &&= key in shown && Object.is(result[key], shown[key]);
  }
  return (same ? shown : result) as T;
}

const listeners = new Set<() => void>();
/** Calls `listener` whenever every answer was forgotten; returns a stop. */
export function onForget(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function forgetAnswers(): void {
  answers.clear();
  generation += 1;
  for (const listener of listeners) listener();
}
