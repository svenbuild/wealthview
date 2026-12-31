// Horizontal bar rows (what the money went to, the gain per year).
// Desktop: label | bar | value | share in one line. Phone: label, value and share on top, the bar below.
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { BarRow, DisplayCurrency } from '@wealthview/shared';
import { formatPercent, formatSigned, formatValue, isPrivate, toneClass, type ValueFormat } from '../format';
import { useAmountsHidden } from '../privacy';

interface BarRowsProps {
  rows: BarRow[];
  format: ValueFormat;
  currency?: DisplayCurrency;
  /** Diverging bars: positive green to the right, negative red. */
  diverging?: boolean;
  /** Show the share column. Default true when rows carry shares. */
  showShare?: boolean;
  /** Before the label. */
  icon?(row: BarRow): ReactNode;
  /** Link of a row label (e.g. the asset page), null = plain text. */
  linkTo?(row: BarRow): string | null;
  /** Text when there are no rows. */
  empty?: string;
}

export function BarRows({ rows, format, currency, diverging = false, showShare, icon, linkTo, empty = 'No data' }: BarRowsProps) {
  const hidden = useAmountsHidden() && isPrivate(format);
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  const max = Math.max(...rows.map((row) => Math.abs(row.value)), 0) || 1;
  const withShare = showShare ?? rows.some((row) => row.share !== null);
  // Diverging bars grow from the middle only when there is a loss to show; all gains use the full width.
  const centered = diverging && rows.some((row) => row.value < 0);
  const percent = (value: number) => `${(Math.abs(value) / max) * (centered ? 50 : 100)}%`;

  return (
    <div className={`bar-list ${withShare ? 'with-share' : ''} ${centered ? 'diverging' : ''} ${icon ? 'with-icons' : ''}`.trim()}>
      {rows.map((row) => {
        const tone = diverging ? toneClass(row.value) : '';
        const valueTone = hidden ? 'masked' : tone;
        const href = linkTo?.(row) ?? null;
        const fill = centered
          ? { [row.value < 0 ? 'right' : 'left']: '50%', width: percent(row.value) }
          : { left: 0, width: percent(row.value) };
        return (
          <div className="bar-item" key={row.key}>
            <span className="bar-name" title={row.label}>
              {icon?.(row) ?? null}
              {href ? <Link to={href}>{row.label}</Link> : <span>{row.label}</span>}
            </span>
            <span className="bar-rail" aria-hidden="true">
              <span className={`bar-fill-${tone || 'neutral'}`} style={fill} />
            </span>
            <span className={`bar-value num ${valueTone}`.trim()}>{diverging ? formatSigned(row.value, format, currency) : formatValue(row.value, format, currency)}</span>
            {withShare ? <span className="bar-share num muted">{row.share === null ? '' : formatPercent(row.share, 1)}</span> : null}
          </div>
        );
      })}
    </div>
  );
}

/** Lists the user opened in full: they are still open when the user comes back to the page. */
const opened = new Set<string>();

/**
 * The rows to show, and the "Show all" button to put under them (null when nothing is cut off). With a `name` the list
 * stays open until the app is closed.
 */
export function useShortened<T>(rows: T[], limit: number | undefined, name?: string): [T[], ReactNode] {
  const [all, setAll] = useState(name !== undefined && opened.has(name));
  const showAll = () => {
    if (name) opened.add(name);
    setAll(true);
  };
  // One or two hidden rows are not worth a button.
  if (limit === undefined || all || rows.length <= limit + 2) return [rows, null];
  return [rows.slice(0, limit), <ShowAllButton key="all" count={rows.length} onClick={showAll} />];
}

/** "Show all 23" under a shortened list. */
function ShowAllButton({ count, onClick }: { count: number; onClick(): void }) {
  return (
    <button type="button" className="small show-all" onClick={onClick}>
      Show all {count}
    </button>
  );
}
