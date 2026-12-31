// Repo for `spending_category` and `party_category`: what the user made of the categories of spending.
import type { Db } from '../db';
import { keepUntilChanged } from '../kept';

/** Own categories, and other names for the fixed ones. */
export const listCategoryNames = (db: Db) => new Map((db.prepare('SELECT id, name FROM spending_category ORDER BY rowid').all() as { id: string; name: string }[]).map(({ id, name }) => [id, name]));

export function nameCategory(db: Db, id: string, name: string): void {
  db.prepare('INSERT INTO spending_category (id, name) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name').run(id, name);
}

/** Its shops go back to the category the rules give them. */
export function deleteCategory(db: Db, id: string): void {
  db.prepare('DELETE FROM spending_category WHERE id = ?').run(id);
  db.prepare('DELETE FROM party_category WHERE category = ?').run(id);
}

/** The category the user gave a shop, by partyKey. */
export const partyCategories = keepUntilChanged(['party_category'], (db: Db): ReadonlyMap<string, string> => new Map((db.prepare('SELECT party, category FROM party_category').all() as { party: string; category: string }[]).map((row) => [row.party, row.category])));

/** Null: back to the rules. */
export function setPartyCategory(db: Db, party: string, category: string | null): void {
  if (category === null) db.prepare('DELETE FROM party_category WHERE party = ?').run(party);
  else db.prepare('INSERT INTO party_category (party, category) VALUES (?, ?) ON CONFLICT (party) DO UPDATE SET category = excluded.category').run(party, category);
}

/** The user's own pick for a shop: an answer of the AI (plan/shops.ts) never replaces it. How often it is paid stays known. */
export function pickCategory(db: Db, party: string, category: string | null): void {
  db.prepare('UPDATE shop_answer SET category = ?, told = 1 WHERE party = ? AND every IS NOT NULL').run(category, party);
  db.prepare('DELETE FROM shop_answer WHERE party = ? AND (every IS NULL OR category IS NULL)').run(party);
  setPartyCategory(db, party, category);
}
