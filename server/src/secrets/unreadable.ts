// What a master key cannot open: after a restore without the right key, or once the key was lost and replaced.
import { keyOf } from '../ai/index';
import { twoFactorReadable } from '../auth/twoFactor';
import type { Db } from '../db/db';
import { listSources } from '../db/repo/sources';
import { readDocument } from '../tax/documents';
import { openSecrets, type MasterKey } from './index';

interface Unreadable {
  /** Names of the sources whose API keys have to be entered again. */
  sources: string[];
  twoFactor: boolean;
  ai: boolean;
  /** Papers for the taxes. */
  papers: number;
}

const opens = (open: () => unknown): boolean => {
  try {
    open();
    return true;
  } catch {
    return false;
  }
};

/** `papers`: `newest` looks at one only, so a start never reads hundreds of megabytes. */
export function unreadableWith(db: Db, key: MasterKey, papers: 'all' | 'newest'): Unreadable {
  const ids = db.prepare(`SELECT id FROM tax_document ORDER BY added_at DESC, rowid DESC LIMIT ${papers === 'all' ? -1 : 1}`).pluck().all() as string[];
  return {
    sources: listSources(db)
      .filter((source) => source.secretEnc && !opens(() => openSecrets(key, source.id, source.secretEnc!)))
      .map((source) => source.name),
    twoFactor: !twoFactorReadable(db, key),
    ai: !opens(() => keyOf({ db, masterKey: key })),
    papers: ids.filter((id) => !opens(() => readDocument(db, key, id))).length,
  };
}

/** One line per thing that has to be done again; empty: the key opens everything. */
export function describeUnreadable({ sources, twoFactor, ai, papers }: Unreadable): string[] {
  return [
    ...sources.map((name) => `the API keys of the source "${name}"`),
    ...(twoFactor ? ['the two-factor login (recovery codes still work)'] : []),
    ...(ai ? ['the key of the AI'] : []),
    ...(papers > 0 ? ['the papers for the taxes'] : []),
  ];
}
