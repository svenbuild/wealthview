// Shops the rules do not know (bank/categories.ts): which there are, and what the user says they are. A category picked
// needs nobody else; words go to the AI, if one is set up (ai/index.ts). It gets the name of the shop, the words and the
// names of the categories, nothing else: no amount, no day, no person.
import { addDays, newId, type Logger, type PlanEvery, type ShopAnswerResponse, type SpendingCategory, type UnknownShop } from '@wealthview/shared';
import { AiError, type Ai, type AiAnswer } from '../ai/index';
import type { Db } from '../db/db';
import { nameCategory, pickCategory, setPartyCategory } from '../db/repo/categories';
import type { Move } from './costs';

const OTHER = 'other';
/** Nobody pays these in a shop for the first time. */
const UNLIKELY = new Set([OTHER, 'subscriptions', 'fixed']);
/** Shown for this long after the last payment, from this amount on. */
const SHOWN_DAYS = 92;
export const LEAST_AMOUNT = 10;
/** The phone waits 30 seconds for its answer. */
const ANSWER_MS = 20_000;
const AGAIN_MS = 30 * 60_000;
/** What no name of a category needs. */
const ODD = /[\p{C}<>{}[\]"`|\\]+/gu;
const EVERY: Record<string, PlanEvery | null> = { nein: null, monat: 'month', halbjahr: 'halfyear', jahr: 'year' };

interface Row {
  party: string;
  name: string;
  text: string;
  category: string | null;
  every: PlanEvery | null;
  tried_at: string | null;
  told: number;
}
const rowsOf = (db: Db) => db.prepare('SELECT * FROM shop_answer').all() as Row[];

/** Shops paid by card or TWINT: persons are none. */
export const shopMoves = (moves: Move[]) => moves.filter((move) => move.use === 'spent' && move.amount < 0 && move.party !== null && move.isShop);

export function unknownShops(db: Db, moves: Move[], sorted: ReadonlyMap<string, string>, today: string): (UnknownShop & { party: string; first: string })[] {
  const words = new Map(rowsOf(db).filter((row) => row.category === null).map((row) => [row.party, row.text]));
  const shops = new Map<string, UnknownShop & { party: string; first: string }>();
  for (const move of shopMoves(moves)) {
    if (move.category !== OTHER || sorted.has(move.party!)) continue;
    const known = shops.get(move.party!);
    const amount = (known?.amount ?? 0) + (move.day > addDays(today, -SHOWN_DAYS) ? -move.amount : 0);
    shops.set(move.party!, { party: move.party!, first: known?.first ?? move.day, entryId: move.entryId, name: move.name!, day: move.day, amount: Math.round(amount * 100) / 100, text: words.get(move.party!) ?? null });
  }
  return [...shops.values()].filter((shop) => shop.amount >= LEAST_AMOUNT).sort((a, b) => b.amount - a.amount);
}

/** The categories most shops are in: what a new one probably is. */
export function likelyCategories(moves: Move[], categories: SpendingCategory[], count: number): SpendingCategory[] {
  const shops = new Map<string, Set<string>>();
  for (const move of shopMoves(moves)) shops.set(move.category!, (shops.get(move.category!) ?? new Set()).add(move.party!));
  return categories.filter((item) => !UNLIKELY.has(item.id) && shops.has(item.id)).sort((a, b) => shops.get(b.id)!.size - shops.get(a.id)!.size).slice(0, count);
}

/** How often the user said a shop is paid. */
export const regularShops = (db: Db): Map<string, PlanEvery> => new Map(rowsOf(db).flatMap((row) => (row.every && row.category ? [[row.party, row.every] as const] : [])));
/** Sorted by the AI, and the user does not know yet what it made of the words. */
export const sortedByAi = (db: Db) => rowsOf(db).filter((row): row is Row & { category: string } => row.category !== null && row.told === 0);

interface ShopSorterDeps {
  db: Db;
  /** The AI set up now; null: none, what was written waits. */
  ai(): Ai | null;
  now(): Date;
  log: Pick<Logger, 'warn'>;
  categories(): SpendingCategory[];
}

export function createShopSorter({ db, ai, now, log, categories }: ShopSorterDeps) {
  const running = new Map<string, Promise<void>>();
  /** What the user has to mend, by shop, until it is told. */
  const problems = new Map<string, string | null>();

  /** Takes the answer only for the words it was asked about, and only what is a category. */
  function keep(row: Row, answer: AiAnswer): void {
    const list = categories();
    // A short name and nothing else.
    const name = typeof answer.name === 'string' ? answer.name.replace(ODD, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim() : '';
    const isNew = answer.kategorie === 'neu' && name !== '';
    const found = list.find((item) => (answer.kategorie === 'unklar' ? item.id === OTHER : isNew ? item.name.toLowerCase() === name.toLowerCase() : item.id === answer.kategorie));
    if (!found && !isNew) throw new Error('The AI named no category');
    db.transaction(() => {
      const id = found?.id ?? newId();
      if (db.prepare('UPDATE shop_answer SET category = ?, every = ? WHERE party = ? AND text = ? AND category IS NULL').run(id, EVERY[answer.abo] ?? null, row.party, row.text).changes === 0) return;
      if (!found) nameCategory(db, id, name);
      setPartyCategory(db, row.party, id);
    })();
  }

  function sort(row: Row): Promise<void> {
    const open = running.get(row.party);
    // Written again meanwhile: once more, with the new words.
    if (open) return open.then(() => (rowsOf(db).some((item) => item.party === row.party && item.text === row.text && item.category === null) ? sort(row) : undefined));
    const asked = ai();
    if (!asked) return Promise.resolve();
    db.prepare('UPDATE shop_answer SET tried_at = ? WHERE party = ?').run(now().toISOString(), row.party);
    const work = asked.ask({ geschaeft: row.name, text: row.text, kategorien: categories().filter((item) => item.id !== OTHER).map(({ id, name }) => ({ id, name })) })
      .then((answer) => keep(row, answer))
      // The words stay: tried again later.
      .catch((error: Error) => {
        problems.set(row.party, error instanceof AiError && error.isForUser ? error.message : null);
        log.warn('A shop could not be sorted by the AI', { error: error.message });
      })
      .finally(() => running.delete(row.party));
    running.set(row.party, work);
    return work;
  }

  return {
    /** A category the user picked: remembered, for old and new payments. */
    pick(party: string, category: string): void {
      db.transaction(() => pickCategory(db, party, category))();
    },
    /** `isSeen`: the answer is shown at once, not on a phone whose app is closed. */
    async write(party: string, name: string, text: string, isSeen: boolean): Promise<ShopAnswerResponse> {
      problems.delete(party);
      db.transaction(() => {
        // Written again: sorted anew.
        setPartyCategory(db, party, null);
        db.prepare('INSERT INTO shop_answer (party, name, text) VALUES (?, ?, ?) ON CONFLICT (party) DO UPDATE SET name = excluded.name, text = excluded.text, category = NULL, every = NULL, tried_at = NULL, told = 0').run(party, name, text);
      })();
      const rowOf = () => db.prepare('SELECT * FROM shop_answer WHERE party = ?').get(party) as Row | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([sort(rowOf()!), new Promise((resolve) => (timer = setTimeout(resolve, ANSWER_MS)))]).finally(() => clearTimeout(timer));
      const category = categories().find((item) => item.id === rowOf()?.category) ?? null;
      if (isSeen && category) db.prepare('UPDATE shop_answer SET told = 1 WHERE party = ?').run(party);
      const problem = category ? null : problems.get(party);
      problems.delete(party);
      return { name, category, ...(problem ? { problem } : {}) };
    },
    /** What still waits, one after the other. */
    async again(): Promise<void> {
      if (!ai()) return;
      const due = new Date(now().getTime() - AGAIN_MS).toISOString();
      const isDue = (row: Row) => row.category === null && (row.tried_at === null || row.tried_at < due);
      for (const { party } of rowsOf(db).filter(isDue)) {
        // One takes a while: meanwhile the user may have picked a category for the next.
        const row = rowsOf(db).find((item) => item.party === party);
        if (row && isDue(row)) await sort(row);
      }
    },
  };
}
