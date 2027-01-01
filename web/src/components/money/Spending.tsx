// What the money of a month went to, as bars; a tap shows the bookings. What was put into investments stands apart: it
// was not spent.
import { useState } from 'react';
import type { MoneyResponse } from '@wealthview/shared';
import { useOperationsAhead } from '../../api/ahead';
import { WayIcon } from '../AssetIcon';
import { BarRows } from '../bars/BarRows';
import { Section } from '../layout/Page';
import type { IconName } from '../layout/icons';
import { ListRow } from '../list/List';
import { Value } from '../Value';
import { CategoriesSheet } from './CategoriesSheet';

const ICONS: Record<string, IconName> = { food: 'Food', transport: 'Transport', shopping: 'Shopping', subscriptions: 'Sync', leisure: 'Leisure', fixed: 'Home', people: 'Shared', cash: 'Cash' };

/** Its first and last day, for the list of bookings. */
function span(month: string): { from: string; to: string } {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
  return { from: `${month}-01`, to: last };
}

export function Spending({ data, month, shops, onShops, onChanged }: { shops: number; onShops(): void;  data: MoneyResponse; month: MoneyResponse['monthly'][number]; onChanged(): void }) {
  const [editing, setEditing] = useState(false);
  const { currency, categories } = data;
  const rows = data.spending
    .filter((row) => row.month === month.month)
    .map((row) => ({ key: row.category, label: categories.find((item) => item.id === row.category)?.name ?? row.category, value: row.value, share: month.out > 0 && row.value > 0 ? row.value / month.out : null }))
    .sort((a, b) => b.value - a.value);
  const filterOf = (category: string) => ({ category, ...span(month.month) });
  useOperationsAhead(rows.map((row) => filterOf(row.key)));
  return (
    <Section
      title="Where it went"
      className="side"
      info="Transactions are sorted by shop name. Is one wrong? Open the transaction and pick another category. It then applies to every transaction with that shop."
      aside={
        <button type="button" className="quiet" onClick={() => setEditing(true)}>
          Categories
        </button>
      }
    >
      <BarRows
        rows={rows}
        format="money"
        currency={currency}
        icon={(row) => <WayIcon name={ICONS[row.key] ?? 'More'} size={24} />}
        linkTo={(row) => `/transactions?${new URLSearchParams(filterOf(row.key))}`}
        empty="No spending this month"
      />
      {shops > 0 ? <ListRow className="rest" icon={<WayIcon name="More" size={24} />} title={shops === 1 ? '1 shop to sort' : `${shops} shops to sort`} sub="Tell WealthView once what it is" onClick={onShops} /> : null}
      {Math.abs(month.invested) >= 0.005 ? (
        <ListRow className="rest" icon={<WayIcon name="Investments" size={24} />} title={month.invested > 0 ? 'Invested' : 'Withdrawn from investments'} sub="Not counted as spending" end={<Value value={Math.abs(month.invested)} format="money" currency={currency} />} />
      ) : null}
      {editing ? <CategoriesSheet categories={categories} onClose={() => setEditing(false)} onChanged={onChanged} /> : null}
    </Section>
  );
}
