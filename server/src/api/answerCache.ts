// Answers of the read routes, kept until anything in the database changes. Computing an analytics answer means
// loading the whole portfolio (noticeable on a small server); a page opened again, or the same numbers asked by two
// pages, then costs nothing. An answer is reused only while:
// - this connection changed no row since (total_changes(): every INSERT, UPDATE and DELETE of the server),
// - no other connection committed since (PRAGMA data_version: the CLI, a restore),
// - it is the same day (ranges and "today" move at midnight), and
// - it is younger than MAX_AGE_MS (what depends on the clock within a day moves no more than between two page loads a
//   minute apart).
import type { Db } from '../db/db';
import { dataVersion } from '../db/kept';

const MAX_AGE_MS = 60_000;
/** Every page in a few ranges and currencies; the oldest answer goes first. */
const MAX_ANSWERS = 100;

interface AnswerCache {
  /** The kept answer for `key`, or the one `compute` makes now (and keeps). */
  get<T>(key: string, compute: () => T): T;
}

export function createAnswerCache(db: Db, now: () => Date): AnswerCache {
  const changes = db.prepare('SELECT total_changes()').pluck();
  const answers = new Map<string, { stamp: string; at: number; value: unknown }>();
  const stampOf = (time: Date) => `${String(changes.get())}:${dataVersion(db)}:${time.toISOString().slice(0, 10)}`;
  return {
    get<T>(key: string, compute: () => T): T {
      const time = now();
      const stamp = stampOf(time);
      const kept = answers.get(key);
      if (kept && kept.stamp === stamp && time.getTime() - kept.at < MAX_AGE_MS) return kept.value as T;
      const value = compute();
      // Kept under the stamp from before computing: a change committed meanwhile (another connection) makes it old.
      answers.delete(key);
      answers.set(key, { stamp, at: time.getTime(), value });
      if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value!);
      return value;
    },
  };
}

/** The answer of a route for its params and query, kept until the data changes; one cache per route plugin. */
export function routeAnswers(db: Db, now: () => Date) {
  const answers = createAnswerCache(db, now);
  return <T>(route: string, request: { params?: unknown; query?: unknown }, compute: () => T): T =>
    answers.get(`${route} ${JSON.stringify(request.params ?? null)} ${JSON.stringify(request.query ?? null)}`, compute);
}
