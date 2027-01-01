// Shared parts of the plan: changes (each answers with the whole new plan), amounts and days in small print, form fields.
import { useCallback, useRef, type ReactNode } from 'react';
import type { ApiTypes, PlanResponse, RouteName } from '@wealthview/shared';
import { apiRequest, type ApiInput } from '../../api/client';
import { chfValueText, parseChfValue } from '../../components/chfValue';
import { formatShortDay } from '../../components/format';
import { Field, useAction } from '../../components/manage/manage';
import { MASK, useAmountsHidden } from '../../components/privacy';
import { Value } from '../../components/Value';

/** Shows a new plan on the page. */
export type Show = (plan: PlanResponse) => void;

type ChangeRoute = { [N in RouteName]: ApiTypes[N]['response'] extends PlanResponse ? N : never }[RouteName];

export function useChange(show: Show) {
  const { run, ...action } = useAction();
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const send = useCallback(
    <N extends ChangeRoute>(name: N, input: ApiInput<N>, onAnswer?: (answer: ApiTypes[N]['response']) => void) =>
      run(async () => {
        // One after the other: the last answer is the newest plan.
        const answer = last.current.then(() => apiRequest(name, input));
        last.current = answer.catch(() => {});
        const plan = (await answer) as ApiTypes[N]['response'];
        onAnswer?.(plan);
        show(plan as PlanResponse);
        return null;
      }),
    [run, show],
  );
  return { ...action, send };
}

/** The same color for the same thing: in the month and on the savings account. */
export const TAXES_COLOR = 'var(--series-3)';

/** An amount within a line of text: whole francs without decimals. */
export function Amount({ value }: { value: number }) {
  return Number.isInteger(value) ? <Value value={value} format="number" /> : <Value value={value} format="money" />;
}

/** After a big number or a sum: this page is always in francs, whatever is picked elsewhere. */
export const Chf = () => <small className="plan-chf"> CHF</small>;

const words = (day: string, format: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { ...format, timeZone: 'UTC' });

/** "25 January". */
export const longDay = (day: string) => words(day, { day: 'numeric', month: 'long' });

/** "20 Jan", in another year "20 Jan 2028". */
export const dayText = (day: string, today: string) => (day.slice(0, 4) === today.slice(0, 4) ? formatShortDay(day) : `${formatShortDay(day)} ${day.slice(0, 4)}`);

/** "May", in another year "May 2028". */
export const monthText = (month: string, today: string) => words(`${month}-01`, { month: 'long', ...(month.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });

/** Parts of a line, with a dot between. */
export function Dotted({ parts }: { parts: ReactNode[] }) {
  return parts
    .filter((part) => part !== null)
    .map((part, index) => (
      <span key={index}>
        {index > 0 ? ' · ' : ''}
        {part}
      </span>
    ));
}

export interface SplitPart {
  key: string;
  value: number;
  color: string;
}

/** What something is made of, as one thin bar. */
export function Split({ parts }: { parts: SplitPart[] }) {
  // Only the proportions belong in the markup, never the amounts behind a masked bar.
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  return (
    <div className="plan-split" aria-hidden="true">
      {parts.map(({ key, value, color }) => (value > 0 ? <i key={key} style={{ flexGrow: value / total, background: color }} /> : null))}
    </div>
  );
}

/** Whole numbers for `values` that add up to `total`: what rounding leaves goes to those it cut the most from. */
export function wholeParts(total: number, values: number[]): number[] {
  const parts = values.map(Math.floor);
  let rest = total - parts.reduce((sum, value) => sum + value, 0);
  const cut = values.map((value, index) => ({ index, by: value - parts[index]! })).sort((a, b) => b.by - a.by);
  for (const { index } of [...cut, ...cut]) {
    if (rest === 0) break;
    parts[index]! += Math.sign(rest);
    rest -= Math.sign(rest);
  }
  return parts;
}

interface AmountFieldProps {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  onBlur?(): void;
  error?: string | null;
  placeholder?: string;
  /** With a slider under the field: the amounts it stops at, smallest first. */
  stops?: number[];
}

/** CHF to type, and to slide. Hidden amounts cannot be changed blind. */
export function AmountField({ id, label, value, onChange, onBlur, error, placeholder, stops }: AmountFieldProps) {
  const hidden = useAmountsHidden();
  const field = (
    <Field label={label} htmlFor={id} error={error}>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder={hidden ? 'Hidden' : placeholder}
        value={hidden && value ? MASK : value}
        disabled={hidden}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
    </Field>
  );
  if (!stops) return field;
  return (
    <div className="plan-slide">
      {field}
      {hidden || stops.length < 2 ? null : <Slider label={label} stops={stops} value={parseChfValue(value) ?? 0} onChange={(amount) => onChange(amountText(amount))} />}
    </div>
  );
}

/** Each stop is as far from the next one, so small amounts are as easy to hit as large ones. A typed amount stays as it is until the thumb moves. */
function Slider({ label, stops, value, onChange }: { label: string; stops: number[]; value: number; onChange(amount: number): void }) {
  const last = stops.length - 1;
  const at = stops.reduce((best, stop, index) => (Math.abs(stop - value) < Math.abs(stops[best]! - value) ? index : best), 0);
  return (
    <div className="slider">
      <i style={{ width: `${(at / last) * 100}%` }} />
      <input type="range" min={0} max={last} step={1} value={at} aria-label={`Slide: ${label}`} aria-valuetext={`${value} CHF`} onChange={(event) => onChange(stops[Number(event.target.value)]!)} />
    </div>
  );
}

/** 0 up to the last of `parts`, each up to an amount in steps of its own. */
const stopsOf = (...parts: [to: number, step: number][]) =>
  parts.reduce<number[]>((stops, [to, step]) => {
    const from = stops.at(-1)!;
    return [...stops, ...Array.from({ length: Math.round((to - from) / step) }, (_, index) => from + (index + 1) * step)];
  }, [0]);

export const MONTH_STOPS = stopsOf([500, 10], [2000, 50], [5000, 100]);
export const TARGET_STOPS = stopsOf([1000, 50], [5000, 100], [20_000, 500], [100_000, 5000]);

/** Round amounts up to everything there is, which is the last stop to the rappen. */
export function stopsUpTo(all: number): number[] {
  if (all <= 0) return [0];
  const step = [1, 5, 10, 50, 100, 500, 1000].find((size) => all / size <= 100) ?? 5000;
  return [...Array.from({ length: Math.ceil(all / step) }, (_, index) => index * step), all];
}

/** A stored amount for a field; 0 is an empty one. */
export const amountText = (value: number | null | undefined) => (value ? chfValueText(value) : '');
