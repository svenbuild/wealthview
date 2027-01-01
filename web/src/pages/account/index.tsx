// The page of an account, for one of its currencies: its balance over its course, what came in and went out per month,
// interest and fees, whether it matches what the bank says, and right below its bookings with their search and sheets.
import { useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { cashItem, sameView, type AccountDetailResponse, type DisplayCurrency, type ReconciliationRow } from '@wealthview/shared';
import { apiUrl } from '../../api/client';
import { accountQuery, bookingsQuery } from '../../api/displayQuery';
import { askAhead } from '../../api/early';
import { useRangeQuery } from '../../api/query';
import { useSteadyApi } from '../../api/useApi';
import { ALL_VIEW, useViews } from '../../api/views';
import { MonthBars } from '../../components/charts/MonthBars';
import { TimeChart } from '../../components/charts/TimeChart';
import { formatTime } from '../../components/format';
import { BigValue, ChartPlaceholder, Figures, Hero } from '../../components/hero/Hero';
import { BackLink } from '../../components/layout/BackLink';
import { Icon } from '../../components/layout/icons';
import { PageState, Section } from '../../components/layout/Page';
import { RangeSelector } from '../../components/layout/Toggles';
import { useChartHeight, useNarrow } from '../../components/layout/useNarrow';
import { ManagePage, Notice, StatusLabel, useKeptApi } from '../../components/manage/manage';
import { PickLogo } from '../../components/PickLogo';
import { SourceLogo } from '../../components/SourceLogo';
import { Value } from '../../components/Value';
import { SearchInput } from '../transactions/Filters';
import { EntrySheets, OperationList, Pager } from '../transactions/OperationList';

export default function AccountPage() {
  const { accountId = '', assetId = '' } = useParams();
  return <Account key={`${accountId} ${assetId}`} accountId={accountId} assetId={assetId} />;
}

function Account({ accountId, assetId }: { accountId: string; assetId: string }) {
  const { query, setRange } = useRangeQuery();
  const params = { accountId, assetId };
  const { data, loading, error, waiting, reload } = useSteadyApi('accountDetail', { params, query: accountQuery(query) });
  const range = <RangeSelector value={query.range} onChange={setRange} data={data} onAim={(next) => askAhead('accountDetail', { params, query: accountQuery({ ...query, range: next, from: undefined, to: undefined }) })} />;
  const { view } = useViews();
  const inView = data !== null && (view.group === null || view.group === data.group) && ![`account:${accountId}`, cashItem(params), `asset:${assetId}`, `group:${data.group}`].some((item) => view.without.some((out) => out === item));
  return (
    <div className="asset-page">
      <nav className="asset-nav" aria-label="Back">
        <BackLink />
      </nav>
      <header className="asset-head">
        {data ? <PickLogo target={`account:${accountId}`} name={data.account?.name ?? 'the account'} size={44}>{(size) => <SourceLogo kind={data.account?.sourceKind ?? null} size={size} account={data.account?.name} accountId={accountId} />}</PickLogo> : <span className="skeleton asset-head-icon" />}
        <div className="page-title">
          <h1>{data?.account?.name ?? 'Account'}</h1>
          {data?.account ? <p className="page-description">{data.account.provider}</p> : null}
        </div>
      </header>
      {data && !inView && !sameView(view, ALL_VIEW) ? <p className="hero-asof">{data.account?.name} is not part of the current view. These numbers show all of it.</p> : null}
      {data ? <AccountContent data={data} range={range} waiting={waiting} /> : range}
      <PageState loading={loading} error={error} />
      {data ? <Bookings accountId={accountId} assetId={assetId} currency={query.currency!} onChanged={reload} /> : null}
    </div>
  );
}

function AccountContent({ data, range, waiting }: { data: AccountDetailResponse; range: ReactNode; waiting: boolean }) {
  const narrow = useNarrow();
  const { currency, symbol } = data;
  const height = useChartHeight(170, 260);
  const money = (value: number) => <Value value={value} format="money" currency={currency} />;
  return (
    <div className="asset-detail">
      <Hero waiting={waiting}>
        <div className="hero-head">
          <h2 className="hero-label">Balance</h2>
          <BigValue value={data.value} currency={currency} missing="No exchange rate yet" />
          {symbol === currency ? null : (
            <p className="hero-change">
              <Value value={data.quantity} format="number" currency={currency} symbol={symbol} /> {symbol}
            </p>
          )}
        </div>
        <div className="hero-chart">
          {data.chart.days.length < 2 ? <ChartPlaceholder height={height}>The chart starts after two days of history.</ChartPlaceholder> : <TimeChart data={data.chart} format="money" currency={currency} height={height} />}
        </div>
        {range}
        <Figures
          figures={[
            { label: 'In', value: money(data.inflow), info: 'Everything that came in, including transfers from your own accounts.' },
            { label: 'Out', value: money(data.outflow), info: 'Everything that went out, including transfers to your own accounts.' },
            ...(data.interest ? [{ label: 'Interest', value: money(data.interest) }] : []),
            ...(data.fees ? [{ label: 'Fees', value: money(data.fees), info: 'Included in what went out.' }] : []),
            ...(data.reconciliation ? [matchFigure(data.reconciliation)] : []),
          ]}
        />
      </Hero>
      {data.monthly.some((month) => month.inflow || month.outflow) ? (
        <Section title="In and out per month">
          <MonthBars
            months={data.monthly.map((row) => row.month)}
            series={[
              { key: 'inflow', label: 'In', values: data.monthly.map((row) => row.inflow) },
              { key: 'outflow', label: 'Out', values: data.monthly.map((row) => row.outflow) },
            ]}
            format="money"
            currency={currency}
            height={narrow ? 170 : 200}
          />
        </Section>
      ) : null}
    </div>
  );
}

/** Whether the bookings add up to the balance the source named. */
function matchFigure({ status, reported, difference, snapshotTime, symbol, sourceName, note }: ReconciliationRow) {
  const label = 'Reconciliation';
  if (reported === null || snapshotTime === null) return { label, value: <StatusLabel tone="off">Not reported</StatusLabel>, info: note ?? `${sourceName} hasn't reported a balance yet.` };
  const said = (
    <>
      {sourceName} named <Value value={reported} format="number" symbol={symbol} /> {symbol} on {formatTime(snapshotTime)}.
    </>
  );
  if (status === 'unavailable') return { label, value: <StatusLabel tone="off">Not compared</StatusLabel>, info: <>{said} The transactions don't go back that far yet.</> };
  if (status === 'ok') return { label, value: <StatusLabel tone="ok">Matches</StatusLabel>, info: said };
  return {
    label,
    value: (
      <Link to="/reconciliation">
        <StatusLabel tone="problem">
          <Value value={difference} format="number" symbol={symbol} signed colored={false} /> {symbol} off
        </StatusLabel>
      </Link>
    ),
    info: <>{said} The transactions add up to a different amount. Usually one is missing.</>,
  };
}

function Bookings({ accountId, assetId, currency, onChanged }: { accountId: string; assetId: string; currency: DisplayCurrency; onChanged(): void }) {
  const [params, setParams] = useSearchParams();
  const [notice, setNotice] = useState<string | null>(null);
  const q = params.get('q') ?? '';
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0));
  const list = useKeptApi('operations', { query: bookingsQuery(accountId, assetId, { currency }, q || undefined, offset) });
  const operations = list.data?.operations ?? [];
  const total = list.data?.total ?? 0;
  const update = (changes: Record<string, string | null>) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  return (
    <ManagePage>
      <Notice text={notice} />
      <Section
        title="Transactions"
        className="entries in-columns"
        aside={
          <>
            <Link to={`/transactions?account=${encodeURIComponent(accountId)}&asset=${encodeURIComponent(assetId)}`} className="button icon-button" aria-label="Filter transactions" title="Filter">
              <Icon name="Filter" size={18} />
            </Link>
            <a className="button icon-button" href={apiUrl('transactionsCsv', { query: { currency, account: accountId, asset: assetId, q: q || undefined } })} download="transactions.csv" aria-label="Export CSV" title="Export CSV">
              <Icon name="Download" size={18} />
            </a>
          </>
        }
      >
        <SearchInput value={q} aria-label="Search transactions" placeholder="Search" onSearch={(text) => update({ q: text, offset: null })} />
        <PageState loading={list.loading} error={list.error} />
        {list.data && operations.length === 0 ? <p className="empty">{q ? 'No transactions match your search.' : 'No transactions yet.'}</p> : null}
        <OperationList
          operations={operations}
          currency={currency}
          onOpen={(row) => {
            setNotice(null);
            update({ entry: row.entryId });
          }}
        />
        <Pager total={total} offset={offset} onPage={(next) => update({ offset: next })} />
      </Section>
      <EntrySheets
        operations={list.confirmed ? operations : []}
        currency={currency}
        onDone={(message) => {
          setNotice(message);
          list.reload();
          onChanged();
        }}
        onNote={(problem) => (problem ? setNotice(problem) : list.reload())}
      />
    </ManagePage>
  );
}
