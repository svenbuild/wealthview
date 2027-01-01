import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import type uPlot from 'uplot';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimeSeries } from '@wealthview/shared';
import { BarRows } from './bars/BarRows';
import { MonthBars } from './charts/MonthBars';
import { TimeChart } from './charts/TimeChart';
import { logSplits, valueLabels } from './charts/uplot';
import { setAmountsHidden } from './privacy';
import { DataTable } from './tables/DataTable';
import { Info } from './Info';
import { BigValue, ChangeLine, figureValue, Figures, NetInvestedNote } from './hero/Hero';
import { setCurrencyCodes } from './format';
import { Value } from './Value';
import { ScaleToggle } from './layout/Toggles';
import { WarningStrip } from './layout/WarningStrip';
import { mockResponse } from '../api/mock/index';
import { stubApi } from './testing';

// Records every uPlot chart, so a test can move its cursor.
const charts = vi.hoisted(() => [] as uPlot[]);
vi.mock('uplot', async (importOriginal) => {
  const actual = (await importOriginal<{ default: typeof uPlot }>()).default;
  class RecordedPlot extends actual {
    constructor(...args: ConstructorParameters<typeof uPlot>) {
      super(...args);
      charts.push(this);
    }
  }
  return { default: RecordedPlot };
});

/** Moves the cursor of a chart to a point, as the mouse does (null: off the chart). */
function hover(chart: uPlot, index: number | null) {
  act(() => {
    chart.cursor.idx = index;
    chart.hooks.setCursor!.forEach((hook) => hook?.(chart));
  });
}

function inRouter(node: ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

afterEach(() => vi.restoreAllMocks());

describe('hero figures', () => {
  it('formats CHF Swiss style with the currency, a loss red with its percent', () => {
    const { container } = render(
      <>
        <BigValue value={1234.56} currency="CHF" />
        <ChangeLine value={-50} pct={-0.1234} currency="CHF" />
      </>,
    );
    expect(container.querySelector('.hero-value')!.textContent).toBe("1'234.56CHF");
    const change = container.querySelector('.hero-change')!;
    expect(change.textContent).toBe('-50.00-12.34%');
    expect(change.querySelectorAll('.negative')).toHaveLength(2);
  });

  it('groups thousands with an apostrophe, puts + in front of a gain and never prints n/a', () => {
    const { container } = render(
      <>
        <BigValue value={1234567.5} currency="USD" />
        <BigValue value={12.34} currency="USD" signed />
        <BigValue value={null} currency="USD" missing="No value yet" />
        <Figures figures={[{ label: 'Average buy price', value: figureValue(null, 'percent') }]} />
      </>,
    );
    const values = container.querySelectorAll('.hero-value');
    expect(values[0]!.textContent).toBe("1'234'567.50USD");
    expect(values[1]!.textContent).toBe('+12.34USD');
    expect(values[1]!.querySelector('.num')!.className).toContain('positive');
    expect(values[2]!.textContent).toBe('No value yet');
    expect(container.querySelector('.figure dd')!.textContent).toBe('Not known yet');
    expect(container.textContent).not.toContain('n/a');
  });

  it('leaves out a percent that disagrees in sign with its amount', () => {
    const { container } = render(<ChangeLine value={2500} pct={-0.4} currency="CHF" note="since 1 Jan" />);
    expect(container.querySelector('.hero-change-value')!.textContent).toBe("+2'500.00");
    expect(container.textContent).not.toContain('%');
  });

  it('names the currency of a negative net invested once, also in the mixed mode', () => {
    for (const codes of [false, true]) {
      setCurrencyCodes(codes);
      const { container, unmount } = render(<NetInvestedNote value={-1234.5} currency="CHF" />);
      expect(container.textContent).toContain("1'234.50 CHF more was withdrawn");
      unmount();
    }
  });

  it('groups a large percent', () => {
    const { container } = render(<ChangeLine value={100} pct={12.3456} currency="USD" />);
    expect(container.querySelector('.hero-change-pct')!.textContent).toBe("+1'234.56%");
  });
});

describe('Value', () => {
  it('right-aligns tabular numbers and colors signed values', () => {
    const { container } = render(
      <>
        <Value value={-3.5} format="money" currency="USD" signed />
        <Value value={0.05} format="percent" signed />
        <Value value="0.12345678" format="number" />
      </>,
    );
    const spans = container.querySelectorAll('span.num');
    expect(spans[0]!.textContent).toBe('-3.50');
    expect(spans[0]!.className).toContain('negative');
    expect(spans[1]!.textContent).toBe('+5.00%');
    expect(spans[2]!.textContent).toBe('0.12345678');
  });
});

describe('BarRows', () => {
  const rows = [
    { key: 'BTC', label: 'BTC', value: 3000, share: 0.75 },
    { key: 'ETH', label: 'ETH', value: 1000, share: 0.25 },
  ];

  it('draws bars relative to the largest row with value and share', () => {
    const { container } = inRouter(<BarRows rows={rows} format="money" currency="CHF" linkTo={(row) => `/assets/${row.key}`} />);
    const fills = container.querySelectorAll<HTMLElement>('.bar-fill-neutral');
    expect(fills[0]!.style.width).toBe('100%');
    expect(fills[1]!.style.width).toBe(`${(1000 / 3000) * 100}%`);
    expect(screen.getByText("3'000.00")).toBeTruthy();
    expect(screen.getByText('75.0%')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'BTC' }).getAttribute('href')).toBe('/assets/BTC');
  });

  it('diverges from the middle: gains green to the right, losses red to the left', () => {
    const { container } = inRouter(
      <BarRows
        rows={[
          { key: 'a', label: 'A', value: 200, share: null },
          { key: 'b', label: 'B', value: -100, share: null },
        ]}
        format="money"
        currency="USD"
        diverging
      />,
    );
    const gain = container.querySelector<HTMLElement>('.bar-fill-positive')!;
    const loss = container.querySelector<HTMLElement>('.bar-fill-negative')!;
    expect(gain.style.left).toBe('50%');
    expect(gain.style.width).toBe('50%');
    expect(loss.style.right).toBe('50%');
    expect(loss.style.width).toBe('25%');
    expect(screen.getByText('+200.00').className).toContain('positive');
    expect(screen.getByText('-100.00').className).toContain('negative');
  });

  it('uses the full width for diverging bars when there is no loss', () => {
    const { container } = inRouter(
      <BarRows
        rows={[
          { key: 'a', label: 'A', value: 200, share: null },
          { key: 'b', label: 'B', value: 100, share: null },
        ]}
        format="money"
        diverging
      />,
    );
    const fills = container.querySelectorAll<HTMLElement>('.bar-fill-positive');
    expect(fills[0]!.style.left).toBe('0px');
    expect(fills[0]!.style.width).toBe('100%');
    expect(container.querySelector('.diverging')).toBeNull();
  });

  it('shows an empty text without rows', () => {
    inRouter(<BarRows rows={[]} format="money" empty="No fees in this range" />);
    expect(screen.getByText('No fees in this range')).toBeTruthy();
  });
});

describe('DataTable', () => {
  const rows = [
    { id: 'a', name: 'Alpha', amount: 2 },
    { id: 'b', name: 'Beta', amount: 3 },
    { id: 'c', name: 'Gamma', amount: 1 },
  ];
  const columns = [
    { key: 'name', label: 'Name', total: 'Total', render: (row: (typeof rows)[number]) => row.name },
    {
      key: 'amount',
      label: 'Amount',
      align: 'right' as const,
      hideOnPhone: true,
      total: '6',
      render: (row: (typeof rows)[number]) => <Value value={row.amount} format="money" currency="CHF" />,
    },
  ];

  it('right-aligns number columns, shows a totals row and hides phone-optional columns by class', () => {
    const { container } = render(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} />);
    const cell = container.querySelector('tbody td:nth-child(2)')!;
    expect(cell.className).toBe('num hide-phone');
    expect(cell.textContent).toBe('2.00');
    expect(container.querySelector('tfoot')!.textContent).toBe('Total6');
  });

  it('says when a wide table scrolls sideways and makes it a focusable region', () => {
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe: () => void;
        constructor(callback: () => void) {
          this.observe = () => {
            resized = callback;
          };
        }
        disconnect() {}
      },
    );
    render(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} />);
    expect(screen.getByText('Scroll sideways for more columns')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Table, scrolls sideways' }).getAttribute('tabindex')).toBe('0');
    scrollWidth.mockReturnValue(358);
    act(() => resized());
    expect(screen.queryByText('Scroll sideways for more columns')).toBeNull();
  });

  it('shows the empty text', () => {
    render(<DataTable rows={[]} columns={columns} rowKey={(row) => row.id} empty="No trades in this range" />);
    expect(screen.getByText('No trades in this range')).toBeTruthy();
  });
});

describe('TimeChart (uPlot)', () => {
  const data: TimeSeries = {
    days: ['2026-11-18', '2026-11-19', '2026-11-20'],
    series: [
      { key: 'netWorth', label: 'Net worth', values: [1000, 1500, 1234.5] },
      { key: 'netInvested', label: 'Net invested', values: [1000, 1000, 1300] },
    ],
  };

  it('renders a uPlot canvas and a readout of the hovered day in CHF', () => {
    const { container } = render(<TimeChart data={data} format="money" currency="CHF" />);
    expect(container.querySelector('.uplot canvas')).not.toBeNull();
    const readout = container.querySelector('.chart-readout') as HTMLElement;
    hover(charts.at(-1)!, 2);
    expect(within(readout).getByText('20 Nov 2026')).toBeTruthy();
    expect(within(readout).getByText("1'234.50")).toBeTruthy();
  });

  it('formats the readout in USD and follows the hovered point', () => {
    const { container } = render(<TimeChart data={{ ...data, series: [{ key: 'v', label: 'Value', values: [1000, 2500.25, 1234.5] }] }} format="money" currency="USD" />);
    const readout = container.querySelector('.chart-readout') as HTMLElement;
    const chart = charts.at(-1)!;
    hover(chart, 2);
    expect(within(readout).getByText("1'234.50")).toBeTruthy();
    hover(chart, 1);
    expect(within(readout).getByText('19 Nov 2026')).toBeTruthy();
    expect(within(readout).getByText("2'500.25")).toBeTruthy();
  });

  it('moves through the days with the arrow keys and shows no day on new data', async () => {
    const { container, rerender } = render(<TimeChart data={data} format="money" currency="CHF" />);
    // uPlot sets up its scales right after the first render.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const canvas = container.querySelector('.chart-canvas') as HTMLElement;
    const title = () => container.querySelector('.chart-readout-title')?.textContent;
    expect(canvas.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(canvas, { key: 'ArrowLeft' });
    expect(title()).toBe('19 Nov 2026');
    fireEvent.keyDown(canvas, { key: 'Home' });
    expect(title()).toBe('18 Nov 2026');
    // Keyboard steps are announced; mouse moves are not.
    expect(container.querySelector('[aria-live]')!.textContent).toBe("18 Nov 2026: Net worth 1'000.00, Net invested 1'000.00");
    fireEvent.mouseMove(canvas);
    expect(container.querySelector('[aria-live]')!.textContent).toBe('');
    rerender(<TimeChart data={{ ...data }} format="money" currency="CHF" />);
    expect(title()).toBeUndefined();
  });

  it('shows a known day between gaps as a point', () => {
    render(<TimeChart data={{ days: data.days, series: [{ key: 'v', label: 'Value', values: [null, 10, null] }] }} format="money" currency="CHF" />);
    // uPlot keeps the point filter as a function: the indices it draws.
    const drawnPoints = (chart: uPlot) => (chart.series[1]!.points!.filter as (u: uPlot, series: number, show: boolean) => number[] | null)(chart, 1, true);
    expect(drawnPoints(charts.at(-1)!)).toEqual([1]);
    render(<TimeChart data={data} format="money" currency="CHF" />);
    expect(drawnPoints(charts.at(-1)!)).toBeNull();
  });

  it('shows a single day around that day only', async () => {
    render(<TimeChart data={{ days: ['2026-01-01'], series: [{ key: 'v', label: 'Value', values: [5] }] }} format="money" currency="CHF" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const chart = charts.at(-1)!;
    const day = Date.parse('2026-01-01T00:00:00Z') / 1000;
    expect([chart.scales.x.min, chart.scales.x.max]).toEqual([day - 43200, day + 43200]);
  });

  it('keeps value axis labels distinct', () => {
    expect(valueLabels([100000, 120000, 140000], 'money', 'CHF')).toEqual(['100k', '120k', '140k']);
    expect(valueLabels([100000, 100000.5, 100001], 'money', 'USD')).toEqual(["100'000.0", "100'000.5", "100'001.0"]);
    expect(valueLabels([0.1, 0.1001, 0.1002], 'percent', 'CHF')).toEqual(['10.00%', '10.01%', '10.02%']);
    expect(valueLabels([100000, 100002.5, 100005], 'money', 'CHF')).toEqual(["100'000.0", "100'002.5", "100'005.0"]);
    expect(valueLabels([100000, 100000.25, 100000.5], 'money', 'USD')).toEqual(["100'000.00", "100'000.25", "100'000.50"]);
    expect(valueLabels([0.25, 0.250000001, 0.250000002], 'percent', 'CHF')).toEqual(['25.0000000%', '25.0000001%', '25.0000002%']);
  });

  it('shows an empty state without data', () => {
    const { container } = render(<TimeChart data={{ days: [], series: [] }} format="money" currency="CHF" />);
    expect(screen.getByText('No data for this period')).toBeTruthy();
    expect(container.querySelector('canvas')).toBeNull();
  });
  it('draws a log scale without the values at or below zero, and stays linear when none is above zero', async () => {
    const withZero: TimeSeries = { days: data.days, series: [{ key: 'netWorth', label: 'Net worth', values: [0, 1500, 1234.5] }] };
    const { container, rerender } = render(<TimeChart data={withZero} format="money" currency="CHF" logScale />);
    expect(charts.at(-1)!.scales.y!.distr).toBe(3);
    expect(charts.at(-1)!.data[1]).toEqual([null, 1500, 1234.5]);
    // The readout still shows the real value of the first day.
    hover(charts.at(-1)!, 0);
    expect(container.querySelector('.chart-readout')?.textContent).toContain('0.00');
    // A hero chart shows a value left alone between the gaps as a point.
    rerender(<TimeChart data={{ days: data.days, series: [{ key: 'v', label: 'Value', values: [0, 100, 0] }] }} format="money" currency="CHF" logScale />);
    const drawn = charts.at(-1)!.series[1]!.points!.filter as (u: uPlot, series: number, show: boolean) => number[] | null;
    expect(drawn(charts.at(-1)!, 1, true)).toEqual([1]);
    // A flat line gets a band around it.
    rerender(<TimeChart data={{ days: data.days, series: [{ key: 'v', label: 'Value', values: [0.1, 0.10000000000000002, 0.1] }] }} format="price" currency="CHF" logScale />);
    // uPlot sets up its scales right after the render.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(charts.at(-1)!.scales.y!.min).toBeCloseTo(0.09);
    rerender(<TimeChart data={{ days: data.days, series: [{ key: 'v', label: 'Value', values: [0, -5, 0] }] }} format="money" currency="CHF" logScale />);
    expect(charts.at(-1)!.scales.y!.distr).toBe(1);
  });

  it('gives a hero chart a value axis on the right, hidden for amounts in privacy mode, kept for percentages', () => {
    const { rerender } = render(<TimeChart data={data} format="money" currency="CHF" />);
    expect(charts.at(-1)!.axes[1]).toMatchObject({ show: true, side: 1 });
    act(() => setAmountsHidden(true));
    expect(charts.at(-1)!.axes[1]!.show).toBe(false);
    rerender(<TimeChart data={data} format="percent" />);
    expect(charts.at(-1)!.axes[1]!.show).toBe(true);
    act(() => setAmountsHidden(false));
  });

  it('gives a hero chart a slim readout: the legend, and while hovered the day and each value', () => {
    const { container } = render(<TimeChart data={{ ...data, series: [data.series[0]!, { ...data.series[1]!, values: [null, 1000, 1300] }] }} format="money" currency="CHF" dashed={['netInvested']} />);
    const readout = container.querySelector('.chart-readout.compact') as HTMLElement;
    expect(readout.textContent).toBe('Net worthNet invested');
    expect(readout.querySelectorAll('.swatch.dashed')).toHaveLength(1);
    const chart = charts.at(-1)!;
    hover(chart, 0);
    // A hero never shows n/a.
    expect(readout.textContent).toBe("18 Nov 20261'000.00none");
    hover(chart, 2);
    expect(readout.textContent).toBe("20 Nov 20261'234.501'300.00");
    hover(chart, null);
    expect(readout.textContent).toBe('Net worthNet invested');
  });

  it('tells the page that nothing is hovered when a hovered chart is replaced', () => {
    const onHover = vi.fn();
    const { rerender } = render(<TimeChart data={data} format="money" currency="CHF" onHover={onHover} />);
    const chart = charts.at(-1)!;
    hover(chart, 0);
    expect(onHover).toHaveBeenLastCalledWith(0);
    rerender(<TimeChart data={{ ...data }} format="money" currency="CHF" onHover={onHover} />);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it('gives each readout value the width of its widest text, so scrubbing never re-wraps the readout', () => {
    const { container } = render(<TimeChart data={{ ...data, series: [{ key: 'v', label: 'Value', values: [5, 123456.5, 7] }] }} format="money" currency="CHF" />);
    hover(charts.at(-1)!, 0);
    // "123'456.50" is 10 characters.
    expect((container.querySelector('.chart-readout-item b') as HTMLElement).style.minWidth).toBe('10ch');
  });

  it('groups the trade marks and names the trades under the finger', async () => {
    const days = Array.from({ length: 200 }, (_, index) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10));
    const prices: TimeSeries = { days, series: [{ key: 'price', label: 'BTC price', values: days.map(() => 50_000) }] };
    const markers = [
      ...days.slice(0, 150).map((day) => ({ day, side: 'buy' as const, quantity: '0.001', price: 50_000 })),
      { day: days[100]!, side: 'sell' as const, quantity: '0.5', price: 60_000 },
    ];
    const { container } = render(<TimeChart data={prices} format="money" currency="CHF" markers={markers} tradeUnit="BTC" />);
    const note = () => container.querySelector('.chart-readout-note')!.textContent!.trim();
    expect(note()).toBe('150 buys 1 sell');
    const chart = charts.at(-1)!;
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    hover(chart, 100);
    // 600 px for 200 days: a slice of 12 px holds 4 days of buys, and the lone sell stays its own mark.
    expect(note()).toContain(" buys, 0.004 BTC, about 50'000.00");
    expect(note()).toContain("Sell 0.5 BTC, about 60'000.00");
    hover(chart, 180);
    expect(note()).toBe('');
  });

  it('follows a finger on the chart and lets the page take over a vertical drag', async () => {
    const { container } = render(<TimeChart data={data} format="money" currency="CHF" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const chart = charts.at(-1)!;
    const setCursor = vi.spyOn(chart, 'setCursor');
    vi.spyOn(chart.over, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 300, height: 160 } as DOMRect);
    const pointer = (type: string, init: PointerEventInit) => {
      const event = new PointerEvent(type, { bubbles: true, cancelable: true, ...init });
      chart.over.dispatchEvent(event);
      return event;
    };
    // The mouse is uPlot's own.
    pointer('pointerdown', { pointerType: 'mouse', clientX: 50, clientY: 50 });
    expect(setCursor).not.toHaveBeenCalled();
    // A finger: no mouse events after it (prevented), the crosshair under it, kept inside the plot.
    expect(pointer('pointerdown', { pointerType: 'touch', clientX: 110, clientY: 60 }).defaultPrevented).toBe(true);
    expect(setCursor).toHaveBeenLastCalledWith({ left: 100, top: 40 });
    pointer('pointermove', { pointerType: 'touch', clientX: 900, clientY: 60 });
    expect(setCursor).toHaveBeenLastCalledWith({ left: 300, top: 40 });
    // The page scrolls (the browser cancels the pointer): the crosshair goes.
    pointer('pointercancel', { pointerType: 'touch' });
    expect(setCursor).toHaveBeenLastCalledWith({ left: -10, top: -10 });
    // A long press opens no menu.
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    chart.over.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    expect(container.querySelector('.chart-canvas')).not.toBeNull();
  });

  it('zooms and moves only while its Move button is on, keeps the zoom for reading values and resets it', async () => {
    const days = Array.from({ length: 60 }, (_, index) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10));
    const long: TimeSeries = { days, series: [{ key: 'netWorth', label: 'Net worth', values: days.map((_, index) => 1000 + index) }] };
    const { container, rerender } = render(<TimeChart data={long} format="money" currency="CHF" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    let chart = charts.at(-1)!;
    const shown = () => ({ min: chart.scales.x!.min!, max: chart.scales.x!.max! });
    const full = shown();
    const button = () => screen.getByRole('button', { name: 'Zoom and move the chart' });
    const reset = () => container.querySelector<HTMLButtonElement>('.chart-zoom-reset')!;
    const frame = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const plot = () => vi.spyOn(chart.over, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width: 300, height: 100 }));
    const wheel = async () => {
      const event = new WheelEvent('wheel', { deltaY: -500, clientX: 150, bubbles: true, cancelable: true });
      act(() => void chart.over.dispatchEvent(event));
      await frame();
      return event;
    };
    const pointer = (type: string, clientX: number) =>
      act(() => void chart.over.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', pointerId: 1, button: 0, clientX, clientY: 50, bubbles: true })));
    plot();
    // Off when the chart loads: the wheel scrolls the page, a drag or a double click does nothing.
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect((await wheel()).defaultPrevented).toBe(false);
    pointer('pointerdown', 100);
    pointer('pointermove', 200);
    pointer('pointerup', 200);
    await frame();
    expect(shown()).toEqual(full);
    expect(reset().hidden).toBe(true);
    // Move on: the wheel zooms around the pointer, the readout names the days in view.
    fireEvent.click(button());
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect((await wheel()).defaultPrevented).toBe(true);
    const zoomed = shown();
    expect(zoomed.max - zoomed.min).toBeLessThan(full.max - full.min);
    expect((zoomed.min + zoomed.max) / 2).toBeCloseTo((full.min + full.max) / 2);
    expect(reset().hidden).toBe(false);
    expect(container.querySelector('.chart-readout-title')!.textContent).toMatch(/^\d+ \w{3} 2026 to \d+ \w{3} 2026$/);
    // A drag to the right shows earlier days; never before the first day.
    pointer('pointerdown', 100);
    pointer('pointermove', 2000);
    pointer('pointerup', 2000);
    await frame();
    expect(shown()).toEqual({ min: full.min, max: full.min + (zoomed.max - zoomed.min) });
    const moved = shown();
    // Values again: the zoom stays. Lin / Log draws a new chart of the same data: the zoom and the mode stay too.
    fireEvent.click(button());
    expect(shown()).toEqual(moved);
    rerender(<TimeChart data={long} format="money" currency="CHF" logScale />);
    await frame();
    expect(charts.at(-1)).not.toBe(chart);
    chart = charts.at(-1)!;
    plot();
    expect(shown().min).toBeCloseTo(moved.min);
    expect(reset().hidden).toBe(false);
    // The button resets.
    fireEvent.click(reset());
    await frame();
    expect(shown()).toEqual(full);
    expect(reset().hidden).toBe(true);
    // A double click resets in the Move mode.
    fireEvent.click(button());
    await wheel();
    expect(reset().hidden).toBe(false);
    for (let click = 0; click < 2; click++) {
      pointer('pointerdown', 150);
      pointer('pointerup', 150);
    }
    await frame();
    expect(shown()).toEqual(full);
    // New data (another range): unzoomed and Move off again.
    await wheel();
    expect(reset().hidden).toBe(false);
    rerender(<TimeChart data={{ ...long }} format="money" currency="CHF" logScale />);
    await frame();
    chart = charts.at(-1)!;
    expect(shown()).toEqual(full);
    expect(reset().hidden).toBe(true);
    expect(button().getAttribute('aria-pressed')).toBe('false');
  });

  it('remembers the log scale on the device, linear by default', () => {
    render(<ScaleToggle />);
    const log = screen.getByRole('button', { name: 'Log' });
    expect(log.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(log);
    expect(log.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem('wealthview.logScale')).toBe('1');
    fireEvent.click(log);
    expect(window.localStorage.getItem('wealthview.logScale')).toBe('0');
  });

  it('puts log ticks at 1, 2 and 5 times a power of ten, with fallbacks for wide and narrow ranges', () => {
    expect(logSplits(800, 120_000, 8)).toEqual([1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000]);
    expect(valueLabels(logSplits(800, 120_000, 8), 'money', 'CHF')).toEqual(['1k', '2k', '5k', '10k', '20k', '50k', '100k']);
    // Too many for the height: the powers of ten.
    expect(logSplits(800, 120_000, 4)).toEqual([1000, 10_000, 100_000]);
    // Fewer than three: 1, 2, 3 and 5, then every step of the decade, then even linear steps.
    expect(logSplits(24_000, 120_000, 6)).toEqual([30_000, 50_000, 100_000]);
    expect(logSplits(2500, 4800, 6)).toEqual([3000, 4000]);
    expect(logSplits(52_000, 58_000, 5)).toEqual([52_000, 54_000, 56_000, 58_000]);
    expect(logSplits(0, 100, 5)).toEqual([]);
    // Two equal prices that differ in the last digit after a conversion: a few ticks, no endless loop.
    expect(logSplits(0.1, 0.10000000000000002, 4).length).toBeLessThanOrEqual(5);
  });
});

describe('MonthBars', () => {
  it('draws bars and reads out the last month with the net of both series', () => {
    const { container } = render(
      <MonthBars
        months={['2026-10', '2026-11']}
        series={[
          { key: 'in', label: 'Deposits', values: [1000, 2000] },
          { key: 'out', label: 'Withdrawals', values: [0, 500] },
        ]}
        format="money"
        currency="CHF"
      />,
    );
    expect(container.querySelector('canvas')).not.toBeNull();
    const readout = container.querySelector('.chart-readout') as HTMLElement;
    expect(within(readout).getByText('Nov 2026')).toBeTruthy();
    expect(within(readout).getByText("1'500.00")).toBeTruthy();
    const chart = charts.at(-1)!;
    hover(chart, 0);
    expect(within(readout).getByText('Oct 2026')).toBeTruthy();
    expect(within(readout).getAllByText("1'000.00")).toHaveLength(2);
  });
});

describe('WarningStrip', () => {
  const kraken = mockResponse('sources').sources[0]!;
  const krakenAccount = kraken.accounts[0]!.id;

  it('says the most urgent one in a line with the way to fix it, the others after a tap on it', () => {
    inRouter(
      <WarningStrip
        warnings={[
          { kind: 'incomplete_history', message: 'Kraken history starts 2024-01-01.', ref: null },
          { kind: 'stale_price', message: 'DOT: the newest price is from 2026-11-16.', ref: 'DOT' },
        ]}
      />,
    );
    const line = screen.getByRole('button', { name: /The price of DOT is outdated/ });
    expect(line.textContent).toBe('The price of DOT is outdated+1');
    expect(screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['View', '/investments']]);
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('status').textContent).toContain('DOT: valued with the last known price.');
    const history = screen.getByRole('link', { name: /An account's history is incomplete/ });
    expect(history.getAttribute('href')).toBe('/sources');
    expect(history.textContent).toContain('Kraken history starts 2024-01-01.');
    fireEvent.click(line);
    expect(screen.queryByText(/Kraken history starts/)).toBeNull();
  });

  it('syncs a failed source again on the spot, and says when even that does not work', async () => {
    let online = false;
    const calls = stubApi(() => (online ? undefined : Response.json({ error: 'x', message: 'x' }, { status: 503 })));
    const onRetry = vi.fn();
    const warnings = [{ kind: 'sync_failed' as const, message: 'Kraken: HTTP 503', ref: kraken.id }];
    const { rerender } = inRouter(<WarningStrip warnings={warnings} sources={[kraken]} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const again = await screen.findByRole('button', { name: 'Connection failed, retry' });
    expect(onRetry).not.toHaveBeenCalled();
    online = true;
    fireEvent.click(again);
    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
    expect(calls.map((call) => call.path)).toEqual([`/api/sources/${kraken.id}/sync`, `/api/sources/${kraken.id}/sync`]);
    rerender(
      <MemoryRouter>
        <WarningStrip warnings={warnings} sources={[{ ...kraken, status: 'syncing' }]} onRetry={onRetry} />
      </MemoryRouter>,
    );
    expect(screen.getByText(`Trying ${kraken.name} again`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('groups equal warnings into one that lists every asset', () => {
    inRouter(
      <WarningStrip
        warnings={['AAA', 'BBB', 'CCC', 'DDD'].map((symbol) => ({ kind: 'unpriced' as const, message: `${symbol} (${symbol}) has no price source. Map it in Settings.`, ref: symbol }))}
      />,
    );
    const line = screen.getByRole('button', { name: '4 assets have no price' });
    expect(screen.getByRole('link', { name: 'Set price' }).getAttribute('href')).toBe('/settings#prices');
    fireEvent.click(line);
    expect(screen.getByRole('status').textContent).toContain('AAA, BBB, CCC, DDD: not included in the total until you set a price source.');
  });

  it('shows a first import as running instead of an incomplete history', () => {
    const importing = { ...kraken, status: 'syncing' as const, lastOkAt: null, progress: { done: 1500, label: 'Kraken ledger entries' } };
    inRouter(
      <WarningStrip
        warnings={[{ kind: 'incomplete_history', message: 'Kraken history starts 2024-01-01.', ref: krakenAccount }]}
        sources={[importing]}
      />,
    );
    expect(screen.queryByText(/incomplete/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'First import of Kraken running' }));
    expect(screen.getByRole('link', { name: 'Sources' }).getAttribute('href')).toBe('/sources');
    expect(screen.getByRole('status').textContent).toContain("1'500 Kraken ledger entries read so far");
  });

  it('keeps the incomplete history once the source finished a sync', () => {
    inRouter(
      <WarningStrip
        warnings={[{ kind: 'incomplete_history', message: 'Kraken history starts 2024-01-01.', ref: krakenAccount }]}
        sources={[kraken]}
      />,
    );
    expect(screen.getByRole('button', { name: 'An account\'s history is incomplete' })).toBeTruthy();
    expect(screen.queryByText(/First import/)).toBeNull();
  });
});

describe('Info', () => {
  const tip = () => screen.queryByRole('tooltip')?.textContent ?? null;
  it('shows its text to the mouse and to a tap, and hides it again', () => {
    render(<Info>Why it is so</Info>);
    const button = screen.getByRole('button', { name: 'Explanation' });
    expect(tip()).toBeNull();
    fireEvent.pointerEnter(button, { pointerType: 'mouse' });
    expect(tip()).toBe('Why it is so');
    fireEvent.pointerLeave(button, { pointerType: 'mouse' });
    expect(tip()).toBeNull();
    fireEvent.click(button);
    expect(tip()).toBe('Why it is so');
    fireEvent.pointerDown(document.body);
    expect(tip()).toBeNull();
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(tip()).toBeNull();
  });
});
