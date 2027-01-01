// Investments: what coins, funds and shares have made. The gain and the sum behind it, its course, each investment with
// what was paid in and what it made, and the gain per year. No money at a bank counts (that is Money).
import { useState } from 'react';
import { Link } from 'react-router';
import type { DisplayCurrency, InvestmentRow, InvestmentsResponse, ViewGroup } from '@wealthview/shared';
import { useAssetsAhead } from '../../api/ahead';
import { askAhead } from '../../api/early';
import { useRangeQuery } from '../../api/query';
import { useSteadyApi } from '../../api/useApi';
import { GROUP_NAMES, useViews } from '../../api/views';
import { AssetIcon } from '../../components/AssetIcon';
import { accountLink, assetPath } from '../../components/assetPath';
import { BarRows } from '../../components/bars/BarRows';
import { TimeChart } from '../../components/charts/TimeChart';
import { Counted } from '../../components/Counted';
import { BigValue, ChartPlaceholder, FeeSwitch, HeroNote, rangeNote, TabHero } from '../../components/hero/Hero';
import { Icon } from '../../components/layout/icons';
import { PageState, Section, TabPage } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { RangeSelector } from '../../components/layout/Toggles';
import { COLUMNS_QUERY, useChartHeight, useMedia } from '../../components/layout/useNarrow';
import { groupsOf } from '../../components/list/groups';
import { ListRow } from '../../components/list/List';
import { matchingPct } from '../../components/derive';
import { sortRows } from '../../components/list/sort';
import { INCOMPLETE, Marker } from '../../components/Marker';
import { SourceLogo } from '../../components/SourceLogo';
import { Sum, type SumLine } from '../../components/Sum';
import { Value } from '../../components/Value';

const DASHED = ['paidIn'];

export default function InvestmentsPage() {
  const { query, setRange } = useRangeQuery();
  const { data, loading, error, waiting } = useSteadyApi('investments', { query });
  const height = useChartHeight(190, 280);
  useAssetsAhead(sortRows(data?.rows.filter((row) => !row.account) ?? [], ORDERS.value.of).map((row) => row.assetId));
  return (
    <TabPage>
      <Counted items={data?.counted ?? []} />
      <TabHero
        label="Gain"
        ready={data !== null}
        waiting={waiting}
        value={data ? <BigValue value={data.gain.value} currency={data.currency} signed /> : null}
        line={
          data ? (
            <>
              <div className="note-row">
                <HeroNote>
                  {data.gain.pct === null ? null : (
                    <>
                      <Value value={data.gain.pct} format="percent" signed />{' '}
                    </>
                  )}
                  {rangeNote(data.range)}
                </HeroNote>
                <FeeSwitch />
              </div>
              <Sum lines={sumLines(data)} currency={data.currency} />
            </>
          ) : null
        }
        range={<RangeSelector value={query.range} onChange={setRange} data={data} changes={data?.ranges} onAim={(range) => askAhead('investments', { query: { ...query, range } })} />}
        chartHeight={height}
        bleed
        chart={
          data && data.chart.days.length > 1 ? (
            <TimeChart data={data.chart} format="money" currency={data.currency} dashed={DASHED} height={height} />
          ) : (
            <ChartPlaceholder height={height}>The chart appears once there are two days of history.</ChartPlaceholder>
          )
        }
      />
      <PageState loading={loading} error={error} quiet />
      {data ? <List data={data} /> : null}
      {data && data.years.length > 1 ? (
        <Section title="Gain per year" className="side fill">
          <BarRows rows={data.years.map(({ year, gain }) => ({ key: year, label: year, value: gain, share: null }))} format="money" currency={data.currency} diverging showShare={false} />
        </Section>
      ) : null}
    </TabPage>
  );
}

function sumLines({ sum, range }: InvestmentsResponse): SumLine[] {
  const whole = range.key === 'ALL';
  return [
    { label: whole || range.key !== 'custom' ? 'Value today' : 'Value at the end', value: sum.value },
    ...(whole || sum.before === 0 ? [] : [{ label: 'Value at the start', value: sum.before, minus: true }]),
    ...(sum.dividends ? [{ label: 'Dividends', value: sum.dividends, info: 'Paid out to your bank. Staking rewards are already included in the value.' }] : []),
    ...(sum.fees ? [{ label: 'Fees, not included', value: sum.fees }] : []),
    // More taken out than paid in: it adds to the sum.
    sum.paidIn < 0 ? { label: 'Withdrawn', value: -sum.paidIn } : { label: 'Paid in', value: sum.paidIn, minus: true, info: 'Minus what you withdrew.' },
  ];
}

const ORDERS = {
  value: { label: 'Value', of: (row: InvestmentRow) => row.value },
  gain: { label: 'Gain', of: (row: InvestmentRow) => row.gain },
  loss: { label: 'Loss', of: (row: InvestmentRow) => (row.gain === null ? null : -row.gain) },
  paidIn: { label: 'Paid in', of: (row: InvestmentRow) => row.paidIn },
};
type Order = keyof typeof ORDERS;

function List({ data }: { data: InvestmentsResponse }) {
  const [order, setOrder] = useState<Order>('value');
  const table = useMedia(COLUMNS_QUERY);
  const { currency } = data;
  const groups = groupsOf(data.rows);
  if (groups.length === 0) return <p className="empty">No investments yet</p>;
  return (
    <Section
      title="Your holdings"
      info="Each with its gain since you bought it, regardless of the selected period."
      aside={
        <Select inline aria-label="Sort by" value={order} onChange={(event) => setOrder(event.target.value as Order)}>
          {Object.entries(ORDERS).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
      }
    >
      {table ? <Table data={data} groups={groups.map((group) => ({ ...group, rows: sortRows(group.rows, ORDERS[order].of) }))} /> : groups.map(({ group, rows, value }) => (
        <div key={group}>
          {groups.length > 1 ? <Head group={group} value={value} gain={rows.reduce((sum, row) => sum + (row.gain ?? 0), 0)} currency={currency} /> : null}
          <ul className="list">
            {sortRows(rows, ORDERS[order].of).map((row) => (
              <li key={row.account ? `${row.account.id}:${row.assetId}` : row.assetId}>
                <Held row={row} currency={currency} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!table && hasRest(data) ? <ListRow className="rest" title="Sold earlier, and cash" end={<Value value={data.rest} format="money" currency={currency} signed />} /> : null}
    </Section>
  );
}

const hasRest = ({ rest }: InvestmentsResponse) => Math.abs(rest) >= 0.005;

/** On a wide screen: paid in, gain, gain in percent and value in columns of their own, for the kinds as for what they hold. */
function Table({ data, groups }: { data: InvestmentsResponse; groups: ReturnType<typeof groupsOf<InvestmentRow>> }) {
  const { currency } = data;
  const { show } = useViews();
  const cells = (paidIn: number | null, gain: number | null, pct: number | null, value: number | null) => (
    <>
      <Cell label="paid in" value={paidIn} currency={currency} />
      <Cell label="gain" value={gain} currency={currency} signed />
      <span className="num">{pct === null ? null : <Value value={pct} format="percent" signed />}</span>
      <Cell label="value" value={value} currency={currency} />
    </>
  );
  const sum = (rows: InvestmentRow[], of: (row: InvestmentRow) => number | null) => rows.reduce((total, row) => total + (of(row) ?? 0), 0);
  return (
    <div className="invested">
      <div className="invested-titles" aria-hidden="true">
        <span className="invested-wide" />
        <span>Paid in</span>
        <span>Gain</span>
        <span>Gain in %</span>
        <span>Value</span>
      </div>
      {groups.map(({ group, rows, value }) => {
        const gain = sum(rows, (row) => row.gain);
        return (
          <div key={group}>
            {groups.length > 1 ? (
              <button type="button" className="group-head" onClick={() => (show({ group, without: [] }), window.scrollTo({ top: 0 }))}>
                <span className="group-name">
                  <b>{GROUP_NAMES[group]}</b>
                  <Icon name="Chevron" size={14} />
                </span>
                {cells(sum(rows, (row) => row.paidIn), gain, matchingPct(gain, data.groups.find((item) => item.group === group)?.pct), value)}
              </button>
            ) : null}
            <ul className="list">
              {rows.map((row) => (
                <li key={row.account ? `${row.account.id}:${row.assetId}` : row.assetId}>
                  <Link to={row.account ? accountLink(row.account.id, row.assetId) : assetPath(row.assetId)} className="invested-row">
                    <HeldIcon row={row} />
                    <b>
                      <HeldName row={row} />
                    </b>
                    {cells(row.paidIn, row.gain, row.pct, row.value)}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {hasRest(data) ? (
        <div className="invested-row rest">
          <b className="invested-wide">Sold earlier, and cash</b>
          {cells(null, data.rest, null, null)}
        </div>
      ) : null}
    </div>
  );
}

/** Empty for nothing; the title of its column is said to a screen reader. */
function Cell({ label, value, currency, signed = false }: { label: string; value: number | null; currency: DisplayCurrency; signed?: boolean }) {
  return (
    <span className="num">
      {value === null ? null : (
        <>
          <span className="visually-hidden">{label} </span>
          <Value value={value} format="money" currency={currency} signed={signed} />
        </>
      )}
    </span>
  );
}

function HeldIcon({ row: { account, symbol } }: { row: InvestmentRow }) {
  return account ? <SourceLogo kind={account.sourceKind} size={32} account={account.name} accountId={account.id} /> : <AssetIcon symbol={symbol} />;
}

function HeldName({ row }: { row: InvestmentRow }) {
  return (
    <>
      {row.account ? row.account.name : row.symbol}
      {row.unpriced ? <Marker label="unpriced" /> : null}
      {row.priceStale ? <Marker label="stale" title={row.priceOff ? 'Last known price. Yahoo Finance is turned off in Settings' : 'The last price is more than 3 days old'} /> : null}
      {row.incomplete ? <Marker label="incomplete" title={INCOMPLETE} /> : null}
    </>
  );
}

/** The sum of a group; a tap shows only this group. */
function Head({ group, value, gain, currency }: { group: ViewGroup; value: number; gain: number; currency: DisplayCurrency }) {
  const { show } = useViews();
  return (
    <button type="button" className="group-head" onClick={() => (show({ group, without: [] }), window.scrollTo({ top: 0 }))}>
      <span className="group-name">
        <b>{GROUP_NAMES[group]}</b>
        <Icon name="Chevron" size={14} />
      </span>
      <span className="group-share num">
        <Value value={gain} format="money" currency={currency} signed />
      </span>
      <Value value={value} format="money" currency={currency} />
    </button>
  );
}

function Held({ row, currency }: { row: InvestmentRow; currency: DisplayCurrency }) {
  const { account } = row;
  const money = (value: number | null, signed = false) => <Value value={value} format="money" currency={currency} signed={signed} />;
  return (
    <Link to={account ? accountLink(account.id, row.assetId) : assetPath(row.assetId)} className="row-link">
      <ListRow
        icon={<HeldIcon row={row} />}
        title={<HeldName row={row} />}
        sub={account ? 'Cash' : row.paidIn === null ? null : row.paidIn < 0 ? <>taken out {money(-row.paidIn)}</> : <>paid in {money(row.paidIn)}</>}
        end={money(row.value)}
        endSub={
          row.gain === null ? undefined : (
            <>
              {money(row.gain, true)}
              {row.pct === null ? null : (
                <>
                  {' '}
                  <Value value={row.pct} format="percent" signed />
                </>
              )}
            </>
          )
        }
      />
    </Link>
  );
}
