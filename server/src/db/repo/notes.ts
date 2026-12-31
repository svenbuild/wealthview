// The user's own notes on bookings (0118_entry_note.sql). Private: never in a log, a message, the feed or a question to the AI.
import { entryOrigin, type Entry } from '@wealthview/shared';
import type { Db } from '../db';
import { keepUntilChanged } from '../kept';

/** By entry id. */
export const listNotes = keepUntilChanged(['account', 'entry', 'entry_note', 'source'], (db: Db): ReadonlyMap<string, string> => {
  const rows = db
    .prepare(
      `SELECT entry.id, entry_note.note FROM entry_note
        JOIN source ON source.kind = entry_note.source_kind
        JOIN account ON account.source_id = source.id AND account.external_id = entry_note.account_ref
        JOIN entry ON entry.account_id = account.id AND entry.external_id = entry_note.entry_ref
      UNION ALL
      SELECT entry.id, entry_note.note FROM entry_note JOIN entry ON entry.group_id = entry_note.entry_ref WHERE entry_note.source_kind = ''`,
    )
    .all() as { id: string; note: string }[];
  return new Map(rows.map(({ id, note }) => [id, note]));
});

/** One note for all of `entries` (what belongs to one operation); an empty one deletes it. */
export function setNote(db: Db, entries: readonly Entry[], note: string): void {
  const refOf = db.prepare('SELECT source.kind, account.external_id AS account FROM account JOIN source ON source.id = account.source_id WHERE account.id = ?');
  const remove = db.prepare('DELETE FROM entry_note WHERE source_kind = ? AND account_ref = ? AND entry_ref = ?');
  const add = db.prepare('INSERT INTO entry_note (source_kind, account_ref, entry_ref, note) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    for (const entry of entries) {
      const { kind, account } = refOf.get(entry.accountId) as { kind: string; account: string };
      const ref = entryOrigin(entry.externalId) === 'manual' ? ['', '', entry.groupId] : [kind, account, entry.externalId];
      remove.run(...ref);
      if (note !== '') add.run(...ref, note);
    }
  })();
}
