// Money: what came in at the banks and what went out, month by month. What is left over and the sum behind it, the
// months as bars (a tap picks one), what the money went to, and the accounts with their balance.
import { useLayoutEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { DisplayCurrency, HoldingRow, MoneyResponse, MoneySums } from '@wealthview/shared';
import { useCurrency } from '../../api/currency';
import { moneyQuery } from '../../api/displayQuery';
import { useSteadyApi } from '../../api/useApi';
import { accountLink } from '../../components/assetPath';
import { Counted } from '../../components/Counted';
import { formatMonth, formatValue } from '../../components/format';
import { BigValue, TabHero } from '../../components/hero/Hero';
import { Icon } from '../../components/layout/icons';
import { PageHeader, PageState, Section, TabPage } from '../../components/layout/Page';
import { ListRow } from '../../components/list/List';
import { ShopsSheet } from '../../components/money/ShopsSheet';
import { Spending } from '../../components/money/Spending';
import { useAmountsHidden } from '../../components/privacy';
import { SourceLogo } from '../../components/SourceLogo';
import { Sum } from '../../components/Sum';
import { Value } from '../../components/Value';

/** Months side by side. */
const SHOWN = 12;

export default function MoneyPage() {
  const { currency } = useCurrency();
  const { data, loading, error, waiting, reload } = useSteadyApi('money', { query: moneyQuery({ currency }) });
  const accounts = useSteadyApi('assets', { query: { currency, group: 'bank' } });
  const shops = useSteadyApi('unknownShops');
  const [params, setParams] = useSearchParams();
  // Also the address a message on the phone opens.
  const asked = params.get('shop');
  const setAsked = (value: string | null) =>
    setParams(
      (current) => {
        if (value === null) current.delete('shop');
        else current.set('shop', value);
        return current;
      },
      { replace: true },
    );
  const months = data?.monthly ?? [];
  const wanted = months.findIndex((row) => row.month === params.get('month'));
  const index = wanted >= 0 ? wanted : months.length - 1;
  const month = months[index];
  const pick = (at: number) =>
    setParams(
      (current) => {
        if (at === months.length - 1) current.delete('month');
        else current.set('month', months[at]!.month);
        return current;
      },
      { replace: true },
    );
  const left = month ? leftOf(month) : null;
  const rows = accounts.data?.rows ?? [];
  if (data && months.every((row) => row.in === 0 && row.out === 0 && row.invested === 0 && row.returned === 0) && accounts.data && rows.length === 0) {
    return (
      <>
        <PageHeader title="Money" />
        <p className="empty">
          No bank connected yet. <Link to="/sources">Add one</Link> to see what comes in and goes out.
        </p>
      </>
    );
  }
  return (
    <TabPage>
      <Counted items={rows.flatMap((row) => (row.account ? [{ name: row.account.name, kind: row.account.sourceKind, accountId: row.account.id }] : []))} />
      <TabHero
        label="Left over"
        info="Everything that reached your bank accounts minus everything that left them, including what you invested. Only transfers between your own bank accounts don't count. For a shared account, only your half counts."
        ready={data !== null}
        waiting={waiting}
        value={data ? <BigValue value={left} currency={data.currency} signed /> : null}
        line={
          data && month ? (
            <>
              <div className="month-pick">
                <button type="button" aria-label="Previous month" disabled={index === 0} onClick={() => pick(index - 1)}>
                  <Icon name="Back" size={18} />
                </button>
                <b>{formatMonth(month.month)}</b>
                <button type="button" aria-label="Next month" disabled={index === months.length - 1} onClick={() => pick(index + 1)}>
                  <Icon name="Chevron" size={18} />
                </button>
              </div>
              <Sum
                currency={data.currency}
                lines={[
                  { label: 'In', value: month.in },
                  ...(month.returned ? [{ label: 'From investments', value: month.returned }] : []),
                  ...(month.interest ? [{ label: 'Interest', value: month.interest }] : []),
                  { label: 'Spent', value: month.out, minus: true },
                  ...(month.invested ? [{ label: 'Invested', value: month.invested, minus: true }] : []),
                  ...(month.fees ? [{ label: 'Bank fees', value: month.fees, minus: true }] : []),
                ]}
              />
            </>
          ) : null
        }
        chartHeight={270}
        chart={data ? <Months data={data} index={index} onPick={pick} /> : null}
      />
      <PageState loading={loading} error={error ?? accounts.error} quiet />
      {data && month ? <Spending data={data} month={month} shops={shops.data?.shops.length ?? 0} onShops={() => setAsked('')} onChanged={reload} /> : null}
      {rows.length > 0 ? <Accounts rows={rows} currency={accounts.data!.currency} /> : null}
      {asked !== null && shops.data && shops.confirmed ? (
        <ShopsSheet
          // The one asked about first.
          shops={[...shops.data.shops].sort((a, b) => Number(b.entryId === asked) - Number(a.entryId === asked))}
          categories={shops.data.categories}
          words={shops.data.words}
          onClose={() => {
            setAsked(null);
            shops.reload();
          }}
          onChanged={reload}
        />
      ) : null}
    </TabPage>
  );
}

const leftOf = (month: MoneySums) => month.in + month.returned + month.interest - month.out - month.invested - month.fees;

/** A month in whole francs that add up: everything that came in and went out, so that `left` is what stands as "Left over". */
export function wholeMonth(month: MoneySums) {
  const left = Math.round(leftOf(month));
  const all = Math.round(month.in + month.returned + month.interest);
  return { in: all, out: all - left, left };
}

/** Every month with its numbers: in upwards, out downwards, and what was left of it. The picked one stands out. */
function Months({ data, index, onPick }: { data: MoneyResponse; index: number; onPick(at: number): void }) {
  const hidden = useAmountsHidden();
  const { monthly, currency } = data;
  const row = useRef<HTMLDivElement>(null);
  const end = Math.min(monthly.length, Math.max(index + 1, Math.min(monthly.length, SHOWN), monthly.length - Math.floor((monthly.length - 1 - index) / SHOWN) * SHOWN));
  const start = Math.max(0, end - SHOWN);
  const shown = monthly.slice(start, end).map((month, at) => ({ month: month.month, at: start + at, ...wholeMonth(month) }));
  const most = Math.max(...shown.flatMap((month) => [month.in, month.out]), 1);
  const height = (value: number) => ({ height: hidden ? '50%' : `${(Math.max(0, value) / most) * 100}%` });
  // On a phone they are wider than the screen: the newest is in sight.
  useLayoutEffect(() => {
    if (row.current) row.current.scrollLeft = row.current.scrollWidth;
  }, [end]);
  const words = (value: number) => (hidden ? 'hidden' : formatValue(value, 'number', currency));
  return (
    <figure className="month-bars">
      <figcaption>
        <span className="in">In</span>, <span className="out">out</span> and what was left per month, {currency}
      </figcaption>
      <div ref={row}>
        {shown.map((month) => (
          <button key={month.month} type="button" aria-pressed={month.at === index} aria-label={`${formatMonth(month.month)}: in ${words(month.in)}, out ${words(month.out)}, left ${words(month.left)}`} onClick={() => onPick(month.at)}>
            <span className="in">
              <Value value={month.in} format="number" />
              <i style={height(month.in)} />
            </span>
            <span className="out">
              <i style={height(month.out)} />
              <Value value={month.out} format="number" />
            </span>
            <small>{formatMonth(month.month).slice(0, 3)}</small>
            <b>
              <Value value={month.left} format="number" signed />
            </b>
          </button>
        ))}
      </div>
    </figure>
  );
}

function Accounts({ rows, currency }: { rows: HoldingRow[]; currency: DisplayCurrency }) {
  const total = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
  return (
    <Section title="Accounts" className="side across" aside={<Value value={total} format="money" currency={currency} />}>
      <ul className="list">
        {rows.map((row) =>
          row.account ? (
            <li key={`${row.account.id}:${row.assetId}`}>
              <Link to={accountLink(row.account.id, row.assetId)} className="row-link">
                <ListRow
                  icon={<SourceLogo kind={row.account.sourceKind} size={32} account={row.account.name} accountId={row.account.id} />}
                  title={row.account.name}
                  sub={row.account.provider}
                  end={<Value value={row.value} format="money" currency={currency} />}
                  endSub={
                    row.symbol === currency ? undefined : (
                      <>
                        <Value value={row.quantity} format="number" symbol={row.symbol} /> {row.symbol}
                      </>
                    )
                  }
                />
              </Link>
            </li>
          ) : null,
        )}
      </ul>
    </Section>
  );
}
