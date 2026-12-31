// Head of a page: one big number (net worth, total value, a holding's value), its colored change, a chart from edge to
// edge, the range pills under it (where the thumb is) and the key figures. While the chart is scrubbed the page may show the hovered day in
// the big number and the change line.
import { useCallback, useState, type ReactNode } from 'react';
import type { DisplayCurrency, RangeInfo } from '@wealthview/shared';
import { useCurrency } from '../../api/currency';
import { feeMode } from '../../api/displayQuery';
import { CountingNumber } from '../CountingNumber';
import { Info } from '../Info';
import { matchingPct } from '../derive';
import { currencyCodesShown, formatLongDay, formatSigned, formatValue, toneClass, type ValueFormat } from '../format';
import { firstTime } from '../motion';
import { MASK, useAmountsHidden } from '../privacy';
import { Value } from '../Value';

/** `waiting`: the numbers are still those before the last pick. */
export function Hero({ children, waiting = false }: { children: ReactNode; waiting?: boolean }) {
  return (
    <section className={waiting ? 'hero waiting' : 'hero'} aria-busy={waiting}>
      {children}
    </section>
  );
}

/** "since 3 Dec 2023", or "3 Dec 2023 to 30 Jun 2025" for a custom range. */
export function rangeNote(range: RangeInfo): string {
  return range.key === 'custom' ? `${formatLongDay(range.from)} to ${formatLongDay(range.to)}` : `since ${formatLongDay(range.from)}`;
}

interface BigValueProps {
  value: number | null;
  currency: DisplayCurrency;
  /** Shown instead of the number when it is not known (a hero never shows "n/a"). */
  missing?: string;
  /** The number follows a finger on the chart: no counting. */
  scrubbed?: boolean;
  /** The app's first number: it counts up once when the app opens. */
  opening?: boolean;
  /** A gain: with its sign, and colored by it. */
  signed?: boolean;
}

/** The big number. An amount counts to its new value; the currency after it is a switch to the other one. */
export function BigValue({ value, currency, missing = 'Not known yet', scrubbed = false, opening = false, signed = false }: BigValueProps) {
  const hidden = useAmountsHidden();
  const [countsUp] = useState(() => opening && firstTime('worth'));
  const text = useCallback(
    (shown: number) => (signed ? formatSigned : formatValue)(shown, 'money', currency, false, false),
    [currency, signed],
  );
  if (value === null) return <div className="hero-value hero-value-missing">{missing}</div>;
  const tone = signed ? toneClass(value) : '';
  return (
    <div className="hero-value">
      {hidden ? (
        <span className="num masked">{MASK}</span>
      ) : (
        <CountingNumber className={['num', tone, text(value).startsWith('1') ? 'starts-with-one' : ''].filter(Boolean).join(' ')} value={value} text={text} instant={scrubbed} from={countsUp ? value * 0.9 : undefined} />
      )}
      <CurrencySwitch currency={currency} />
    </div>
  );
}

/** "CHF" after a big amount: a tap shows everything in the other currency, a second one leads back. */
function CurrencySwitch({ currency }: { currency: DisplayCurrency }) {
  const { switchCurrency } = useCurrency();
  const other = currency === 'USD' ? 'CHF' : 'USD';
  return (
    <button type="button" className="currency-switch" aria-label={`Amounts in ${currency}. Show them in ${other}`} title={`Show in ${other}`} onClick={switchCurrency}>
      {currency}
    </button>
  );
}

/** "After fees": says which gains a page shows, and a tap shows the other ones, on every page. */
export function FeeSwitch() {
  const mode = feeMode.use();
  const other = mode === 'after' ? 'before' : 'after';
  return (
    <span className="fee-switch">
      <button type="button" className="currency-switch" aria-label={`Gains ${mode} fees. Show them ${other} fees`} onClick={() => feeMode.set(other)}>
        {mode === 'after' ? 'After fees' : 'Before fees'}
      </button>
      <Info>
        {mode === 'after' ? 'Every fee is taken off the gain of what it was paid for.' : 'The gains as if no fee had been paid.'} Tap the text for the other way. What a fund takes for itself is in its price already and cannot be left out.
      </Info>
    </span>
  );
}

interface ChangeLineProps {
  /** Before the change: the time it is about ("Today", "1W"). */
  label?: string;
  value: number | null;
  /** Percent of the same change; left out when unknown or when its sign disagrees with the amount. */
  pct?: number | null;
  currency: DisplayCurrency;
  /** Muted text after the change ("since 3 Dec 2023"). */
  note?: ReactNode;
  /** The change follows a finger on the chart: no counting. */
  scrubbed?: boolean;
}

/**
 * "1Y  +47'862.66  +129.10%": a change in the gain or loss color. An unknown change shows only the note; a percent that
 * does not describe the same change (other sign) is left out.
 */
export function ChangeLine({ label, value, pct, currency, note, scrubbed = false }: ChangeLineProps) {
  const shownPct = matchingPct(value, pct);
  // Privacy mode: the color would tell the sign of the hidden amount; the percent tells it anyway.
  const hidden = useAmountsHidden();
  const tone = hidden && shownPct === null ? '' : toneClass(value);
  const money = useCallback((shown: number) => formatSigned(shown, 'money', currency), [currency]);
  const percent = useCallback((shown: number) => formatSigned(shown, 'percent', currency), [currency]);
  return (
    <div className="hero-change">
      {label ? <span className="hero-change-label">{label}</span> : null}
      {value !== null ? (
        <>
          {hidden ? (
            <span className={`hero-change-value num masked ${tone}`.trim()}>{MASK}</span>
          ) : (
            <CountingNumber className={`hero-change-value num ${tone}`.trim()} value={value} text={money} instant={scrubbed} />
          )}
          {shownPct !== null ? <CountingNumber className={`hero-change-pct num ${tone}`.trim()} value={shownPct} text={percent} instant={scrubbed} /> : null}
        </>
      ) : null}
      {note ? <span className="hero-change-note">{note}</span> : null}
    </div>
  );
}

/** A short note in place of the change line. */
export function HeroNote({ children }: { children: ReactNode }) {
  return (
    <p className="hero-change">
      <span className="hero-change-note">{children}</span>
    </p>
  );
}

/**
 * The line under the big number: `hovered` while the chart is scrubbed, else `idle`. Both sit in the same place and
 * the hidden one keeps its room; the hovered line never wraps. So the chart below never moves while it is scrubbed.
 */
export function HeroLine({ idle, hovered, showHovered }: { idle: ReactNode; hovered: ReactNode; showHovered: boolean }) {
  return (
    <div className="hero-line">
      <div aria-hidden={showHovered || undefined}>{idle}</div>
      <div className="hero-line-hovered" aria-hidden={!showHovered || undefined}>
        {hovered}
      </div>
    </div>
  );
}

/**
 * Negative net invested (behind an "i"): more value was taken out than put in, usually coins sent to a wallet that is
 * not a source yet. Said calmly, so the negative number does not look like an error.
 */
export function NetInvestedNote({ value, currency }: { value: number; currency: DisplayCurrency }) {
  if (value >= 0) return null;
  return (
    <>
      Net invested is below zero: <Value value={-value} format="money" currency={currency} />
      {currencyCodesShown() ? '' : ` ${currency}`} more went out than came in. Coins sent to a wallet that is not
      connected count as withdrawn until you add it as a source.
    </>
  );
}

/** Placeholder of the chart area when there is too little history to draw a line. */
export function ChartPlaceholder({ height, children }: { height: number; children: ReactNode }) {
  return (
    <div className="hero-chart-empty" style={{ height }}>
      <svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1="30" x2="200" y2="30" />
      </svg>
      <p>{children}</p>
    </div>
  );
}

export interface Figure {
  label: string;
  /** null = not known: a quiet "Not known yet" instead of "n/a". */
  value: ReactNode | null;
  /** Explains it, behind an "i". */
  info?: ReactNode;
}

/** A figure value: the formatted number, or null when it is not known. */
export function figureValue(value: number | null, format: ValueFormat, currency?: DisplayCurrency, signed = false): ReactNode | null {
  return value === null ? null : <Value value={value} format={format} currency={currency} signed={signed} />;
}

/** Label / value pairs in a quiet grid (no boxes). */
export function Figures({ figures }: { figures: Figure[] }) {
  return (
    <dl className="figures">
      {figures.map((figure) => (
        <div className="figure" key={figure.label}>
          <dt>
            {figure.label}
            {figure.info ? <Info>{figure.info}</Info> : null}
          </dt>
          <dd>{figure.value === null ? <span className="figure-missing">Not known yet</span> : figure.value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface TabHeroProps {
  /** The page heading: what the big number is ("Net worth", "Gain"). */
  label: string;
  /** Explains the number, behind an "i". */
  info?: ReactNode;
  /** Data is there: false shows quiet placeholders in the shape of the card. */
  ready: boolean;
  value?: ReactNode;
  /** Change line or a short note under the number. */
  line?: ReactNode;
  range?: ReactNode;
  chart?: ReactNode;
  chartHeight: number;
  /** Chart runs to the screen's edges (hero line charts); framed charts with axes keep the page's margin. */
  bleed?: boolean;
  /** The numbers shown are still those before the last pick (range, currency): dimmed if it takes long. */
  waiting?: boolean;
}

/** Head of a tab: label, big number, line, chart, range pills. */
export function TabHero({ label, info, ready, value, line, range, chart, chartHeight, bleed = false, waiting = false }: TabHeroProps) {
  return (
    <Hero waiting={waiting}>
      <div className="hero-head">
        <div className="with-info">
          <h1 className="hero-label">{label}</h1>
          {info && ready ? <Info>{info}</Info> : null}
        </div>
        {ready ? (
          <>
            {value}
            {line}
          </>
        ) : (
          <div aria-hidden="true">
            <div className="skeleton skeleton-big" />
            <div className="skeleton skeleton-line" />
          </div>
        )}
      </div>
      {chart !== undefined || !ready ? (
        <div className={bleed ? 'hero-chart' : 'hero-chart inset'}>{ready ? chart : <div className="skeleton" style={{ height: chartHeight }} />}</div>
      ) : null}
      {range}
    </Hero>
  );
}
