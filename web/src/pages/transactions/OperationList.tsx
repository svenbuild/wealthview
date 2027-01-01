// The operations as rows grouped by day, their pages, and the sheets a tap opens (the entry editor, a manual entry).
// Used by Transactions and by the page of an account; the open entry and the page live in the URL of both.
import { useSearchParams } from 'react-router';
import type { DisplayCurrency, Operation, TransactionRow } from '@wealthview/shared';
import { PAGE_SIZE } from '../../api/displayQuery';
import { AssetIcon, WayIcon } from '../../components/AssetIcon';
import { formatClock, formatLongDay, swissDay } from '../../components/format';
import { ListRow } from '../../components/list/List';
import { useLateParams } from '../../components/manage/manage';
import { Marker } from '../../components/Marker';
import { SourceLogo } from '../../components/SourceLogo';
import { Value } from '../../components/Value';
import { EntryEditor } from './EntryEditor';
import { ManualEntrySheet } from './ManualEntrySheet';
import { describe } from './operation';
import './transactions.css';

/** One operation as a list row; a tap opens its sheet with all its parts. */
function OperationRow({ operation, currency, onOpen }: { operation: Operation; currency: DisplayCurrency; onOpen(row: TransactionRow): void }) {
  const { rows, time } = operation;
  const { main, title, note, icon, place, fee, amount, signed, second } = describe(operation, currency);
  const ignored = rows.every((row) => row.override?.ignored);
  const edited = rows.some((row) => row.override && (row.override.kindOverride !== null || row.override.chfValueOverride !== null || (row.override.ignored && !ignored)));
  return (
    <ListRow
      onClick={() => onOpen(main)}
      className={ignored ? 'muted' : undefined}
      icon={icon ? <WayIcon name={icon} /> : <AssetIcon symbol={main.symbol} />}
      title={
        <>
          <span className="visually-hidden">Open</span>{' '}
          {title}
          {ignored ? <Marker label="Ignored" tone="muted" /> : null}
          {edited ? <Marker label="Edited" /> : null}
        </>
      }
      sub={
        <>
          {note ? <span className="user-note">{note} · </span> : null}
          {/* First on the second line, so a long title never hides it on a phone. */}
          {main.origin ? <Marker label="Manual" tone="muted" title="Added manually" /> : null}
          <SourceLogo kind={main.sourceKind} size={14} accountId={main.accountId} /> {place}
          <span className="visually-hidden">, {formatLongDay(time)}</span>
          {/* The bank names the day only, for most bookings. */}
          {time.slice(11, 16) === '00:00' ? '' : `, ${formatClock(time)}`}
          {fee ? (
            <>
              , fee <Quantity amount={fee} currency={currency} />
            </>
          ) : null}
        </>
      }
      end={<Quantity amount={amount} currency={currency} signed={signed} />}
      endSub={second ? <Quantity amount={second} currency={currency} /> : undefined}
    />
  );
}

/** Longer names of assets are no ticker but the name of a fund or a share. */
const LONGEST_TICKER = 8;

function Quantity({ amount: { amount, symbol }, currency, signed = false }: { amount: { amount: number; symbol: string }; currency: DisplayCurrency; signed?: boolean }) {
  return (
    <span className="num">
      <Value value={amount} format="number" currency={currency} signed={signed} colored={false} symbol={symbol} />
      {/* The name of a fund is in the title. */}
      {symbol.length > LONGEST_TICKER ? null : <span className="unit"> {symbol}</span>}
    </span>
  );
}

/** Operations grouped by their Swiss day, in the order given (newest first). */
function byDay(operations: Operation[]): { day: string; operations: Operation[] }[] {
  const days: { day: string; operations: Operation[] }[] = [];
  for (const operation of operations) {
    const day = swissDay(operation.time);
    if (days.at(-1)?.day === day) days.at(-1)!.operations.push(operation);
    else days.push({ day, operations: [operation] });
  }
  return days;
}

export function OperationList({ operations, currency, onOpen }: { operations: Operation[]; currency: DisplayCurrency; onOpen(row: TransactionRow): void }) {
  return byDay(operations).map(({ day, operations: ofDay }) => (
    <div className="day" key={day}>
      <h3 className="day-head">{formatLongDay(day)}</h3>
      <ul className="list">
        {ofDay.map((operation) => (
          <li key={operation.rows[0]!.entryId}>
            <OperationRow operation={operation} currency={currency} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </div>
  ));
}

/** `onPage`: with the offset of the page to show, null for the first one. */
export function Pager({ total, offset, onPage }: { total: number; offset: number; onPage(offset: string | null): void }) {
  if (total <= PAGE_SIZE && offset === 0) return null;
  // From a page past the end (e.g. after an override shrank the list), Previous goes to the last page.
  const previous = Math.min(offset - PAGE_SIZE, Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE);
  return (
    <div className="pager">
      <button type="button" disabled={offset === 0} onClick={() => onPage(previous > 0 ? String(previous) : null)}>
        Previous
      </button>
      <span className="muted num">
        Page {Math.floor(offset / PAGE_SIZE) + 1} of {Math.ceil(total / PAGE_SIZE)}
      </span>
      <button type="button" disabled={offset + PAGE_SIZE >= total} onClick={() => onPage(String(offset + PAGE_SIZE))}>
        Next
      </button>
    </div>
  );
}

interface EntrySheetsProps {
  operations: Operation[];
  /** Entries outside of the list that can be opened too. */
  others?: TransactionRow[];
  currency: DisplayCurrency;
  /** A change was stored: the page reloads and shows the message. */
  onDone(message: string): void;
  /** A note was stored (null), or not: the sheet stays as it is. */
  onNote(problem: string | null): void;
}

/** The sheet the URL asks for: ?entry= the editor of an entry, ?manual= the form of a manual one, ?add=entry a new one. */
export function EntrySheets({ operations, others = [], currency, onDone, onNote }: EntrySheetsProps) {
  const [params, setParams] = useSearchParams();
  const changeLate = useLateParams();
  const show = (sheet: { entry?: string; manual?: string }) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of ['entry', 'manual', 'add']) next.delete(key);
      for (const [key, value] of Object.entries(sheet)) next.set(key, value);
      return next;
    });
  /** Closes the sheet that `key` = `value` opened, but not another one the user opened while its save was running. */
  const done = (key: 'entry' | 'manual' | 'add', value: string) => (message: string) => {
    changeLate((current) => {
      if (current.get(key) !== value) return null;
      current.delete(key);
      return current;
    });
    onDone(message);
  };
  const manual = params.get('manual');
  if (manual || params.get('add') === 'entry') {
    return <ManualEntrySheet key={manual ?? 'new'} editId={manual} onClose={() => show({})} onDone={manual ? done('manual', manual) : done('add', 'entry')} />;
  }
  const rows = [...operations.flatMap((operation) => operation.rows), ...others];
  const findRow = (entryId: string) => rows.find((row) => row.entryId === entryId);
  const editing = findRow(params.get('entry') ?? '');
  if (!editing) return null;
  return (
    <EntryEditor
      key={editing.entryId}
      row={editing}
      parts={operations.find((operation) => operation.rows.includes(editing))?.rows ?? [editing]}
      group={rows.filter((row) => row.groupId === editing.groupId)}
      currency={currency}
      findRow={findRow}
      onClose={() => show({})}
      onShow={(row) => show({ entry: row.entryId })}
      onEditManual={(id) => show({ manual: id })}
      onDone={done('entry', editing.entryId)}
      onNote={onNote}
    />
  );
}
