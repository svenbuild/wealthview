// Mounts a uPlot chart that fills its box (resizes with it) and shows a readout above the plot, never on it: the
// hovered point (date and the value of each line), or the last point when nothing is hovered (which also works as
// the legend). The compact readout of a hero chart is one slim line: the legend, and only while a finger or the
// mouse is on the chart the date and the values; its tools sit at the end of that line. Either way the readout keeps its size, so the chart under the finger
// never moves.
// A time chart (zoomKey set) has a row of tools under the plot: "Reset zoom" while zoomed, the Move button and the
// page's own toggles (Lin / Log). The Move button belongs to its chart and is off whenever the chart loads: while it is
// on, gestures zoom and move the chart (zoom.ts) and the readout shows the days in view instead of a day's values.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import uPlot from 'uplot';
import { currencyCodesShown } from '../format';
import { firstTime, motionOff } from '../motion';
import { Icon } from '../layout/icons';
import { morphFrom, shapeOf, type Morph, type Shape } from './morph';
import { followPointer, hideCursor, stepCursor } from './uplot';
import { followZoom, fullWindow, isZoomed, moveWindow, shownWindow, windowText, type TimeWindow, type Zoom } from './zoom';

interface ChartConfig {
  options: uPlot.Options;
  data: uPlot.AlignedData;
}

export interface ReadoutItem {
  key: string;
  label: string;
  /** CSS variable of the swatch color; none = no swatch (computed values). */
  colorVar?: string;
  /** Swatch color that wins over colorVar (e.g. an asset's color). */
  color?: string;
  dashed?: boolean;
  value: string;
}

/** The readout of one point: its title (the date) and the values. */
export interface Readout {
  title: string;
  items: ReadoutItem[];
}

interface ChartFrameProps {
  /** Memoized by the caller (a new object rebuilds the chart); null = nothing to draw. */
  config: ChartConfig | null;
  height: number;
  label: string;
  /** Number of points (days, months). */
  count: number;
  /** Readout of a point. Memoized by the caller (useCallback): the widest value of each line is measured once. */
  readoutAt(index: number): Readout;
  /** Points among which the widest text of each value is, when the caller knows them (widest.ts); default: every point. */
  widestAt?: number[];
  /** Hero charts: the slim one-line readout described above; new data moves the line to its new shape. */
  compact?: boolean;
  /** Second line of a compact readout for the hovered point (null = nothing hovered), e.g. the trades there. */
  note?(index: number | null): ReactNode;
  /** Called with the hovered point, null when the pointer leaves. */
  onHover?(index: number | null): void;
  /**
   * Time charts: turns on zoom and the tools row. The zoom stays while this stays the same object (the data), so Lin /
   * Log or privacy mode keep it and new data (another range) resets it.
   */
  zoomKey?: object;
  /** More toggles at the end of the tools row (Lin / Log). */
  tools?: ReactNode;
}

export function ChartFrame({ config, height, label, count, readoutAt, widestAt, compact = false, note, onHover, zoomKey, tools }: ChartFrameProps) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<uPlot | null>(null);
  const zoomRef = useRef<Zoom | null>(null);
  // The window of the last chart, kept for the next chart of the same data.
  const keptRef = useRef<{ key: object | undefined; window: TimeWindow } | null>(null);
  // What the last hero line looked like: the next one moves from there.
  const shapeRef = useRef<Shape | null>(null);
  // The days in view (Move mode), written straight into the page: no React render per frame.
  const spanRef = useRef<HTMLSpanElement>(null);
  // The data the Move mode was turned on for: new data (another range) turns it off again.
  const [moveKey, setMoveKey] = useState<object | null>(null);
  const move = zoomKey !== undefined && moveKey === zoomKey;
  // The chart (by its config) that is zoomed in now; a new chart starts unzoomed unless it keeps the zoom.
  const [zoomedConfig, setZoomedConfig] = useState<ChartConfig | null>(null);
  // The hovered point belongs to one chart: new data (other range or currency) starts at the last point again.
  const [hover, setHover] = useState<{ config: ChartConfig; index: number } | null>(null);
  // Screen readers hear the readout only after an arrow key, not on every mouse move.
  const [keyboard, setKeyboard] = useState(false);
  // Kept in a ref, so a new callback on every render does not rebuild the chart.
  const reportHover = useRef(onHover);
  const moveRef = useRef(move);
  const zoomKeyRef = useRef(zoomKey);
  useEffect(() => {
    reportHover.current = onHover;
    moveRef.current = move;
    zoomKeyRef.current = zoomKey;
  });

  useEffect(() => {
    const element = ref.current;
    if (!element || !config) return;
    let last: number | null = null;
    let morph: Morph | null = null;
    let gone = false;
    const follow = (u: uPlot) => {
      const index = u.cursor.idx ?? null;
      if (index === last) return;
      last = index;
      // A finger on the chart reads the finished line.
      if (index !== null) {
        morph?.finish();
        delete element.dataset.opening;
      }
      setHover(index === null ? null : { config, index });
      reportHover.current?.(index);
    };
    const zoomable = zoomKeyRef.current !== undefined;
    const kept = keptRef.current?.key === zoomKeyRef.current ? keptRef.current?.window : null;
    let wasZoomed = false;
    const scaled = (u: uPlot, key: string) => {
      if (key !== 'x' || !zoomable) return;
      const window = shownWindow(u);
      keptRef.current = { key: zoomKeyRef.current, window };
      if (spanRef.current) spanRef.current.textContent = windowText(window);
      if (isZoomed(window, fullWindow(u)) !== wasZoomed) {
        wasZoomed = !wasZoomed;
        setZoomedConfig(wasZoomed ? config : null);
      }
    };
    const hooks = { ...config.options.hooks, setCursor: [...(config.options.hooks?.setCursor ?? []), follow], setScale: [...(config.options.hooks?.setScale ?? []), scaled] };
    const cursor: uPlot.Cursor = {
      ...config.options.cursor,
      // Move mode: no crosshair and no readout of a day.
      move: (_u, left, top) => (moveRef.current && zoomable ? [-10, -10] : [left, top]),
      // A double click resets the zoom only in the Move mode (zoom.ts), not by uPlot.
      // Leaving the plot for its scale keeps the crosshair (followPointer).
      bind: { dblclick: () => null, mouseleave: () => null },
    };
    const before = shapeRef.current;
    const ready = (u: uPlot) => {
      if (!compact) return;
      shapeRef.current = shapeOf(u, config.data);
      if (!before || (kept && isZoomed(kept, fullWindow(u))) || motionOff()) return;
      // uPlot is still in the middle of its first drawing: right after it, before anything is on the screen.
      queueMicrotask(() => {
        if (!gone) morph = morphFrom(u, config.data, before, shapeRef.current!);
      });
    };
    // The first line after the app was opened draws itself (ui.css).
    if (compact && !before && firstTime('line')) element.dataset.opening = '';
    else delete element.dataset.opening;
    const chart = new uPlot({ ...config.options, hooks: { ...hooks, ready: [ready] }, cursor, width: element.clientWidth || 600 }, config.data, element);
    chartRef.current = chart;
    zoomRef.current = zoomable ? followZoom(chart, () => moveRef.current) : null;
    if (kept && zoomRef.current) chart.setScale('x', moveWindow(kept, fullWindow(chart), 0, 0, 1));
    const stopTouch = followPointer(chart);
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      if (width > 0 && width !== chart.width) chart.setSize({ width, height: config.options.height });
    });
    observer.observe(element);
    return () => {
      // A chart replaced while hovered (new data, size or privacy mode) tells the page that nothing is hovered now.
      if (last !== null) reportHover.current?.(null);
      observer.disconnect();
      gone = true;
      morph?.stop();
      stopTouch();
      zoomRef.current?.stop();
      zoomRef.current = null;
      chart.destroy();
      chartRef.current = null;
    };
  }, [config, compact]);

  // Into the Move mode: the crosshair goes and the readout shows the days in view.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !move) return;
    hideCursor(chart);
    if (spanRef.current && chart.scales.x?.min != null) spanRef.current.textContent = windowText(shownWindow(chart));
  }, [move, config]);

  // Each value gets the width of its widest text over all points: a value that grows while scrubbing never wraps
  // the readout onto another line. Measured again for each chart (new data, privacy mode on or off).
  const widths = useMemo(() => {
    const widest = new Map<string, number>();
    if (!config) return widest;
    for (const index of widestAt ?? Array.from({ length: count }, (_, position) => position)) {
      for (const item of readoutAt(index).items) widest.set(item.key, Math.max(widest.get(item.key) ?? 0, item.value.length));
    }
    return widest;
  }, [count, readoutAt, widestAt, config]);

  if (!config) {
    return (
      <div className="chart-empty" style={{ height }}>
        No data for this period
      </div>
    );
  }
  const active = hover?.config === config && !move ? hover.index : null;
  const readout = readoutAt(active ?? count - 1);
  // Compact: the legend (names) while nothing is hovered, the date and the values (no names) while it is.
  const showValues = !compact || active !== null;
  const showLabels = !compact || active === null;
  const toolsRow =
    zoomKey !== undefined ? (
      // On a hero chart they make room for the values under a finger.
      <div className={compact ? (active === null ? 'chart-tools compact' : 'chart-tools compact away') : 'chart-tools'}>
        {/* Shown only while zoomed; the switches keep their place at the end, so the row never jumps. */}
        <button type="button" className="chart-tool chart-zoom-reset" hidden={zoomedConfig !== config} onClick={() => zoomRef.current?.reset()}>
          Reset zoom
        </button>
        {tools}
        <button
          type="button"
          className="chart-tool chart-move"
          aria-pressed={move}
          aria-label="Zoom and move the chart"
          title="Zoom and move the chart"
          onClick={() => setMoveKey(move ? null : zoomKey)}
        >
          <Icon name="Move" size={16} />
        </button>
      </div>
    ) : null;
  return (
    <figure className="chart">
      {toolsRow}
      <figcaption className={['chart-readout', compact ? 'compact' : '', currencyCodesShown() ? 'codes' : ''].filter(Boolean).join(' ')}>
        {move ? (
          <span className="chart-readout-line">
            <span className="chart-readout-title" ref={spanRef} />
          </span>
        ) : (
          <span className="chart-readout-line">
            {showValues ? <span className="chart-readout-title">{readout.title}</span> : null}
            {readout.items.map((item) => (
              <span className="chart-readout-item" key={item.key}>
                {item.colorVar ? <i className={item.dashed ? 'swatch dashed' : 'swatch'} style={{ color: item.color ?? `var(${item.colorVar})` }} /> : null}
                {showLabels || !item.colorVar ? <span>{item.label}</span> : null}
                {showValues ? (
                  <b className="num" style={widths.has(item.key) ? { minWidth: `${widths.get(item.key)}ch` } : undefined}>
                    {item.value}
                  </b>
                ) : null}
              </span>
            ))}
          </span>
        )}
        {compact && note ? <span className="chart-readout-line chart-readout-note">{note(active)}</span> : null}
      </figcaption>
      <div
        className={move ? 'chart-canvas move' : 'chart-canvas'}
        ref={ref}
        style={{ height }}
        tabIndex={0}
        role="group"
        aria-label={`${label}. Use the arrow keys to move through the days.`}
        onKeyDown={(event) => {
          // The Move mode has no day to step to.
          if (move || !chartRef.current || !stepCursor(chartRef.current, event.key)) return;
          event.preventDefault();
          setKeyboard(true);
        }}
        onMouseMove={() => setKeyboard(false)}
        onBlur={() => {
          setKeyboard(false);
          if (chartRef.current) hideCursor(chartRef.current);
        }}
      />
      <span className="visually-hidden" aria-live="polite">
        {keyboard ? `${readout.title}: ${readout.items.map((item) => `${item.label} ${item.value}`).join(', ')}` : ''}
      </span>
    </figure>
  );
}
