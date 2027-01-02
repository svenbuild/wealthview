// Transactions, CSV export, overrides and the transfer review (DESIGN.md 5, Transactions screen).
import Big from 'big.js';
import type { FastifyBaseLogger, FastifyPluginAsync } from 'fastify';
import {
  ENTRY_KINDS,
  MAX_NOTE,
  operationNote,
  RAW_ENTRY_KINDS,
  swissToUtc,
  type DisplayCurrency,
  type Entry,
  type EntryKind,
  type OversoldRow,
  type TransactionRow,
  type TransactionsQuery,
  type TransferLink,
  type ViewFilter,
  INVESTED,
} from '@wealthview/shared';
import type { Db } from '../../db/db';
import { keepUntilChanged } from '../../db/kept';
import { allEntries, deleteOverride, deleteTransferLink, getEntry, listEntries, listTransferLinks, setOverride, setTransferLink } from '../../db/repo/entries';
import { listNotes, setNote } from '../../db/repo/notes';
import { RequestError, type SyncService } from '../../sync/index';
import { FUTURES_ACCOUNT } from '../../connectors/kraken/ledger';
import { operationsOf } from '../../engine/operations';
import { everyWithdrawalNeeded, GROUP_CANDIDATES } from '../../engine/transfers';
import { engineEntries, leavesOutEntry, runOf, transferProblem, viewCheck } from '../../sync/recompute';
import { routeAnswers } from '../answerCache';
import { currencyOf, defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';
import { effectiveKind, isDay, loadPortfolio, isInvested, spentOn, sumQuantity, symbolOf, transactionContext, transactionRow, type Portfolio, type TransactionContext } from './portfolio';
import { viewOf } from './views';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

function integer(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new RequestError(400, 'offset and limit must be whole numbers >= 0');
  return Math.min(number, max);
}

/** What belongs together of `entries` (oldest first). */
function operationsIn(p: Portfolio, context: TransactionContext, entries: readonly Entry[]) {
  const kindOf = (accountId: string) => {
    const account = p.accounts.get(accountId);
    return account?.type === 'bank' || account?.type === 'depot' ? 'bank' : account?.externalId === FUTURES_ACCOUNT ? 'futures' : 'other';
  };
  return operationsOf(entries, {
    kindOf: (entry) => context.overrides.get(entry.id)?.kindOverride ?? entry.kind,
    transferOf: (id) => context.transfers.get(id)?.otherEntryIds ?? [],
    isMoney: (assetId) => p.assets.get(assetId)?.kind === 'fiat',
    accountKind: kindOf,
  });
}

/**
 * Every operation in a view (JSON), newest first, and the kinds there are. Kept in memory until an entry or what it belongs
 * to changes: a filter or another page only picks from them.
 */
const operationsOfView = keepUntilChanged(
  ['engine tables', 'account', 'asset', 'entry', 'entry_override', 'source', 'transfer_link'],
  (db: Db, currency: DisplayCurrency, today: string, view: string, _run: string) => {
    const p = loadPortfolio(db, currency, new Date(`${today}T00:00:00.000Z`), JSON.parse(view) as ViewFilter | null);
    const context = transactionContext(db, p);
    const leftOut = p.view ? viewCheck(db, p.view) : null;
    const inView = allEntries(db).filter((entry) => !leftOut || !leavesOutEntry(leftOut, entry));
    const kinds = new Set(inView.map((entry) => effectiveKind(context, entry)));
    return { all: operationsIn(p, context, inView), kinds: ENTRY_KINDS.filter((kind) => kinds.has(kind)) };
  },
);

/** The operations with an entry that matches the query, whole and newest first, and the kinds there are in the view. */
function operations(db: Db, p: Portfolio, filter: TransactionsQuery) {
  const { context, rows } = query(db, p, filter);
  const { all, kinds } = operationsOfView(db, p.currency, p.today, JSON.stringify(p.view), runOf(db));
  const matching = new Set(rows.map((entry) => entry.id));
  return { context, kinds, found: all.filter((operation) => operation.entries.some((entry) => matching.has(entry.id))) };
}

/** Ids of the entries whose note of the user has the text in it. */
function notedWith(db: Db, text: string | undefined): string[] {
  const wanted = text?.toLowerCase();
  return wanted ? [...listNotes(db)].flatMap(([id, note]) => (note.toLowerCase().includes(wanted) ? [id] : [])) : [];
}

/** Entries matching the query (newest first), the kind filter applied to the effective kind: one page of them, or all. */
function query(db: Db, p: Portfolio, filter: TransactionsQuery, page?: { offset: number; limit: number }) {
  if (filter.kind !== undefined && !(ENTRY_KINDS as readonly string[]).includes(filter.kind)) throw new RequestError(400, 'Unknown kind');
  for (const day of [filter.from, filter.to]) if (day !== undefined && day !== '' && !isDay(day)) throw new RequestError(400, 'from and to must be days (YYYY-MM-DD, UTC)');
  const context = transactionContext(db, p);
  const from = filter.swissDays === '1' && filter.from ? swissToUtc(filter.from + 'T00:00') : filter.from;
  // Times sort as text. Include the last second with or without a fractional part.
  const to = filter.swissDays === '1' && filter.to ? swissToUtc(filter.to + 'T23:59:59')?.replace('.000Z', 'Z') : filter.to;
  if (from === null || (filter.to && !to)) throw new RequestError(400, 'Invalid Swiss calendar day');
  const stored = { sourceId: filter.source, accountId: filter.account, assetId: filter.asset, from, to, text: filter.q, noted: notedWith(db, filter.q) };
  const filtered = Object.values({ ...stored, noted: null }).some(Boolean);
  const { view } = p;
  if (filtered && !filter.kind && !filter.category && !view) return { context, ...listEntries(db, { ...stored, ...page }) };
  // The database does not know the effective kind, and all entries are in memory: here the page is cut from the list.
  let rows: Entry[] = filtered ? listEntries(db, stored).rows : [...allEntries(db)].reverse();
  if (filter.kind) rows = rows.filter((entry) => effectiveKind(context, entry) === filter.kind);
  if (filter.category) {
    const { category } = filter;
    rows = rows.filter((entry) => (category === INVESTED ? isInvested(context, entry) : spentOn(context, entry) === category));
  }
  if (view) {
    const leftOut = viewCheck(db, view);
    rows = rows.filter((entry) => !leavesOutEntry(leftOut, entry));
  }
  return { context, total: rows.length, rows: page ? rows.slice(page.offset, page.offset + page.limit) : rows };
}

/** Something like a formula behind a character at which a spreadsheet may split the line, quotes or not. */
const INNER_FORMULA = /([;,\t\r\n])((?:[^\S\t\r\n]|")*)(?=[=+\-@])/g;

/**
 * One CSV cell: quoted when needed; text starting like a formula (also after leading spaces or line breaks) or with a
 * tab or line break gets a leading apostrophe. So does a formula further in: a spreadsheet set to another separator (Swiss
 * Excel: semicolons) splits there, and would run what somebody wrote into a payment.
 */
export function cell(value: string | number | null, text = true, separator = ','): string {
  let result = value === null ? '' : String(value);
  if (text) {
    result = result.replace(INNER_FORMULA, (whole, sign: string, between: string) => (sign === separator ? whole : `${sign}${between}'`));
    if (/^(\s*[=+\-@]|[\t\r\n])/.test(result)) result = `'${result}`;
  }
  return /["\n\r]/.test(result) || result.includes(separator) ? `"${result.replace(/"/g, '""')}"` : result;
}

function csvLine(row: TransactionRow): string {
  return [
    cell(row.time),
    cell(row.sourceName),
    cell(row.accountName),
    cell(row.kind),
    cell(row.originalKind),
    cell(row.symbol),
    cell(row.amount, false),
    cell(row.value, false),
    cell(row.txHash),
    cell(row.note),
    cell(row.entryId),
    cell(row.userNote),
  ].join(',');
}

function entryOr404(db: Db, entryId: unknown): Entry {
  const entry = typeof entryId === 'string' ? getEntry(db, entryId) : null;
  if (!entry) throw new RequestError(404, 'Unknown entry');
  return entry;
}

/**
 * Confirming `outs` with `into` must give valid transfers (transferProblem) in one of two shapes: one withdrawal with
 * one or more deposits that add up to at most its amount (a single deposit may be larger: the extra counts as a
 * deposit), or several withdrawals of one account that paid one deposit together, none of them paired with another
 * deposit. A deposit belongs to one such transfer only. Every stored confirmed link counts, also one that is inactive
 * now (its entry ignored), because it becomes active again when the override is removed.
 */
function checkConfirmable(db: Db, outs: Entry[], into: Entry): void {
  if (new Set(outs.map((out) => out.accountId)).size > 1) {
    throw new RequestError(400, 'A deposit can only be funded from one account. Select withdrawals from the same account only.');
  }
  if (outs.length > 1 && !everyWithdrawalNeeded(outs, into)) {
    throw new RequestError(400, 'The deposit doesn\'t need all of these withdrawals. Select only the ones that funded it.');
  }
  const byId = new Map(engineEntries(db).map((entry) => [entry.id, entry]));
  for (const out of outs) {
    const problem = transferProblem(byId.get(out.id), byId.get(into.id));
    if (problem) throw new RequestError(400, problem);
  }
  const links = listTransferLinks(db).filter((link) => link.state === 'confirmed');
  const chosen = new Set(outs.map((out) => out.id));
  if (links.some((link) => link.inEntryId === into.id && !chosen.has(link.outEntryId))) {
    throw new RequestError(400, 'This deposit is already paired with another withdrawal. Unlink that pair on the deposit first, then select all withdrawals that funded it.');
  }
  for (const out of outs) {
    const paired = links
      .filter((link) => link.outEntryId === out.id && link.inEntryId !== into.id)
      // An inactive link may hold a corrected (even negative) amount: it still reserves its size.
      .map((link) => new Big(byId.get(link.inEntryId)?.amount ?? getEntry(db, link.inEntryId)!.amount).abs().toFixed());
    if (paired.length === 0) continue;
    if (outs.length > 1) throw new RequestError(400, 'One of these withdrawals is already paired with another deposit. Unlink that pair first.');
    // A withdrawal that pays a deposit together with others cannot also pay further deposits.
    const inGroup = links.some((link) => link.outEntryId === out.id && links.some((other) => other.inEntryId === link.inEntryId && other.outEntryId !== out.id));
    if (inGroup) throw new RequestError(400, 'This withdrawal funded a deposit together with others. Unlink that group first.');
    if (new Big(sumQuantity([...paired, into.amount])).gt(new Big(out.amount).abs())) {
      throw new RequestError(400, 'The deposits linked to this withdrawal would add up to more than it sent. Unlink the wrong deposit first.');
    }
  }
}

/** Rejecting only part of a confirmed group would leave the rest paying the deposit alone: the whole group or nothing. */
function checkRejectable(db: Db, outs: Entry[], into: Entry): void {
  const group = listTransferLinks(db).filter((link) => link.inEntryId === into.id && link.state === 'confirmed');
  const member = (link: TransferLink) => outs.some((out) => out.id === link.outEntryId);
  if (group.length > 1 && group.some(member) && !group.every(member)) {
    throw new RequestError(400, 'This withdrawal is part of a confirmed group. Unlink the group first.');
  }
}

/** Overrides and links change the engine input: recompute, but keep the stored decision if the engine fails. */
async function recomputeAfterChange(sync: SyncService, log: FastifyBaseLogger): Promise<void> {
  await sync.recompute().catch((error: unknown) => log.error({ err: error }, 'Recompute failed'));
}

export const transactionsRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  /** `query`: also of its view, in which money from outside of it is a deposit and no transfer. */
  const portfolio = (currency: string | undefined, query?: TransactionsQuery) => loadPortfolio(deps.db, currencyOf({ currency }, deps.db), deps.config.now(), viewOf(query));

  /** Answers kept until the data changes (api/answerCache.ts). */
  const kept = routeAnswers(deps.db, deps.config.now);

  defineRoute(app, 'transactions', async (request) =>
    kept('transactions', request, () => {
      const p = portfolio(request.query.currency, request.query);
      const offset = integer(request.query.offset, 0, Number.MAX_SAFE_INTEGER);
      const limit = integer(request.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
      const { context, total, rows } = query(deps.db, p, request.query, { offset, limit });
      return { currency: p.currency, total, offset, rows: rows.map((entry) => transactionRow(context, entry)) };
    }),
  );

  defineRoute(app, 'operations', async (request) =>
    kept('operations', request, () => {
      const p = portfolio(request.query.currency, request.query);
      const offset = integer(request.query.offset, 0, Number.MAX_SAFE_INTEGER);
      const limit = integer(request.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
      const { context, kinds, found } = operations(deps.db, p, request.query);
      const page = found.slice(offset, offset + limit).map(({ time, entries }) => ({ time, rows: entries.map((entry) => transactionRow(context, entry)) }));
      return { currency: p.currency, total: found.length, offset, kinds, operations: page };
    }),
  );

  defineRoute(app, 'transactionsCsv', async (request, reply) => {
    const p = portfolio(request.query.currency, request.query);
    const { context, rows } = query(deps.db, p, request.query);
    const header = `time,source,account,kind,original_kind,asset,amount,value_${p.currency.toLowerCase()},tx_hash,note,entry_id,my_note`;
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="transactions.csv"');
    return [header, ...rows.map((entry) => csvLine(transactionRow(context, entry)))].join('\n') + '\n';
  });

  defineRoute(app, 'setOverride', async (request) => {
    const entry = entryOr404(deps.db, request.params.entryId);
    const { kindOverride, chfValueOverride, ignored } = request.body ?? {};
    if (kindOverride !== null && !(RAW_ENTRY_KINDS as readonly unknown[]).includes(kindOverride)) throw new RequestError(400, 'Unknown or not allowed kind');
    if (chfValueOverride !== null && (typeof chfValueOverride !== 'number' || !Number.isFinite(chfValueOverride))) {
      throw new RequestError(400, 'chfValueOverride must be a number or null');
    }
    if (typeof ignored !== 'boolean') throw new RequestError(400, 'ignored must be true or false');
    const override = { entryId: entry.id, kindOverride: kindOverride as EntryKind | null, chfValueOverride, ignored };
    setOverride(deps.db, override);
    await recomputeAfterChange(deps.sync, request.log);
    return { override };
  });

  /** Changes no number: nothing is computed again. */
  defineRoute(app, 'setNote', async (request) => {
    const entry = entryOr404(deps.db, request.params.entryId);
    const text: unknown = request.body?.note;
    if (typeof text !== 'string') throw new RequestError(400, 'note must be a text');
    const note = text.replace(/\s+/g, ' ').trim();
    if (note.length > MAX_NOTE) throw new RequestError(400, `A note has at most ${MAX_NOTE} characters`);
    const p = portfolio(undefined);
    const whole = operationsIn(p, transactionContext(deps.db, p), allEntries(deps.db)).find((operation) => operation.entries.some((item) => item.id === entry.id));
    const entries = whole?.entries ?? [entry];
    const previous = request.body.previous;
    if (previous !== undefined) {
      const notes = listNotes(deps.db);
      const current = operationNote(entries.map((item) => notes.get(item.id)));
      if (current !== previous && current !== note) throw new RequestError(409, 'This note was changed elsewhere. Copy your text and reload before editing it again.');
    }
    setNote(deps.db, entries, note);
    return { ok: true as const };
  });

  defineRoute(app, 'deleteOverride', async (request) => {
    const entry = entryOr404(deps.db, request.params.entryId);
    deleteOverride(deps.db, entry.id);
    await recomputeAfterChange(deps.sync, request.log);
    return { ok: true as const };
  });

  defineRoute(app, 'transferReview', async (request) => {
    const p = portfolio(request.query.currency);
    const context = transactionContext(deps.db, p);
    const row = (id: string) => {
      const entry = getEntry(deps.db, id);
      return entry ? transactionRow(context, entry) : null;
    };
    const candidates = p.meta.reviewCandidates.flatMap((candidate) => {
      const out = row(candidate.outEntryId);
      const options = candidate.inEntryIds.map(row).filter((item): item is TransactionRow => item !== null);
      const group = candidate.outEntryIds?.map(row).filter((item): item is TransactionRow => item !== null) ?? null;
      // A group whose entries are gone (a source removed since the last recompute) is left out until the next one.
      if (group && (group.length !== candidate.outEntryIds!.length || options.length !== 1)) return [];
      return out ? [{ out, options, group }] : [];
    });
    const links = listTransferLinks(deps.db).flatMap((link) => {
      const out = row(link.outEntryId);
      const into = row(link.inEntryId);
      return out && into ? [{ link, out, in: into }] : [];
    });
    const oversold = p.meta.oversold.map((item): OversoldRow => {
      const account = p.accounts.get(item.accountId);
      return {
        accountId: item.accountId,
        accountName: account?.name ?? item.accountId,
        sourceName: p.sources.find((source) => source.id === account?.sourceId)?.name ?? '',
        assetId: item.assetId,
        symbol: symbolOf(p, item.assetId),
        quantity: item.quantity,
        firstTime: item.firstTime,
        firstEntryId: item.firstEntryId,
      };
    });
    return { currency: p.currency, candidates, links, oversold };
  });

  defineRoute(app, 'setTransferLink', async (request) => {
    const { outEntryId, inEntryId, state } = request.body ?? {};
    if (state !== 'confirmed' && state !== 'rejected') throw new RequestError(400, 'state must be confirmed or rejected');
    const out = entryOr404(deps.db, outEntryId);
    const into = entryOr404(deps.db, inEntryId);
    if (state === 'confirmed') checkConfirmable(deps.db, [out], into);
    else checkRejectable(deps.db, [out], into);
    setTransferLink(deps.db, { outEntryId: out.id, inEntryId: into.id, state });
    await recomputeAfterChange(deps.sync, request.log);
    return { ok: true as const };
  });

  defineRoute(app, 'setTransferGroup', async (request) => {
    const { outEntryIds, inEntryId, state } = request.body ?? {};
    if (state !== 'confirmed' && state !== 'rejected') throw new RequestError(400, 'state must be confirmed or rejected');
    // As many withdrawals as the matcher may offer as a group.
    const valid = Array.isArray(outEntryIds) && outEntryIds.every((id) => typeof id === 'string');
    if (!valid || outEntryIds.length === 0 || outEntryIds.length > GROUP_CANDIDATES || new Set(outEntryIds).size !== outEntryIds.length) {
      throw new RequestError(400, `Pick 1 to ${GROUP_CANDIDATES} different withdrawals`);
    }
    const outs = outEntryIds.map((id) => entryOr404(deps.db, id));
    const into = entryOr404(deps.db, inEntryId);
    if (state === 'confirmed') checkConfirmable(deps.db, outs, into);
    else checkRejectable(deps.db, outs, into);
    deps.db.transaction(() => {
      for (const out of outs) setTransferLink(deps.db, { outEntryId: out.id, inEntryId: into.id, state });
    })();
    await recomputeAfterChange(deps.sync, request.log);
    return { ok: true as const };
  });

  defineRoute(app, 'deleteTransferLink', async (request) => {
    const { outEntryId, inEntryId } = request.params;
    const links = listTransferLinks(deps.db);
    const confirmed = links.some((link) => link.outEntryId === outEntryId && link.inEntryId === inEntryId && link.state === 'confirmed');
    // Unlinking one withdrawal of a group unlinks the whole group: what is left would no longer pay the deposit.
    const group = confirmed ? links.filter((link) => link.inEntryId === inEntryId && link.state === 'confirmed') : [{ outEntryId, inEntryId }];
    deps.db.transaction(() => {
      for (const link of group) deleteTransferLink(deps.db, link.outEntryId, link.inEntryId);
    })();
    await recomputeAfterChange(deps.sync, request.log);
    return { ok: true as const };
  });
};
