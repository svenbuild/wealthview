// The page of an asset: what it made and the sum behind it, the same as on Investments; its price with the average buy
// price and buy / sell marks; how much there is, what it cost and its fees. A fund or share also shows its purchases and
// its savings plan; a currency has no price or gain, but its accounts. A finger swipes to the asset before or after it in
// the list; on a computer the arrow keys do.
import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { isFuturesPosition, sameView, type AssetDetailResponse, type AssetNeighbour, type FundFacts } from '@wealthview/shared';
import { askAhead, keepAhead } from '../../api/early';
import { useRangeQuery } from '../../api/query';
import { useSteadyApi } from '../../api/useApi';
import { ALL_VIEW, useViews } from '../../api/views';
import { PickLogo } from '../../components/PickLogo';
import { AssetIcon } from '../../components/AssetIcon';
import { accountLink, assetPath } from '../../components/assetPath';
import { BarRows } from '../../components/bars/BarRows';
import { useLogScale } from '../../components/charts/scale';
import { TimeChart, type TradeMarker } from '../../components/charts/TimeChart';
import { onPage } from '../../components/look';
import { assetColor } from '../../components/coins';
import { Counted } from '../../components/Counted';
import { formatLongDay, formatShortDay } from '../../components/format';
import { BigValue, ChartPlaceholder, FeeSwitch, figureValue, Figures, Hero, HeroNote } from '../../components/hero/Hero';
import { BackLink } from '../../components/layout/BackLink';
import { place, takesSideways, useDrag } from '../../components/layout/drag';
import type { SwipeState } from '../../components/layout/glide';
import { Icon } from '../../components/layout/icons';
import { PageState, Section } from '../../components/layout/Page';
import { RangeSelector, ScaleToggle } from '../../components/layout/Toggles';
import { useChartHeight } from '../../components/layout/useNarrow';
import { INCOMPLETE, Marker } from '../../components/Marker';
import { DataTable } from '../../components/tables/DataTable';
import { ListRow, ShortList } from '../../components/list/List';
import { Sum } from '../../components/Sum';
import { PriceChange, Value } from '../../components/Value';

const DASHED = ['avgBuyPrice'];
/** The price line is a market price: public, also in privacy mode. */
const PRICE_KEYS = ['price'];

export default function AssetDetailPage() {
  const { assetId = '' } = useParams();
  // Every asset is a page of its own: nothing of the one before stays on screen.
  return <AssetPage key={assetId} assetId={assetId} />;
}

function AssetPage({ assetId }: { assetId: string }) {
  const { query, setRange } = useRangeQuery();
  const { data, loading, error, waiting } = useSteadyApi('assetDetail', { params: { assetId }, query });
  const range = <RangeSelector value={query.range} onChange={setRange} data={data} changes={data?.asset.kind === 'fiat' ? undefined : data?.priceChanges} onAim={(next) => askAhead('assetDetail', { params: { assetId }, query: { ...query, range: next } })} />;
  const viewPicked = !sameView(useViews().view, ALL_VIEW);
  const page = useRef<HTMLDivElement>(null);
  const previous = data?.previous ?? null;
  const next = data?.next ?? null;
  const open = useNeighbours(page, previous, next);
  // The assets a swipe away are there before the finger is.
  const queryKey = JSON.stringify(query);
  useEffect(() => {
    if (waiting) return;
    for (const neighbour of [next, previous]) if (neighbour) keepAhead('assetDetail', { params: { assetId: neighbour.assetId }, query: JSON.parse(queryKey) as typeof query });
  }, [previous, next, queryKey, waiting]);
  return (
    <div className="asset-page" ref={page}>
      <nav className="asset-nav" aria-label="Assets before and after">
        <BackLink />
        {previous ? <NeighbourLink asset={previous} side="previous" onOpen={open} /> : null}
        {next ? <NeighbourLink asset={next} side="next" onOpen={open} /> : null}
      </nav>
      <header className="asset-head">
        {data ? <PickLogo target={`asset:${data.asset.assetId}`} name={data.asset.symbol} size={44}>{(size) => <AssetIcon symbol={data.asset.symbol} size={size} />}</PickLogo> : <span className="skeleton asset-head-icon" />}
        <div className="page-title">
          <h1>{data ? data.asset.name : 'Asset'}</h1>
          {data ? (
            <p className="page-description">
              {data.fund ? data.fund.isin : <span className="asset-symbol">{data.asset.symbol}</span>}
              {data.asset.incomplete ? <Marker label="incomplete" title={INCOMPLETE} /> : null}
              {data.asset.hidden ? <Marker label="hidden" tone="muted" /> : null}
            </p>
          ) : null}
        </div>
      </header>
      {/* Opened from elsewhere although the view leaves it out. */}
      {data && !data.view && !waiting && viewPicked ? <p className="hero-asof">{data.asset.symbol} is not part of the current view. These numbers show all of it.</p> : null}
      {data ? data.asset.kind === 'fiat' ? <MoneyContent data={data} range={range} waiting={waiting} /> : <AssetDetailContent data={data} range={range} waiting={waiting} /> : range}
      <PageState loading={loading} error={error} />
      {previous ? <SwipeHint asset={previous} side="previous" /> : null}
      {next ? <SwipeHint asset={next} side="next" /> : null}
    </div>
  );
}

type Side = SwipeState['swipe'];

/** Swiped this far, letting go opens the next asset. */
const FAR_PX = 80;

/**
 * Leads to the asset before or after: a finger moves the page sideways, the arrow keys (while nothing has the focus)
 * and the links do the same. The next asset takes this one's place in the history, so "back" returns to the list.
 */
function useNeighbours(page: RefObject<HTMLDivElement | null>, previous: AssetNeighbour | null, next: AssetNeighbour | null) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const open = (side: Side) => {
    const asset = side === 'next' ? next : previous;
    if (asset) navigate({ pathname: assetPath(asset.assetId), search }, { replace: true, state: { swipe: side } satisfies SwipeState });
  };
  const sideOf = (distance: number): Side => (distance < 0 ? 'next' : 'previous');
  const there = (distance: number) => (sideOf(distance) === 'next' ? next : previous) !== null;
  useDrag(page, {
    axis: 'x',
    starts: (target) => !takesSideways(target),
    // Without an asset on that side the page gives way only a little.
    move: (distance) => place(page.current, `translateX(${there(distance) ? distance : distance / 5}px)`),
    end: (distance, flick) => {
      if (there(distance) && (Math.abs(distance) > FAR_PX || (flick && Math.abs(distance) > 24))) open(sideOf(distance));
      else place(page.current, '', true);
    },
  });
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.activeElement !== document.body || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key === 'ArrowLeft') latest.current('previous');
      if (event.key === 'ArrowRight') latest.current('next');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return open;
}

function NeighbourLink({ asset, side, onOpen }: { asset: AssetNeighbour; side: Side; onOpen(side: Side): void }) {
  return (
    <Link
      to={assetPath(asset.assetId)}
      className={`neighbour ${side}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        onOpen(side);
      }}
    >
      {side === 'previous' ? <Icon name="Back" size={14} /> : null}
      {asset.symbol}
      {side === 'next' ? <Icon name="Chevron" size={14} /> : null}
    </Link>
  );
}

/** The asset beside this page, seen as the finger draws it in. */
function SwipeHint({ asset, side }: { asset: AssetNeighbour; side: Side }) {
  return (
    <div className={`swipe-hint ${side}`} aria-hidden="true">
      <AssetIcon symbol={asset.symbol} size={44} />
      <b>{asset.symbol}</b>
    </div>
  );
}

function AssetDetailContent({ data, range, waiting }: { data: AssetDetailResponse; range: ReactNode; waiting: boolean }) {
  const before = data.gains === 'before';
  const logScale = useLogScale();
  const currency = data.currency;
  const { asset, fund } = data;
  const color = onPage(assetColor(asset.symbol));
  const markers = useMemo<TradeMarker[]>(
    () => data.markers.map((marker) => ({ day: marker.time.slice(0, 10), side: marker.side, quantity: marker.quantity, price: marker.price })),
    [data.markers],
  );
  const height = useChartHeight(190, 300);

  // The same sum as on Investments. A coin's staking is in its value, a dividend went to the bank.
  const dividends = asset.kind === 'crypto' ? 0 : asset.income;
  const known = asset.value !== null && asset.gain.value !== null;
  const paidIn = known ? asset.value! + dividends + (before ? asset.fees : 0) - asset.gain.value! : 0;

  return (
    <div className="asset-detail">
      <Counted items={data.holdingsByAccount.filter((row) => Number(row.quantity) !== 0).map((row) => ({ name: row.accountName, kind: row.sourceKind, accountId: row.accountId }))} />
      <Hero waiting={waiting}>
        <div className="hero-head">
          <h2 className="hero-label">Gain</h2>
          <BigValue value={asset.gain.value} currency={currency} missing="No price yet" signed />
          <div className="note-row">
            <HeroNote>
              {asset.gain.pct === null ? null : (
                <>
                  <Value value={asset.gain.pct} format="percent" signed />{' '}
                </>
              )}
              since you bought it
            </HeroNote>
            <FeeSwitch />
          </div>
          {known ? (
            <Sum
              currency={currency}
              lines={[
                { label: 'Value today', value: asset.value! },
                ...(dividends ? [{ label: 'Dividends', value: dividends }] : []),
                ...(before && asset.fees ? [{ label: 'Fees, not included', value: asset.fees }] : []),
                paidIn < 0 ? { label: 'Withdrawn', value: -paidIn } : { label: 'Paid in', value: paidIn, minus: true, info: 'Minus what you withdrew.' },
              ]}
            />
          ) : null}
        </div>
        <div className="hero-chart">
          {data.priceChart.days.length < 2 ? (
            <ChartPlaceholder height={height}>The chart appears once there are two days of prices.</ChartPlaceholder>
          ) : (
            <TimeChart data={data.priceChart} format="money" currency={asset.priceCurrency} dashed={DASHED} priceKeys={PRICE_KEYS} markers={markers} tradeUnit={asset.symbol} height={height} color={color} logScale={logScale} tools={<ScaleToggle />} />
          )}
        </div>
        {range}
        <Figures
          figures={[
            { label: fund ? 'Units' : 'Holdings', value: <Value value={asset.quantity} format="number" currency={currency} symbol={asset.symbol} /> },
            {
              label: isFuturesPosition(asset.assetId) ? 'Gain so far, per unit' : asset.priceDay && asset.priceDay !== data.days.last ? `Price of ${formatShortDay(asset.priceDay)}` : 'Price',
              value: (
                <>
                  <Value value={asset.price} format="price" currency={asset.priceCurrency} />{' '}
                  {asset.change24h === null ? null : <PriceChange value={asset.change24h} of={asset.priceCurrency} currency={currency} />}
                  {asset.priceStale ? <Marker label="stale" title={asset.priceOff ? 'Last known price. Yahoo Finance is turned off in Settings' : 'The last price is more than 3 days old'} /> : null}
                  {asset.unpriced ? <Marker label="unpriced" /> : null}
                </>
              ),
              info: asset.change24h === null ? undefined : 'Includes the change since the previous day.',
            },
            ...(asset.avgBuyPrice === null ? [] : [{ label: 'Average buy price', value: figureValue(asset.avgBuyPrice, 'money', asset.priceCurrency) }]),
            ...(asset.fees ? [{ label: 'Fees', value: <Value value={asset.fees} format="money" currency={currency} />, info: 'All fees for this asset: trades, card payments, transfers and bank charges. Already included in the gain, unless you switched to "Before fees".' }] : []),
            ...(asset.kind === 'crypto' && asset.income ? [{ label: 'Staking', value: <Value value={asset.income} format="money" currency={currency} />, info: 'Valued on the day you received it. Already included in today\'s value.' }] : []),
            ...(fund?.savingsPlan ? planFigures(fund.savingsPlan) : []),
          ]}
        />
      </Hero>
      {fund ? <Purchases data={data} fund={fund} /> : <EntriesLink data={data} />}
    </div>
  );
}

function planFigures({ amount, currency, dayOfMonth, next }: NonNullable<FundFacts['savingsPlan']>) {
  return [
    {
      label: 'Savings plan',
      value: (
        <>
          <Value value={amount} format="number" symbol={currency} /> {currency}
        </>
      ),
      info: `Monthly on day ${dayOfMonth}, as set in Sources.`,
    },
    { label: 'Next purchase', value: formatLongDay(next) },
  ];
}

function EntriesLink({ data: { asset } }: { data: AssetDetailResponse }) {
  return (
    <Link to={`/transactions?asset=${encodeURIComponent(asset.assetId)}`} className="card-link">
      All {asset.symbol} entries
    </Link>
  );
}

function Purchases({ data, fund }: { data: AssetDetailResponse; fund: FundFacts }) {
  const { asset, currency } = data;
  return (
    <Section title="Purchases">
      <ShortList
        rows={fund.purchases}
        rowKey={(row) => `${row.time}:${row.quantity}:${row.accountName}`}
        limit={6}
        empty="No purchases in this period"
        render={(row) => (
          <ListRow
            title={
              <>
                {row.heldBefore ? 'Already held' : 'Bought'} <Value value={row.quantity} format="number" currency={currency} symbol={asset.symbol} />
              </>
            }
            sub={`${row.accountName}, ${formatLongDay(row.time)}`}
            end={<Value value={row.paid} format="money" currency={currency} />}
            endSub={
              row.paid === null ? undefined : (
                <>
                  <Value value={row.paid / Number(row.quantity)} format="price" currency={currency} /> / unit
                </>
              )
            }
          />
        )}
      />
      <EntriesLink data={data} />
    </Section>
  );
}

function IncomePerYear({ title, data }: { title: string; data: AssetDetailResponse | null }) {
  if (!data || data.incomePerYear.length === 0) return null;
  return (
    <Section title={title}>
      <BarRows rows={data.incomePerYear.map(({ year, value }) => ({ key: year, label: year, value, share: null }))} format="money" currency={data.currency} />
    </Section>
  );
}

/** A currency: what there is of it, over time and on which accounts. */
function MoneyContent({ data, range, waiting }: { data: AssetDetailResponse; range: ReactNode; waiting: boolean }) {
  const { asset, currency } = data;
  const height = useChartHeight(170, 260);
  const foreign = asset.symbol !== currency;
  const money = (value: number | null, signed = false) => <Value value={value} format="money" currency={currency} signed={signed} />;
  const own = (value: string) => (
    <>
      <Value value={value} format="number" currency={currency} symbol={asset.symbol} /> {asset.symbol}
    </>
  );
  return (
    <div className="asset-detail">
      <Hero waiting={waiting}>
        <div className="hero-head">
          <h2 className="hero-label">Value</h2>
          <BigValue value={asset.value} currency={currency} missing="No exchange rate yet" />
          {foreign ? <p className="hero-change">{own(asset.quantity)}</p> : null}
        </div>
        <div className="hero-chart">
          <TimeChart data={data.quantityChart} format="number" currency={currency} height={height} color={onPage(assetColor(asset.symbol))} />
        </div>
        {range}
        <Figures
          figures={[
            ...(asset.income ? [{ label: 'Interest', value: money(asset.income, true) }] : []),
            ...(asset.fees ? [{ label: 'Fees', value: money(-asset.fees, true), info: 'Bank and exchange fees not tied to a purchase' }] : []),
            ...(foreign
              ? [
                  { label: 'Exchange rate', value: asset.price === null ? null : asset.price.toFixed(4), info: asset.priceDay ? `Rate of ${formatLongDay(asset.priceDay)}` : undefined },
                  { label: 'Currency gain', value: money(asset.priceGain, true), info: `How much ${asset.symbol} gained or lost against ${currency} while you held it` },
                ]
              : []),
            { label: data.view ? 'Share of this view' : 'Share of net worth', value: figureValue(asset.share, 'share') },
          ]}
        />
      </Hero>
      <Section title="Accounts">
        <DataTable
          rows={data.holdingsByAccount.filter((row) => Number(row.quantity) !== 0)}
          rowKey={(row) => row.accountId}
          empty={`No ${asset.symbol} in any account`}
          columns={[
            { key: 'account', label: 'Account', total: 'Total', render: (row) => <Link to={accountLink(row.accountId, asset.assetId)}>{row.accountName}</Link> },
            { key: 'source', label: 'Source', hideOnPhone: true, render: (row) => <span className="muted">{row.sourceName}</span> },
            ...(foreign ? [{ key: 'quantity', label: 'Balance', align: 'right' as const, total: own(asset.quantity), render: (row: AssetDetailResponse['holdingsByAccount'][number]) => own(row.quantity) }] : []),
            { key: 'value', label: 'Value', align: 'right', total: money(asset.value), render: (row) => money(row.value) },
          ]}
        />
        <EntriesLink data={data} />
      </Section>
      <IncomePerYear title="Interest per year" data={data} />
    </div>
  );
}
