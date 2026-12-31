// Repo for the engine output tables `daily_position`, `realized_event`, `daily_flow`, `engine_meta`.
import type { DailyFlow, DisplayCurrency, RealizedEvent } from '@wealthview/shared';
import type { EngineMeta, EngineResult } from '../../engine/index';
import { addRow, compareLines, emptyPositions, firstDays, packPositions, type HeldLine, type PositionTable } from '../../engine/positions';
import { compareText } from '../../engine/lists';
import type { Db } from '../db';
import { keepUntilChanged } from '../kept';

const META_KEYS = [
  'autoLinks',
  'reviewCandidates',
  'oversold',
  'incompleteAssets',
  'incompleteDays',
  'invalidReturnDays',
  'unbalancedInternalGroups',
] as const satisfies readonly (keyof EngineMeta)[];

export const EMPTY_META: EngineMeta = {
  autoLinks: [],
  reviewCandidates: [],
  oversold: [],
  incompleteAssets: [],
  incompleteDays: [],
  invalidReturnDays: [],
  unbalancedInternalGroups: [],
};

/** engine_meta key of the last day the published results cover (the engine's `today`). */
const COMPUTED_THROUGH = 'computedThrough';

/** The published results of one currency. Kept in memory and shared: never change them. */
export interface StoredResults {
  positions: PositionTable;
  /** Value of all holdings at the end of each of positions.days; unpriced ones count as 0. */
  dayValues: number[];
  /** Ordered by day, entry and kind. */
  flows: DailyFlow[];
  /** Oldest first, with the id of each row. */
  realized: RealizedEvent[];
  realizedIds: number[];
  /** Null when no recompute has published results for this currency yet. */
  meta: EngineMeta | null;
  computedThrough: string | null;
}

const byDayAndEntry = (a: DailyFlow, b: DailyFlow) => compareText(a.day, b.day) || compareText(a.entryId, b.entryId) || compareText(a.kind, b.kind);

function totalsPerDay(table: PositionTable): number[] {
  return table.days.map((_day, index) => {
    let total = 0;
    for (let row = table.starts[index]!; row < table.starts[index + 1]!; row++) if (!Number.isNaN(table.values[row]!)) total += table.values[row]!;
    return total;
  });
}

function loadPositions(db: Db, currency: DisplayCurrency): PositionTable {
  const table = emptyPositions();
  const { lines } = table;
  const rows = db.prepare('SELECT day, account_id, asset_id, quantity, value, cost FROM daily_position WHERE currency = ? ORDER BY day, account_id, asset_id').raw();
  let current = '';
  /** The next line of the day before, which stands in the same order: a line that stays the same is shared. */
  let before = 0;
  let beforeEnd = 0;
  for (const [day, accountId, assetId, quantity, value, cost] of rows.iterate(currency) as Iterable<[string, string, string, string, number | null, number]>) {
    if (day !== current) {
      current = day;
      before = table.starts.at(-2) ?? 0;
      beforeEnd = lines.length;
    }
    let line: HeldLine = { accountId, assetId, quantity };
    while (before < beforeEnd) {
      const known = lines[before]!;
      const order = compareLines(known, line);
      if (order > 0) break;
      before++;
      if (order < 0) continue;
      if (known.quantity === quantity) line = known;
      break;
    }
    addRow(table, day, line, value ?? NaN, cost);
  }
  return table;
}

/**
 * The published results of a currency, kept until the engine tables change (deleting an account, an asset or an entry
 * takes its rows along). A recompute hands over what it wrote, so nobody reads the rows back.
 */
const storedResults = keepUntilChanged(
  ['engine tables', 'account deletes', 'asset deletes', 'entry deletes'],
  (db: Db, currency: DisplayCurrency): StoredResults => {
    const positions = loadPositions(db, currency);
    return {
      positions,
      dayValues: totalsPerDay(positions),
      flows: readFlows(db, currency),
      realized: readRealized(db, currency),
      realizedIds: db.prepare('SELECT id FROM realized_event WHERE currency = ? ORDER BY time, id').pluck().all(currency) as number[],
      meta: readEngineMeta(db, currency),
      computedThrough: readComputedThrough(db, currency),
    };
  },
);

/** The published results of a currency up to the day `to`. */
export function readResults(db: Db, currency: DisplayCurrency, to: string): StoredResults {
  const stored = storedResults(db, currency);
  const { positions, flows, realized } = stored;
  const eventDay = (event: RealizedEvent) => event.time.slice(0, 10);
  const later = [positions.days.at(-1), flows.at(-1)?.day, realized.length > 0 ? eventDay(realized.at(-1)!) : undefined].some((day) => day !== undefined && day > to);
  if (!later) return stored;
  const until = firstDays(positions, `${to}~`);
  return {
    ...stored,
    positions: until,
    dayValues: stored.dayValues.slice(0, until.days.length),
    flows: flows.filter((flow) => flow.day <= to),
    realized: realized.filter((event) => eventDay(event) <= to),
  };
}

const sameNumber = (a: number, b: number) => a === b || (Number.isNaN(a) && Number.isNaN(b));

/**
 * Makes the stored positions of a currency (`before`) equal to `after`: unchanged rows stay, changed ones are updated,
 * new ones inserted, the others deleted. A recompute changes few rows (a sync adds a day, a corrected trade moves the
 * cost of one coin), so this writes a fraction of what replacing all would, with the same result.
 */
function syncPositions(db: Db, currency: DisplayCurrency, before: PositionTable, after: PositionTable): void {
  const inserts: [day: string, row: number][] = [];
  const updates: [day: string, row: number][] = [];
  const removed: [day: string, row: number][] = [];
  let old = 0;
  let oldDay = 0;
  const removeUntil = (day: string | null) => {
    for (; oldDay < before.days.length && (day === null || before.days[oldDay]! < day); oldDay++) {
      for (old = before.starts[oldDay]!; old < before.starts[oldDay + 1]!; old++) removed.push([before.days[oldDay]!, old]);
    }
  };
  after.days.forEach((day, index) => {
    removeUntil(day);
    const known = before.days[oldDay] === day;
    old = known ? before.starts[oldDay]! : 0;
    const oldEnd = known ? before.starts[oldDay + 1]! : 0;
    for (let row = after.starts[index]!; row < after.starts[index + 1]!; row++) {
      const line = after.lines[row]!;
      if (row > after.starts[index]! && compareLines(after.lines[row - 1]!, line) === 0) throw new Error(`Duplicate daily_position row ${day} ${line.accountId} ${line.assetId}`);
      let order = -1;
      while (old < oldEnd && (order = before.lines[old] === line ? 0 : compareLines(before.lines[old]!, line)) < 0) removed.push([day, old++]);
      if (old >= oldEnd || order > 0) {
        inserts.push([day, row]);
        continue;
      }
      if (before.lines[old]!.quantity !== line.quantity || !sameNumber(before.values[old]!, after.values[row]!) || before.costs[old] !== after.costs[row]) updates.push([day, row]);
      old++;
    }
    for (; old < oldEnd; old++) removed.push([day, old]);
    if (known) oldDay++;
  });
  removeUntil(null);

  const insert = db.prepare('INSERT INTO daily_position (currency, day, account_id, asset_id, quantity, value, cost) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const add = (day: string, row: number) => {
    const { accountId, assetId, quantity } = after.lines[row]!;
    insert.run(currency, day, accountId, assetId, quantity, valueOrNull(after.values[row]!), after.costs[row]!);
  };
  // Most rows changed (a whole source hidden or shown): one delete and plain inserts are quicker than row by row.
  if (updates.length + removed.length > after.lines.length / 2) {
    db.prepare('DELETE FROM daily_position WHERE currency = ?').run(currency);
    after.days.forEach((day, index) => {
      for (let row = after.starts[index]!; row < after.starts[index + 1]!; row++) add(day, row);
    });
    return;
  }
  for (const [day, row] of inserts) add(day, row);
  const update = db.prepare('UPDATE daily_position SET quantity = ?, value = ?, cost = ? WHERE currency = ? AND day = ? AND account_id = ? AND asset_id = ?');
  for (const [day, row] of updates) {
    const { accountId, assetId, quantity } = after.lines[row]!;
    update.run(quantity, valueOrNull(after.values[row]!), after.costs[row]!, currency, day, accountId, assetId);
  }
  const remove = db.prepare('DELETE FROM daily_position WHERE currency = ? AND day = ? AND account_id = ? AND asset_id = ?');
  for (const [day, row] of removed) remove.run(currency, day, before.lines[row]!.accountId, before.lines[row]!.assetId);
}

const valueOrNull = (value: number) => (Number.isNaN(value) ? null : value);

/** Index of the first row in which the lists differ (the shorter length when one starts with the other). */
function firstDifference<T extends object>(before: T[], after: T[]): number {
  const same = (a: T, b: T) => a === b || (Object.keys(b) as (keyof T)[]).every((key) => a[key] === b[key]);
  let index = 0;
  while (index < before.length && index < after.length && same(before[index]!, after[index]!)) index++;
  return index;
}

/** Like syncPositions for the flows (both lists ordered by day, entry and kind). */
function syncFlows(db: Db, currency: DisplayCurrency, before: DailyFlow[], after: DailyFlow[]): void {
  const start = firstDifference(before, after);
  const keyOf = (flow: DailyFlow) => `${flow.entryId}|${flow.kind}`;
  const stored = new Map(before.slice(start).map((flow) => [keyOf(flow), flow]));
  const insert = db.prepare(`INSERT INTO daily_flow (currency, entry_id, kind, day, account_id, asset_id, quantity, value)
    VALUES (@currency, @entryId, @kind, @day, @accountId, @assetId, @quantity, @value)`);
  const update = db.prepare(`UPDATE daily_flow SET day = @day, account_id = @accountId, asset_id = @assetId, quantity = @quantity, value = @value
    WHERE currency = @currency AND entry_id = @entryId AND kind = @kind`);
  const written = new Set<string>();
  const inserts: DailyFlow[] = [];
  for (const flow of after.slice(start)) {
    const key = keyOf(flow);
    if (written.has(key)) throw new Error(`Duplicate daily_flow row ${key}`);
    written.add(key);
    const known = stored.get(key);
    if (!known) inserts.push(flow);
    else if (firstDifference([known], [flow]) === 0) update.run(flow);
  }
  const remove = db.prepare('DELETE FROM daily_flow WHERE currency = ? AND entry_id = ? AND kind = ?');
  for (const [key, flow] of stored) if (!written.has(key)) remove.run(currency, flow.entryId, flow.kind);
  for (const flow of inserts) insert.run(flow);
}

/**
 * Like syncPositions for the realized events (both lists oldest first). They have no natural key (their id orders events
 * of the same time). While the same sales stand in both lists, changed amounts are updated in place; otherwise the events
 * are replaced from the first one that changed on. Returns the ids of `after`.
 */
function syncRealized(db: Db, currency: DisplayCurrency, before: RealizedEvent[], ids: number[], after: RealizedEvent[]): number[] {
  const start = firstDifference(before, after);
  if (start === before.length && start === after.length) return ids;
  const sameSale = (a: RealizedEvent, b: RealizedEvent) => a === b || (a.time === b.time && a.entryGroup === b.entryGroup && a.accountId === b.accountId && a.assetId === b.assetId);
  if (before.length === after.length && after.every((event, index) => index < start || sameSale(before[index]!, event))) {
    const update = db.prepare('UPDATE realized_event SET quantity = @quantity, proceeds = @proceeds, cost = @cost, pnl = @pnl, fee = @fee WHERE id = @id');
    for (let index = start; index < after.length; index++) {
      const event = after[index]!;
      if (firstDifference([before[index]!], [event]) === 0) update.run({ quantity: event.quantity, proceeds: event.proceeds, cost: event.cost, pnl: event.pnl, fee: event.fee ? 1 : 0, id: ids[index] });
    }
    return ids;
  }
  const from = [before[start]?.time, after[start]?.time].filter((time) => time !== undefined).sort(compareText)[0]!;
  db.prepare('DELETE FROM realized_event WHERE currency = ? AND time >= ?').run(currency, from);
  const insert = db.prepare(`INSERT INTO realized_event (currency, entry_group, time, account_id, asset_id, quantity, proceeds, cost, pnl, fee)
    VALUES (@currency, @entryGroup, @time, @accountId, @assetId, @quantity, @proceeds, @cost, @pnl, @fee)`);
  return after.map((event, index) => (event.time >= from ? Number(insert.run({ ...event, fee: event.fee ? 1 : 0 }).lastInsertRowid) : ids[index]!));
}

function writeMeta(db: Db, currency: DisplayCurrency, before: StoredResults, meta: EngineMeta, computedThrough: string | null): void {
  const texts = (values: EngineMeta | null) => META_KEYS.map((key) => JSON.stringify(values?.[key]));
  const next = texts(meta);
  if (before.meta && before.computedThrough === computedThrough && texts(before.meta).every((text, index) => text === next[index])) return;
  db.prepare('DELETE FROM engine_meta WHERE currency = ?').run(currency);
  const insert = db.prepare('INSERT INTO engine_meta (currency, key, json) VALUES (?, ?, ?)');
  META_KEYS.forEach((key, index) => insert.run(currency, key, next[index]));
  if (computedThrough) insert.run(currency, COMPUTED_THROUGH, JSON.stringify(computedThrough));
}

/** What the engine found, in the shape it is read in; the ids of the realized events come from the database. */
export function resultsOf(result: EngineResult, computedThrough: string | null): StoredResults {
  const positions = result.table ?? packPositions(result.positions);
  return {
    positions,
    dayValues: totalsPerDay(positions),
    flows: [...result.flows].sort(byDayAndEntry),
    realized: [...result.realized].sort((a, b) => compareText(a.time, b.time)),
    realizedIds: [],
    meta: result.meta,
    computedThrough,
  };
}

/**
 * Replaces all derived rows of the result's currencies in one transaction. `computedThrough` is the engine's `today`:
 * a day up to it without position rows means nothing was held (see readComputedThrough).
 */
export function writeEngineResults(db: Db, results: EngineResult[], computedThrough?: string): void {
  // Immediate: the write lock is taken before the stored rows are read, so a write of another connection between the
  // read and the first write can not abort the transaction (SQLITE_BUSY_SNAPSHOT); it waits for busy_timeout instead.
  const writeAll = db.transaction(() => {
    // All of them before the first write, which makes the kept ones old.
    const stored = results.map((result) => storedResults(db, result.currency));
    return results.map((result, index): { args: [DisplayCurrency]; value: StoredResults } => {
      const currency = result.currency;
      const before = stored[index]!;
      const after = resultsOf(result, computedThrough ?? null);
      syncPositions(db, currency, before.positions, after.positions);
      syncFlows(db, currency, before.flows, after.flows);
      after.realizedIds = syncRealized(db, currency, before.realized, before.realizedIds, after.realized);
      writeMeta(db, currency, before, result.meta, after.computedThrough);
      return { args: [currency], value: after };
    });
  });
  storedResults.write(db, () => writeAll.immediate());
}

export function readRealized(db: Db, currency: DisplayCurrency): RealizedEvent[] {
  const rows = db
    .prepare(`SELECT currency, entry_group AS entryGroup, time, account_id AS accountId, asset_id AS assetId, quantity, proceeds, cost, pnl, fee
      FROM realized_event WHERE currency = ? ORDER BY time, id`)
    .all(currency) as (Omit<RealizedEvent, 'fee'> & { fee: number })[];
  return rows.map((row) => ({ ...row, fee: row.fee === 1 }));
}

export function readFlows(db: Db, currency: DisplayCurrency): DailyFlow[] {
  return db
    .prepare(`SELECT currency, day, account_id AS accountId, asset_id AS assetId, entry_id AS entryId, kind, quantity, value
      FROM daily_flow WHERE currency = ? ORDER BY day, entry_id, kind`)
    .all(currency) as DailyFlow[];
}

/** Null when no recompute has published results for this currency yet. */
export function readEngineMeta(db: Db, currency: DisplayCurrency): EngineMeta | null {
  const rows = db.prepare('SELECT key, json FROM engine_meta WHERE currency = ?').all(currency) as { key: string; json: string }[];
  if (rows.length === 0) return null;
  const meta: EngineMeta = { ...EMPTY_META };
  for (const row of rows) {
    if ((META_KEYS as readonly string[]).includes(row.key)) Object.assign(meta, { [row.key]: JSON.parse(row.json) });
  }
  return meta;
}

/** Last day the published results of a currency cover; null before the first recompute. */
function readComputedThrough(db: Db, currency: DisplayCurrency): string | null {
  const row = db.prepare('SELECT json FROM engine_meta WHERE currency = ? AND key = ?').get(currency, COMPUTED_THROUGH) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as string) : null;
}
