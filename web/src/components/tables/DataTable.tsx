// Thin-lined table. Numbers right-aligned with tabular figures. Wide tables scroll inside their own box (never the
// page) and keep the first column in view. Optional totals row.
import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface Column<T> {
  key: string;
  label: string;
  align?: 'left' | 'right';
  render(row: T): ReactNode;
  /** Cell of the totals row at the bottom (shown when any column has one). */
  total?: ReactNode;
  /** Leave the column out on phones, so the important ones fit without scrolling. */
  hideOnPhone?: boolean;
}

function cellClass<T>(column: Column<T>): string | undefined {
  const names = [column.align === 'right' ? 'num' : '', column.hideOnPhone ? 'hide-phone' : ''].filter(Boolean);
  return names.length ? names.join(' ') : undefined;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey(row: T): string;
  /** Text when there are no rows. */
  empty?: string;
}

export function DataTable<T>({ columns, rows, rowKey, empty = 'No data' }: DataTableProps<T>) {
  const overflowing = useOverflow();
  const hasTotals = columns.some((item) => item.total !== undefined);

  return (
    <div>
      {overflowing.wide ? <p className="table-more">Scroll sideways for more columns</p> : null}
      <div
        className="table-box"
        ref={overflowing.ref}
        // A table wider than the screen scrolls sideways: focusable so the keyboard can scroll it too.
        {...(overflowing.wide ? { tabIndex: 0, role: 'region', 'aria-label': 'Table, scrolls sideways' } : {})}
      >
        <table className="data-table">
          <thead>
            <tr>
              {columns.map((item) => (
                <th key={item.key} className={cellClass(item)}>
                  {item.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="table-empty">
                  {empty}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((item) => (
                    <td key={item.key} className={cellClass(item)}>
                      {item.render(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
          {hasTotals && rows.length > 0 ? (
            <tfoot>
              <tr>
                {columns.map((item) => (
                  <td key={item.key} className={cellClass(item)}>
                    {item.total}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </div>
  );
}

/** Whether the table box is narrower than its table: checked whenever the box or the table changes size. */
function useOverflow() {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const check = () => setWide(box.scrollWidth > box.clientWidth + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return { ref, wide };
}
