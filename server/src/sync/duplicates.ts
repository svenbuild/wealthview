// One account outside the app (a wallet key, an address on a chain) is read by one source only:
// read by two, its balances, trades, fees and income would count twice.
import type { Account, Connector, RawAccount, SourceKind } from '@wealthview/shared';
import type { Db } from '../db/db';
import { listAccounts, listDuplicates, setDuplicates } from '../db/repo/accounts';
import { listSources } from '../db/repo/sources';

type Connectors = Record<SourceKind, Connector>;

const identityOf = (connectors: Connectors, kind: SourceKind, externalId: string) => connectors[kind].accountIdentity?.(externalId) ?? null;

/**
 * A message naming the first of `accounts` that another source already stores (compared by the connectors'
 * `accountIdentity`, across kinds), else null. `source.id` is null for a source not stored yet. Accounts the source
 * stores itself pass, so data stored before this check was added keeps syncing (markDuplicates leaves it out).
 */
export function duplicateAccount(db: Db, connectors: Connectors, source: { id: string | null; kind: SourceKind }, accounts: RawAccount[]): string | null {
  const sources = new Map(listSources(db).map((row) => [row.id, row]));
  const own = new Set<string>();
  const taken = new Map<string, string>();
  for (const account of listAccounts(db)) {
    if (account.sourceId === source.id) {
      own.add(account.externalId);
      continue;
    }
    const other = sources.get(account.sourceId);
    const key = other ? identityOf(connectors, other.kind, account.externalId) : null;
    if (other && key) taken.set(key, other.name);
  }
  for (const account of accounts) {
    const key = own.has(account.externalId) ? null : identityOf(connectors, source.kind, account.externalId);
    const owner = key ? taken.get(key) : undefined;
    if (owner !== undefined) return `"${account.name}" is already connected through the source "${owner}". Adding it again would count its data twice`;
  }
  return null;
}

/**
 * Sources that hold the same account from before these checks: the account of the oldest source stays, every other
 * one is marked as its repeat (its entries and balances are left out, nothing is deleted). Run before each recompute.
 */
export function markDuplicates(db: Db, connectors: Connectors): void {
  // Oldest source first (listSources orders by creation time).
  const order = new Map(listSources(db).map((source, index) => [source.id, { index, kind: source.kind }]));
  const accounts = listAccounts(db)
    .filter((account) => order.has(account.sourceId))
    .sort((a, b) => order.get(a.sourceId)!.index - order.get(b.sourceId)!.index);
  const kept = new Map<string, string>();
  const duplicates = new Map<string, string>();
  for (const account of accounts) {
    const key = identityOf(connectors, order.get(account.sourceId)!.kind, account.externalId);
    if (!key) continue;
    const first = kept.get(key);
    if (first === undefined) kept.set(key, account.id);
    else duplicates.set(account.id, first);
  }
  for (const [id, first] of repeatedByEntries(db, connectors, accounts)) duplicates.set(id, first);
  setDuplicates(db, duplicates);
}

/**
 * Accounts whose source cannot say which one they are (an exchange key, an access to a bank): the ids of its bookings
 * tell, no two accounts share them. More than half of the smaller account has to be the same, since both sides of a
 * payment between two people could carry one id. The other accounts of such a source go with it.
 */
function repeatedByEntries(db: Db, connectors: Connectors, accounts: Account[]): Map<string, string> {
  const repeats = new Map<string, string>();
  const sources = listSources(db).filter((source) => !connectors[source.kind].accountIdentity);
  const count = db.prepare('SELECT COUNT(*) FROM entry WHERE account_id = ?').pluck();
  const shared = db.prepare('SELECT COUNT(*) FROM entry a JOIN entry b ON b.account_id = ? AND b.external_id = a.external_id WHERE a.account_id = ?').pluck();
  const isSame = (a: Account, b: Account) => 2 * (shared.get(a.id, b.id) as number) > Math.min(count.get(a.id) as number, count.get(b.id) as number);
  for (const [index, source] of sources.entries()) {
    const own = accounts.filter((account) => account.sourceId === source.id);
    for (const older of sources.slice(0, index).filter((item) => item.kind === source.kind)) {
      const pairs = own.flatMap((account) => {
        const other = accounts.find((item) => item.sourceId === older.id && item.externalId === account.externalId);
        return other && !repeats.has(other.id) ? [[account, other] as const] : [];
      });
      if (!pairs.some(([account, other]) => isSame(account, other))) continue;
      for (const [account, other] of pairs) repeats.set(account.id, other.id);
      break;
    }
  }
  return repeats;
}

/** For the Sources page: the source's accounts that repeat an account of an older source, and what to do. */
export function duplicateNotes(db: Db, sourceId: string): string[] {
  const duplicates = listDuplicates(db);
  const accounts = new Map(listAccounts(db).map((account) => [account.id, account]));
  const sourceNames = new Map(listSources(db).map((source) => [source.id, source.name]));
  return listAccounts(db, sourceId).flatMap((account) => {
    const kept = accounts.get(duplicates.get(account.id) ?? '');
    if (!kept) return [];
    const owner = sourceNames.get(kept.sourceId)!;
    return [`"${account.name}" is also connected through the source "${owner}", which was added earlier. Its data is ignored here so nothing counts twice. Remove it from this source, or remove one of the two sources.`];
  });
}
