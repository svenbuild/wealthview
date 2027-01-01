// What keeps the server or one of its commands from starting, said so that the person who runs it knows what to do.
import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs';
import { errorMessage } from './errorMessage';

/** A start that cannot work until the operator changes something: the message is all there is to say, no stack. */
export class StartError extends Error {
  override name = 'StartError';
}

const owner = (path: string) => {
  const { uid, gid } = statSync(path);
  return `${uid}:${gid}`;
};

/** Stops before SQLite does, whose "unable to open database file" names neither the folder nor the user. */
export function assertDataWritable(dataDir: string, dbPath: string): void {
  const user = process.getuid ? `${process.getuid()}:${process.getgid!()}` : 'this user';
  try {
    mkdirSync(dataDir, { recursive: true });
    accessSync(dataDir, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EROFS') throw new StartError(`The data folder ${dataDir} is read-only. Mount it writable (no ":ro").`);
    if (code !== 'EACCES' && code !== 'EPERM') throw error;
    const belongs = existsSync(dataDir) ? `, the folder belongs to ${owner(dataDir)}` : '';
    throw new StartError(`The data folder ${dataDir} cannot be written: WealthView runs as user ${user}${belongs}. Give the folder to that user (sudo chown -R ${user} <your folder>) or use a named volume, see docs/INSTALL.md.`);
  }
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (!existsSync(file)) continue;
    try {
      accessSync(file, constants.R_OK | constants.W_OK);
    } catch {
      throw new StartError(`${file} cannot be written: WealthView runs as user ${user}, the file belongs to ${owner(file)}. Give it to that user: sudo chown ${user} <the file>.`);
    }
  }
}

/** No room for a write; SQLite rolls it back, so nothing is half saved. */
export const isDiskFull = (error: unknown): boolean => /^(SQLITE_FULL|ENOSPC|EDQUOT)$/.test(String((error as { code?: unknown } | null)?.code));

const REASONS: [code: RegExp, text: string][] = [
  [/^(SQLITE_FULL|ENOSPC|EDQUOT|SQLITE_IOERR)/, 'The disk is full or not writable. Free up some space and start again.'],
  [/^SQLITE_(CORRUPT|NOTADB)/, 'The database is damaged. Put a backup back, see docs/BACKUP.md.'],
  [/^SQLITE_BUSY/, 'Another program uses the database. Stop it first.'],
];

/** What to tell the operator; null for an error nobody foresaw. */
export function startProblem(error: unknown): string | null {
  if (error instanceof StartError) return error.message;
  const { code, port } = (error ?? {}) as { code?: unknown; port?: number };
  if (typeof code !== 'string') return null;
  if (code === 'EADDRINUSE') return `Port ${port} is already in use. Stop the other program or choose another port with WV_PORT.`;
  const text = REASONS.find(([known]) => known.test(code))?.[1];
  return text ? `${text} (${errorMessage(error)})` : null;
}

/** For the commands: prints what went wrong and ends with an error. */
export function failCommand(error: unknown): never {
  console.error(startProblem(error) ?? errorMessage(error));
  process.exit(1);
}
