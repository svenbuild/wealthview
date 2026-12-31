// The holdings in their groups (Bank, Invest, Crypto), each under a line with its sum that opens the view of the same name.
import type { DisplayCurrency, HoldingPlace, RangeQuery, ViewFilter, ViewGroup } from '@wealthview/shared';
import { viewQuery } from '@wealthview/shared';
import { askAhead } from '../../api/early';
import { GROUP_NAMES, useViews } from '../../api/views';
import { formatPercent } from '../format';
import { Icon } from '../layout/icons';
import { Value } from '../Value';

type Held = Pick<HoldingPlace, 'group'> & { value: number | null };

/** The groups that hold something, the largest first. */
export function groupsOf<T extends Held>(rows: T[]): { group: ViewGroup; rows: T[]; value: number }[] {
  return (Object.keys(GROUP_NAMES) as ViewGroup[])
    .map((group) => {
      const own = rows.filter((row) => row.group === group);
      return { group, rows: own, value: own.reduce((sum, row) => sum + (row.value ?? 0), 0) };
    })
    .filter((item) => item.rows.length > 0)
    .sort((a, b) => b.value - a.value);
}

export function GroupHead({ group, value, pct, share, currency, query }: { group: ViewGroup; value: number; /** What it made in the range. */ pct: number | null; share: number | null; currency: DisplayCurrency; query?: RangeQuery }) {
  const { show } = useViews();
  const view: ViewFilter = { group, without: [] };
  const aim = query ? () => askAhead('overview', { query: { ...query, ...viewQuery(view), without: undefined } }) : undefined;
  return (
    <button type="button" className="group-head" onPointerDown={aim} onClick={() => (show(view), window.scrollTo({ top: 0 }))}>
      <span className="group-name">
        <b>{GROUP_NAMES[group]}</b>
        <Icon name="Chevron" size={14} />
      </span>
      <span className="group-share num">{share === null ? '' : formatPercent(share, 1)}</span>
      <span className="group-value">
        <Value value={value} format="money" currency={currency} />
        {pct === null ? null : (
          <small>
            <Value value={pct} format="percent" signed />
          </small>
        )}
      </span>
    </button>
  );
}
