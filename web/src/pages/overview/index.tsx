// Overview: everything that matters at a glance, without a tap. The net worth (its currency is a switch) with today's
// change and the change of the picked range, the chart with the gain of every range under it, the coins (or sources)
// with their share, value and move since yesterday, and all key figures. First run (no source yet): one card that leads to the sources.
import { onPage } from '../../components/look';
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';
import { isFuturesPosition, PRESET_RANGES, TRANSIT_SOURCE_ID, type AllocationRow, type BarRow, type DisplayCurrency, type OverviewResponse, type PresetRange, type RangeKey, type RangeQuery, type SourceDto, type ViewGroup, type ViewItem, type Warning } from '@wealthview/shared';
import { askAhead } from '../../api/early';
import { usePolling } from '../../api/polling';
import { useRangeQuery } from '../../api/query';
import { useSteadyApi } from '../../api/useApi';
import { answerViewName, useViews } from '../../api/views';
import { AssetIcon } from '../../components/AssetIcon';
import { accountLink, assetPath } from '../../components/assetPath';
import { useShortened } from '../../components/bars/BarRows';
import { useLogScale } from '../../components/charts/scale';
import { TimeChart } from '../../components/charts/TimeChart';
import { seriesVar } from '../../components/charts/uplot';
import { assetColor, brandColor } from '../../components/coins';
import { Counted } from '../../components/Counted';
import { matchingPct } from '../../components/derive';
import { deviceChoice } from '../../components/deviceSwitch';
import { formatLongDay, formatPercent, formatShortDay, formatSigned, formatTime, toneClass } from '../../components/format';
import { BigValue, ChangeLine, ChartPlaceholder, FeeSwitch, Figures, HeroLine, NetInvestedNote, TabHero } from '../../components/hero/Hero';
import { PageState } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { RangeSelector, ScaleToggle, Segmented } from '../../components/layout/Toggles';
import { COLUMNS_QUERY, useChartHeight, useMedia, WIDE_QUERY } from '../../components/layout/useNarrow';
import { useUnsavedView, ViewSheet } from '../../components/layout/Views';
import { awaitsSync, WarningStrip } from '../../components/layout/WarningStrip';
import { sortRows, useRowGlide } from '../../components/list/sort';
import { GroupHead, groupsOf } from '../../components/list/groups';
import { useKeptApi } from '../../components/manage/manage';
import { firstTime } from '../../components/motion';
import { SourceLogo } from '../../components/SourceLogo';
import { Value } from '../../components/Value';

const DASHED = ['netInvested'];

const FIRST_RUN_WORTH = '0,110 60,104 120,106 180,90 240,94 300,72 360,78 420,52 480,58 540,30 600,18';

export default function OverviewPage() {
  const { query, setRange } = useRangeQuery();
  const { data, loading, error, reload, waiting } = useSteadyApi('overview', { query });
  const sources = useImportWatch(reload);
  const page = (
    <div className="overview">
      <Counted items={data ? data.allocationBySource.filter((row) => row.key !== TRANSIT_SOURCE_ID).map((row) => ({ name: row.label, sourceId: row.key, kind: sources.data?.sources.find((source) => source.id === row.key)?.kind ?? null })) : []} />
      {data && !sources.loading ? <WarningStrip warnings={data.warnings} sources={sources.data?.sources} onRetry={sources.reload} /> : null}
      <NetWorthHero
        data={data}
        waiting={waiting}
        range={<RangeSelector value={query.range} onChange={setRange} data={data} changes={data ? rangeChanges(data) : undefined} onAim={(range) => askAhead('overview', { query: { ...query, range } })} />}
      />
      <PageState loading={loading} error={error} quiet />
      {data ? <Holdings data={data} waiting={waiting} sources={sources.data?.sources ?? []} query={query} /> : null}
      {data ? <Totals data={data} /> : null}
    </div>
  );
  if (!data || data.view || data.allocationByAsset.length > 0) return page;
  // No holding with a value. Without any source this is the first start: one card with the way to the first source
  // instead of a page full of zeros. With a source (everything withdrawn, only unpriced tokens, first sync running)
  // the normal page stays.
  if (sources.loading) return <PageState loading error={null} />;
  return sources.data?.sources.length === 0 ? <FirstRun warnings={data.warnings} /> : page;
}

/**
 * The sources, polled quietly while a first import runs (the warning card shows its progress). When the last running
 * sync ends, `onDone` reloads the page's numbers.
 */
function useImportWatch(onDone: () => void) {
  const kept = useKeptApi('sources');
  const running = kept.data?.sources.some(awaitsSync) ?? false;
  const sources = usePolling(kept, running);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (!running) onDone();
  }
  return sources;
}

/** Warnings stay visible (e.g. about a removed source). */
function FirstRun({ warnings }: { warnings: Warning[] }) {
  return (
    <div>
      <WarningStrip warnings={warnings} />
      <div className="card first-run">
        <h1>Welcome to WealthView</h1>
        <p>Add your accounts and this page shows your net worth, gains and history.</p>
        <Link to="/sources" className="button primary button-pill">
          Start
        </Link>
        {/* A faint preview of what comes: the net worth line over the dashed net invested line. */}
        <svg className="first-run-art" viewBox="0 0 600 120" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={`${FIRST_RUN_WORTH} 600,120 0,120`} />
          <polyline className="first-run-invested" points="0,112 150,104 300,92 450,80 600,68" />
          <polyline className="first-run-worth" points={FIRST_RUN_WORTH} />
        </svg>
      </div>
    </div>
  );
}

/** The percent on each range pill: the one of the change line, left out like there when it would contradict the amount. */
function rangeChanges(data: OverviewResponse): Record<PresetRange, number | null> {
  return Object.fromEntries(PRESET_RANGES.map((key) => [key, matchingPct(data.ranges[key].value, data.ranges[key].pctOfMoneyIn)])) as Record<PresetRange, number | null>;
}

function NetWorthHero({ data, waiting, range }: { data: OverviewResponse | null; waiting: boolean; range: ReactNode }) {
  const [hover, setHover] = useState<number | null>(null);
  const logScale = useLogScale();
  const height = useChartHeight(190, 320);
  const worth = data?.chart.series.find((item) => item.key === 'netWorth')?.values ?? [];
  const invested = data?.chart.series.find((item) => item.key === 'netInvested')?.values ?? [];
  // The hovered day; the last one while nothing is hovered (its line is kept invisible, see HeroLine).
  const index = hover ?? worth.length - 1;
  const day = data?.chart.days[index];
  const scrubbed = hover !== null && day !== undefined;
  // The gain within the range up to the hovered day. The server measures the range from the day before it starts,
  // which the chart does not hold: so the hovered gain is the range's gain minus what came after the hovered day.
  // The last day then equals the figure without hover.
  const gainAt = (at: number) => (worth[at] == null || invested[at] == null ? null : worth[at]! - invested[at]!);
  const lastGain = gainAt(worth.length - 1);
  const hoveredGain = gainAt(index);
  const rangeGain = data?.tiles.changeRange.value ?? null;
  const hoveredChange = hoveredGain === null || lastGain === null || rangeGain === null ? null : rangeGain - (lastGain - hoveredGain);

  // A custom range that ends before today: the headline is the net worth on its last day, like the chart.
  const pastRange = data !== null && data.range.key === 'custom' && data.range.to < data.asOf.slice(0, 10);
  const headline = data ? (pastRange ? (worth.at(-1) ?? null) : data.tiles.netWorth) : null;
  const currency = data?.currency ?? 'CHF';
  const { saved } = useViews();
  const name = (data && answerViewName(data, saved)) ?? 'Net worth';

  return (
    <TabHero
      label={pastRange ? `${name} on ${formatLongDay(data.range.to)}` : name}
      ready={data !== null}
      waiting={waiting}
      value={data ? <BigValue value={scrubbed ? (worth[index] ?? null) : headline} currency={currency} scrubbed={hover !== null} opening /> : null}
      line={
        data ? (
          <HeroLine
            showHovered={scrubbed}
            idle={
              <div className="hero-changes">
                {pastRange ? null : <ChangeLine label={data.tiles.changeToday.day ? formatLongDay(data.tiles.changeToday.day) : 'Today'} value={data.tiles.changeToday.value} pct={data.tiles.changeToday.pctOfMoneyIn} currency={currency} />}
                <ChangeLine label={rangeLabel(data)} value={data.tiles.changeRange.value} pct={data.tiles.changeRange.pctOfMoneyIn} currency={currency} />
                <FeeSwitch />
              </div>
            }
            hovered={day ? <ChangeLine label={formatLongDay(day)} value={hoveredChange} currency={currency} scrubbed /> : null}
          />
        ) : null
      }
      range={range}
      chartHeight={height}
      bleed
      chart={
        data && data.chart.days.length > 1 ? (
          <TimeChart data={data.chart} format="money" currency={currency} dashed={DASHED} height={height} onHover={setHover} logScale={logScale} tools={<ScaleToggle />} />
        ) : (
          <ChartPlaceholder height={height}>The chart appears once there are two days of history.</ChartPlaceholder>
        )
      }
    />
  );
}

/** "1Y", "All time", or the days of a custom range. */
function rangeLabel({ range }: OverviewResponse): string {
  if (range.key === 'custom') return `${formatLongDay(range.from)} to ${formatLongDay(range.to)}`;
  return range.key === 'ALL' ? 'All time' : range.key;
}

const LISTS = ['Assets', 'Sources'] as const;
type List = (typeof LISTS)[number];
/** Rows of a group before "Show all": nearly always all of them. */
const ROWS_SHOWN = 12;

const ORDERS = {
  value: { label: 'Value', of: (row: AllocationRow) => row.value },
  today: { label: 'Today', of: (row: AllocationRow) => row.gainToday },
  gain: { label: 'Gain', of: (row: AllocationRow) => row.gain },
};
type Order = keyof typeof ORDERS;
const ORDER_KEYS = Object.keys(ORDERS) as Order[];
const pickedOrder = deviceChoice<Order>('wealthview.coinOrder', ORDER_KEYS);

type Query = RangeQuery & { range: RangeKey };

interface HoldingsProps {
  data: OverviewResponse;
  /** The numbers are still those before the last pick. */
  waiting: boolean;
  sources: SourceDto[];
  query: Query;
}

/**
 * What the net worth is made of: a row per coin or per source with a bar as long as its share. "Filter" turns the rows
 * into check marks: what is taken out leaves every number of the app, until another view is picked.
 */
function Holdings({ data, waiting, sources, query }: HoldingsProps) {
  const [list, setList] = useState<List>('Assets');
  const [picking, setPicking] = useState(false);
  const order = pickedOrder.use();
  // The rows come in one after the other when the app opens, not on every visit or for another list.
  const [opening, setOpening] = useState(() => firstTime('holdings'));
  const kinds = new Map(sources.map((source) => [source.id, source.kind] as const));
  const tabs = <Segmented<List> label="Holdings by" options={LISTS} value={list} onChange={(next) => (setOpening(false), setList(next))} />;
  const parts = { data, list, order, kinds };
  const { day } = data.tiles.changeToday;
  const groups = list === 'Assets' && !picking ? groupsOf(data.allocationByAsset) : [];
  const beside = useGroupsBeside(groups);
  const under = groups.slice(beside);
  const className = opening ? 'holdings opening' : 'holdings';
  return (
    <>
    <section className={className}>
      <h2 className="visually-hidden">Your holdings</h2>
      {picking ? (
        <PickRows {...parts} waiting={waiting} tabs={tabs} query={query} onDone={() => setPicking(false)} />
      ) : (
        <>
          <div className="holdings-head">
            {tabs}
            {list === 'Assets' ? (
              <Select inline aria-label="Sort assets by" value={order} onChange={(event) => pickedOrder.set(event.target.value as Order)}>
                {ORDER_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {key === 'today' && day ? formatShortDay(day) : ORDERS[key].label}
                  </option>
                ))}
              </Select>
            ) : null}
            <button type="button" className="quiet" onClick={() => (setOpening(false), setPicking(true))}>
              Filter
            </button>
          </div>
          {list === 'Sources' || groups.length === 0 ? <SourceRows {...parts} /> : <Groups {...parts} groups={groups.slice(0, beside)} single={groups.length === 1} query={query} />}
        </>
      )}
    </section>
    {under.length > 0 ? (
      <section className={`${className} under`} aria-label="More holdings">
        <Groups {...parts} groups={under} single={false} query={query} />
      </section>
    ) : null}
    </>
  );
}

/** In rows of the list: what stands over the place under the chart, a group's head, and the head of the list. */
const CHART_ROWS = 12;
const HEAD_ROWS = 1.2;

/**
 * How many groups stand beside the chart; the others have their place under it, so that both sides end at about the same
 * height. All of them where the page has one column.
 */
function useGroupsBeside(groups: { rows: unknown[] }[]): number {
  const columns = useMedia(COLUMNS_QUERY);
  const wide = useMedia(WIDE_QUERY);
  if (!columns) return groups.length;
  const rowsOf = ({ rows }: { rows: unknown[] }) => (rows.length > ROWS_SHOWN + 2 ? ROWS_SHOWN + 1 : rows.length);
  const over = CHART_ROWS + (wide ? 2 : 0);
  const gap = (beside: number) => {
    const right = groups.slice(0, beside).reduce((sum, group) => sum + rowsOf(group) + HEAD_ROWS, 1);
    const left = groups.slice(beside).reduce((sum, group) => sum + Math.ceil(rowsOf(group) / (wide ? 2 : 1)) + HEAD_ROWS, over);
    return Math.abs(right - left);
  };
  return groups.map((_, index) => index + 1).reduce((best, count) => (gap(count) < gap(best) ? count : best), groups.length);
}

interface RowsProps {
  data: OverviewResponse;
  list: List;
  order: Order;
  kinds: Map<string, SourceDto['kind']>;
}

const rowStyle = (index: number, color: string, share: number | null) => ({ '--row': index, '--share': Math.max(0, Math.min(1, share ?? 0)), '--coin': onPage(color) }) as CSSProperties;
const sourceColor = (index: number) => `var(${seriesVar(index)})`;

const itemOfRow = (row: AllocationRow): ViewItem => (row.account ? (row.key as ViewItem) : `asset:${row.key}`);

function HeldIcon({ row }: { row: AllocationRow }) {
  return row.account ? <SourceLogo kind={row.account.sourceKind} size={32} account={row.account.name} accountId={row.account.id} /> : <AssetIcon symbol={row.label} size={32} />;
}

function SourceRows({ data, list, kinds }: RowsProps) {
  if (data.allocationByAsset.length === 0 || list !== 'Sources') return <p className="empty">{data.view ? 'This view is empty' : 'Nothing to show yet'}</p>;
  return (
    <ul className="held">
      {data.allocationBySource.map((row, index) => (
        <li key={row.key} style={rowStyle(index, sourceColor(index), row.share)}>
          <Link to="/sources" className="coin-row">
            <SourceLogo kind={kinds.get(row.key) ?? null} size={32} sourceId={row.key} />
            <RowBody name={row.label} share={row.share} />
            <span className="coin-end">
              <Value value={row.value} format="money" currency={data.currency} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The rows as links, in their groups: a coin opens in the picked range. `single`: the only group has no head. */
function Groups({ data, order, groups, single, query }: RowsProps & { groups: ReturnType<typeof groupsOf<AllocationRow>>; single: boolean; query: Query }) {
  return (
    <div className="held">
    {groups.map(({ group, rows, value }) => (
    <div key={group}>
      {single ? null : <GroupHead group={group} value={value} pct={data.groups.find((item) => item.group === group)?.pct ?? null} share={data.tiles.netWorth ? value / data.tiles.netWorth : null} currency={data.currency} query={query} />}
      <GroupRows group={group} rows={sortRows(rows, ORDERS[order].of)} data={data} order={order} query={query} />
    </div>
    ))}
    </div>
  );
}

function GroupRows({ group, rows: sorted, data, order, query }: { group: ViewGroup; rows: AllocationRow[]; data: OverviewResponse; order: Order; query: Query }) {
  const { currency } = data;
  const list = useRef<HTMLUListElement>(null);
  useRowGlide(list);
  const [rows, showAll] = useShortened(sorted, ROWS_SHOWN, `overview ${group}`);
  const range = query.range === 'custom' ? 'ALL' : query.range;
  const aim = (assetId: string) => askAhead('assetDetail', { params: { assetId }, query: { ...query, range, from: undefined, to: undefined } });
  /** A coin or fund opens its page, money the one of its account. */
  const linkOf = ({ key, account }: AllocationRow): Pick<LinkProps, 'to' | 'onPointerDown'> =>
    account ? { to: accountLink(account.id, key.slice(key.lastIndexOf(':') + 1)) } : { to: { pathname: assetPath(key), search: range === 'ALL' ? '' : `?range=${range}` }, onPointerDown: () => aim(key) };
  return (
    <>
      <ul ref={list}>
        {rows.map((row, index) => (
          <li key={row.key} data-row={row.key} style={rowStyle(index, row.account ? (brandColor(row.account.sourceKind) ?? 'var(--muted)') : assetColor(row.label), row.share)}>
            <Link {...linkOf(row)} className="coin-row">
              <HeldIcon row={row} />
              <RowBody name={row.label} long={row.name} share={row.share} stacked={row.account !== null || row.group === 'funds' || isFuturesPosition(row.key)} />
              <span className="coin-end">
                <Value value={row.value} format="money" currency={currency} />
                {/* Under the value: what it made in the range, or today when the list goes by that. */}
                {order === 'today' ? (
                  <span className="price-change">
                    <Value value={row.gainToday} format="money" currency={currency} signed />
                  </span>
                ) : row.pct === null ? null : (
                  <span className="price-change">
                    <Value value={row.pct} format="percent" signed />
                  </span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {showAll}
    </>
  );
}

/** The rows with check marks: everything of the picked group, also what is taken out, in an order that stays. */
function PickRows({ data, waiting, list, order, kinds, tabs, query, onDone }: RowsProps & { waiting: boolean; tabs: ReactNode; query: Query; onDone(): void }) {
  const { view, show, saved } = useViews();
  const unsaved = useUnsavedView();
  const [saving, setSaving] = useState(false);
  // The same without anything taken out: the values of what is left out now.
  const whole = useSteadyApi('overview', { query: { ...query, without: undefined } }).data;
  const coins = list === 'Assets';
  const held = new Map((coins ? data.allocationByAsset : data.allocationBySource).map((row: BarRow) => [row.key, row]));
  const assets = groupsOf((whole ?? data).allocationByAsset).flatMap((group) => sortRows(group.rows, ORDERS[order].of));
  const byKey = new Map(assets.map((row) => [row.key, row]));
  const rows: BarRow[] = coins ? assets : (whole ?? data).allocationBySource.filter((row) => row.key !== TRANSIT_SOURCE_ID);
  const itemOf = (key: string): ViewItem => {
    const row = byKey.get(key);
    return coins ? (row ? itemOfRow(row) : (key as ViewItem)) : `source:${key}`;
  };
  /** What takes a row out: itself, or a view saved with all bank accounts, a whole account or a currency left out. */
  const outOf = (key: string): ViewItem[] => {
    const row = coins ? byKey.get(key) : undefined;
    const { account = null, group } = row ?? {};
    const ways: ViewItem[] = [itemOf(key), ...(account ? [`account:${account.id}` as const, `asset:${key.slice(key.lastIndexOf(':') + 1)}` as const] : []), ...(group ? [`group:${group}` as const] : [])];
    return ways.filter((item) => view.without.includes(item));
  };
  const known = new Set(rows.flatMap((row) => [itemOf(row.key), ...outOf(row.key)]));
  // Left out by the view, but not held any more (it still counts for the past), or its value is still on the way.
  const gone = (data.view?.without ?? [])
    .filter((item) => item.key.startsWith('source:') !== coins && !known.has(item.key))
    .map((item) => ({ key: coins ? item.key : item.key.replace('source:', ''), label: item.label, value: 0, share: null }));
  const toggle = (key: string) => {
    const item = itemOf(key);
    const labels = [...(data.view?.without ?? []), ...rows.map((row) => ({ key: itemOf(row.key), label: row.label }))];
    const out = outOf(key);
    // One account of several that left together: the others stay out one by one.
    const others = rows.filter((row) => row.key !== key && outOf(row.key).some((other) => out.includes(other))).map((row) => itemOf(row.key));
    show({ group: view.group, without: out.length > 0 ? [...new Set([...view.without.filter((other) => !out.includes(other)), ...others])] : [...view.without, item] }, Object.fromEntries(labels.map(({ key: named, label }) => [named, label])));
  };
  return (
    <>
      <div className="holdings-head picking">
        {tabs}
        {unsaved ? (
          <button type="button" className="quiet" onClick={() => setSaving(true)}>
            Save view
          </button>
        ) : null}
        <button type="button" className="small primary" onClick={onDone}>
          Done
        </button>
        <p className="picked-total">
          <span>{answerViewName(data, saved) ?? 'Net worth'}</span>
          <Value value={data.tiles.netWorth} format="money" currency={data.currency} />
        </p>
      </div>
      <ul className="held picking">
        {[...rows, ...gone].map((row, index) => {
          const taken = outOf(row.key).length === 0;
          const asset = byKey.get(row.key);
          const now = held.get(row.key);
          // Still picked, but all of it lies in what is left out: nothing of it counts.
          const value = !taken ? row.value : (now?.value ?? (waiting ? row.value : 0));
          return (
            <li key={row.key} className={taken ? undefined : 'left-out'} style={rowStyle(index, coins ? assetColor(row.label) : sourceColor(index), taken ? (now?.share ?? 0) : 0)}>
              <label className="coin-row">
                <input type="checkbox" checked={taken} aria-label={row.label} onChange={() => toggle(row.key)} />
                {coins ? asset ? <HeldIcon row={asset} /> : <AssetIcon symbol={row.label} size={32} /> : <SourceLogo kind={kinds.get(row.key) ?? null} size={32} sourceId={row.key} />}
                <RowBody name={row.label} long={asset?.name} share={null} stacked={asset !== undefined && (asset.account !== null || asset.group === 'funds')} />
                <span className="coin-end">
                  {whole || taken ? <Value value={value} format="money" currency={(taken && now ? data : (whole ?? data)).currency} /> : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {saving ? <ViewSheet onClose={() => setSaving(false)} onDone={onDone} /> : null}
    </>
  );
}

/** `stacked`: an account, with who keeps it under its name, or a fund, with its long name there. The page of the asset has all of it. */
function RowBody({ name, long, share, stacked = false }: { name: string; long?: string; share: number | null; stacked?: boolean }) {
  return (
    <>
      <span className={stacked ? 'coin-name stacked' : 'coin-name'}>
        <span>
          <b>{name}</b>
          {/* Not the same name once more, only longer ("... UCITS ETF Acc"). */}
          {long && !long.startsWith(name) ? <small>{long}</small> : null}
        </span>
        <i className="coin-share" aria-hidden="true" />
      </span>
      <span className="coin-percent num">{share === null ? '' : formatPercent(share, 1)}</span>
    </>
  );
}

/** Every key figure, all of them in view. */
function Totals({ data }: { data: OverviewResponse }) {
  const { tiles, currency } = data;
  // What the answer says, which can still be the one before the last tap.
  const before = data.gains === 'before';
  const money = (value: number, signed = false) => <Value value={value} format="money" currency={currency} signed={signed} />;
  return (
    <section className="totals">
      <Figures
        figures={[
          { label: 'Net invested', value: money(tiles.netInvested), info: tiles.netInvested < 0 ? <NetInvestedNote value={tiles.netInvested} currency={currency} /> : undefined },
          {
            label: before ? 'Total gain, before fees' : 'Total gain',
            // The percent of the money put in has the sign of the amount.
            value: tiles.totalPnl.value === null ? null : <ValueWithPct value={tiles.totalPnl.value} pct={tiles.totalPnl.pctOfMoneyIn} currency={currency} />,
            info: `${before ? 'Price gain plus income, without subtracting fees.' : 'Price gain plus income, minus fees.'} The percentage is the gain divided by the starting value plus the highest net amount paid in at any time. Prices as of ${formatTime(data.asOf)}.`,
          },
          { label: 'Price gain', value: money(tiles.priceGain, true), info: <>On current and sold holdings, before fees. Realized so far, after trading fees: {money(tiles.realizedPnl, true)}</> },
          { label: 'Income', value: money(tiles.income, true) },
          { label: before ? 'Fees, not included' : 'Fees', value: before ? money(tiles.feesPaid) : money(-tiles.feesPaid, true) },
        ]}
      />
      {data.hidden.length > 0 ? (
        <p className="hero-asof">
          Without {data.hidden.join(', ')} (hidden by the <Link to="/settings#filter">filter</Link>).
        </p>
      ) : null}
    </section>
  );
}

function ValueWithPct({ value, pct, currency }: { value: number; pct: number | null; currency: DisplayCurrency }) {
  const shown = matchingPct(value, pct);
  return (
    <>
      <Value value={value} format="money" currency={currency} signed />
      {shown !== null ? <small className={`figure-pct num ${toneClass(shown)}`.trim()}>{formatSigned(shown, 'percent', currency)}</small> : null}
    </>
  );
}
