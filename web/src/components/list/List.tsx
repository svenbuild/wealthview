// Rows like the holdings list: a round icon (asset logo), a bold title over a muted line, and on the right a figure
// over a small second figure. A row is a button (opens a sheet) or plain. Long lists show their first rows
// and "Show all".
import type { ReactNode } from 'react';
import { useShortened } from '../bars/BarRows';

interface ListRowProps {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  endSub?: ReactNode;
  /** The row is a button (e.g. opens the entry editor). */
  onClick?(): void;
  /** The button opens or closes what is under the row. */
  expanded?: boolean;
  /** Accessible name of a button row. */
  label?: string;
  /** Extra class of the row (e.g. "muted" for an ignored entry). */
  className?: string;
}

export function ListRow({ icon, title, sub, end, endSub, onClick, expanded, label, className }: ListRowProps) {
  const content = (
    <>
      {icon ?? null}
      <span className="list-row-main">
        <b>{title}</b>
        {sub ? <small>{sub}</small> : null}
      </span>
      {end !== undefined || endSub !== undefined ? (
        <span className="list-row-end">
          {end}
          {endSub !== undefined ? <small>{endSub}</small> : null}
        </span>
      ) : null}
    </>
  );
  const names = ['list-row', icon ? '' : 'no-icon', className ?? ''].filter(Boolean).join(' ');
  if (onClick) {
    return (
      <button type="button" className={names} aria-label={label} aria-expanded={expanded} onClick={onClick}>
        {content}
      </button>
    );
  }
  return <div className={names}>{content}</div>;
}

interface ShortListProps<T> {
  rows: T[];
  rowKey(row: T): string;
  render(row: T): ReactNode;
  /** First rows shown before "Show all". */
  limit?: number;
  empty?: string;
}

/** A list of rows, shortened to `limit` with a "Show all" button. */
export function ShortList<T>({ rows, rowKey, render, limit, empty = 'Nothing yet' }: ShortListProps<T>) {
  const [visible, showAll] = useShortened(rows, limit);
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  return (
    <>
      <ul className="list">
        {visible.map((row) => (
          <li key={rowKey(row)}>{render(row)}</li>
        ))}
      </ul>
      {showAll}
    </>
  );
}
