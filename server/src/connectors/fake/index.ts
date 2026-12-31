// Deterministic test connector: serves fixed accounts, balances and entries without any network.
// Used by the demo mode (every source kind maps to it) and by tests of the sync runner.
import {
  DAY_MS,
  type Connector,
  type EntryPage,
  type FetchStart,
  type RawAccount,
  type RawAsset,
  type RawBalance,
  type RawEntry,
  type SyncContext,
} from '@wealthview/shared';

export interface FakeSourceData {
  accounts: RawAccount[];
  balances: RawBalance[];
  entries: RawEntry[];
  assets?: RawAsset[];
}

export interface FakeOptions {
  /** Entries per page (groups are never split, so a page can be a bit larger). Default 100. */
  pageSize?: number;
  /** When set, test() reports this error and every fetch throws it. */
  failWith?: string;
}

/** Overlap before the checkpoint time on the next sync, like the real exchange connectors. */
const OVERLAP_MS = DAY_MS;

/** Checkpoint: time of the newest group emitted so far (never moves backwards). */
interface FakeCheckpoint {
  lastTime: string;
}

interface Group {
  /** Time of the group's first leg; decides order and window membership. */
  time: string;
  entries: RawEntry[];
}

type Template = Pick<Connector, 'kind' | 'displayName' | 'configFields' | 'checkConfig'>;

/** Groups by account and group id, ordered by first leg time, then account and group id. */
function toGroups(entries: RawEntry[]): Group[] {
  const groups = new Map<string, Group>();
  for (const entry of entries) {
    const key = `${entry.accountExternalId}\u0000${entry.groupId}`;
    const group = groups.get(key);
    if (!group) groups.set(key, { time: entry.time, entries: [entry] });
    else {
      group.entries.push(entry);
      if (entry.time < group.time) group.time = entry.time;
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.time.localeCompare(b.time) ||
      a.entries[0]!.accountExternalId.localeCompare(b.entries[0]!.accountExternalId) ||
      a.entries[0]!.groupId.localeCompare(b.entries[0]!.groupId),
  );
}

export function createFakeConnector(template: Template, data: FakeSourceData, options: FakeOptions = {}): Connector {
  const pageSize = options.pageSize ?? 100;
  const groups = toGroups(data.entries);

  function fail(): void {
    if (options.failWith) throw new Error(options.failWith);
  }

  async function* fetchEntries(ctx: SyncContext, start: FetchStart): AsyncIterable<EntryPage> {
    fail();
    const now = ctx.now().toISOString();
    const checkpoint = start.checkpoint as FakeCheckpoint | null;
    const window = start.window ?? {
      from: checkpoint ? new Date(Date.parse(checkpoint.lastTime) - OVERLAP_MS).toISOString() : (groups[0]?.time ?? now),
      to: now,
    };
    const inWindow = groups.filter((group) => group.time >= window.from && group.time <= window.to);
    // Cursor = number of groups of this window already emitted.
    let index = start.window ? Number(start.cursor ?? 0) : 0;
    let lastTime = checkpoint?.lastTime ?? '';

    do {
      if (ctx.signal.aborted) return;
      const entries: RawEntry[] = [];
      while (index < inWindow.length && (entries.length === 0 || entries.length + inWindow[index]!.entries.length <= pageSize)) {
        const group = inWindow[index]!;
        entries.push(...group.entries);
        if (group.time > lastTime) lastTime = group.time;
        index++;
      }
      const windowDone = index >= inWindow.length;
      yield {
        window,
        entries,
        cursor: index,
        windowDone,
        checkpoint: windowDone ? ({ lastTime: lastTime || window.from } satisfies FakeCheckpoint) : undefined,
        progress: { done: index, total: inWindow.length, label: 'groups' },
        assets: data.assets,
      };
    } while (index < inWindow.length);
  }

  return {
    ...template,
    async test() {
      if (options.failWith) return { ok: false, message: options.failWith };
      return { ok: true, message: 'Demo source (no network)' };
    },
    async listAccounts() {
      fail();
      return data.accounts;
    },
    async fetchBalances() {
      fail();
      return data.balances;
    },
    fetchEntries,
  };
}
