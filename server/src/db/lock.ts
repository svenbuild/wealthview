// One server per database: a second one on the same data folder would sync everything twice, and each would fail while the
// other computes.
import Database from 'better-sqlite3';
import { StartError } from '../startError';

/** Kept here: a database nobody points to is closed by the garbage collector, and its lock is gone. */
const held = new Set<Database.Database>();

/**
 * Holds `<path>.lock` until the returned function is called (safe to call more than once). A second server on the same
 * folder, also in another container on the same volume, cannot get the lock and is refused with `refusal`. The operating
 * system releases it when the process ends, so a killed server never leaves a stale lock.
 */
export function lockDatabase(path: string, refusal: string): () => void {
  const lock = new Database(`${path}.lock`, { timeout: 0 });
  try {
    lock.exec('BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    const code = (error as { code?: string }).code;
    if (code?.startsWith('SQLITE_BUSY')) throw new StartError(refusal, { cause: error });
    if (code === 'SQLITE_NOTADB') {
      throw new StartError(`${path}.lock is not a lock database (an old lock file?). Stop any running server, then delete it.`, { cause: error });
    }
    throw error;
  }
  held.add(lock);
  return () => {
    held.delete(lock);
    if (lock.open) lock.close(); // closing ends the transaction and frees the lock
  };
}
