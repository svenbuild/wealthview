// Switches of the pages: the range selector (presets with their gain, and a custom from/to range), display mode, privacy
// mode and the log scale of a chart.
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { DISPLAY_MODES, RANGE_KEYS, type AnalyticsBase, type DisplayMode, type PresetRange, type RangeKey } from '@wealthview/shared';
import { setLogScale, useLogScale } from '../charts/scale';
import { formatPercent, toneClass } from '../format';
import { setAmountsHidden, useAmountsHidden } from '../privacy';
import { Info } from '../Info';
import { RangeSheet } from './Calendar';
import { Icon } from './icons';

interface SegmentedProps<T extends string> {
  label: string;
  options: readonly T[];
  value: T;
  onChange(value: T): void;
  /** Button content per option (default: the option itself). */
  labels?: Partial<Record<T, ReactNode>>;
}

export function Segmented<T extends string>({ label, options, value, onChange, labels }: SegmentedProps<T>) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>
          {labels?.[option] ?? option}
        </button>
      ))}
    </div>
  );
}

interface RangeSelectorProps {
  value: RangeKey;
  onChange(range: RangeKey): void;
  /** The answer on screen: the days it shows are where a custom range starts from. */
  data: Pick<AnalyticsBase, 'range' | 'days'> | null;
  /** The change of each preset range (fraction) under its name: every period at a glance. null: not known. */
  changes?: Record<PresetRange, number | null>;
  /** A finger comes down on a range: its numbers can be asked for already. */
  onAim?(range: PresetRange): void;
}

/** "+22%", "+0.4%", "+1.2k%": short enough for a narrow pill. `value` is the change as it reads. */
function shortChange(change: number): { text: string; value: number } {
  const size = Math.abs(change);
  const digits = size < 0.0995 ? 1 : 0;
  const value = Number(change.toFixed(digits + 2));
  const text = size >= 10 ? `${(change / 10).toFixed(size >= 100 ? 0 : 1)}k%` : formatPercent(value, digits);
  return { text: value > 0 ? `+${text}` : text, value };
}

/** 1W ... All, each with its change, plus a calendar for picked days (written to the URL as range=custom&from=&to=). */
export function RangeSelector({ value, onChange, data, changes, onAim }: RangeSelectorProps) {
  const [params, setParams] = useSearchParams();
  const box = useRef<HTMLDivElement>(null);
  // The calendar shows while the user picks days; it closes on Apply (focus goes back to the Custom pill).
  const [editing, setEditing] = useState(false);
  const apply = (from: string, to: string) => {
    setParams(
      (current) => {
        current.set('range', 'custom');
        current.set('from', from);
        current.set('to', to);
        return current;
      },
      { replace: true },
    );
    setEditing(false);
  };

  const pick = (option: RangeKey) => {
    setEditing(option === 'custom');
    if (option !== 'custom') onChange(option);
  };

  const picked = editing ? 'custom' : value;
  return (
    <div className="range" ref={box}>
      <div className={changes ? 'range-pills with-changes' : 'range-pills'} role="group" aria-label="Range" style={{ '--at': RANGE_KEYS.indexOf(picked) } as CSSProperties}>
        {RANGE_KEYS.map((option) => {
          const known = option === 'custom' ? null : (changes?.[option] ?? null);
          const change = known === null ? null : shortChange(known);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={option === picked}
              aria-label={option === 'custom' ? 'Custom' : undefined}
              onPointerDown={option === 'custom' || option === value ? undefined : () => onAim?.(option)}
              onClick={() => pick(option)}
            >
              {option === 'custom' ? <Icon name="Calendar" size={18} /> : <b>{option === 'ALL' ? 'All' : option}</b>}
              {change === null ? null : ' '}
              {change === null ? null : <small className={toneClass(change.value)}>{change.text}</small>}
            </button>
          );
        })}
      </div>
      {editing && data ? (
        <RangeSheet
          // Picked days as the address has them: the answer on screen can still be the one before.
          from={(value === 'custom' && params.get('from')) || data.range.from}
          to={(value === 'custom' && params.get('to')) || data.range.to}
          min={data.days.first}
          max={data.days.last}
          onApply={apply}
          onClose={() => setEditing(false)}
          returnFocus={() => box.current?.querySelector<HTMLElement>('.range-pills button:last-of-type') ?? null}
        />
      ) : null}
    </div>
  );
}

interface CurrencyToggleProps {
  value: DisplayMode;
  onChange(mode: DisplayMode): void;
  /** Explain the mixed mode in a line below (the settings page says it in its own row). */
  note?: boolean;
}

const MODE_LABELS: Partial<Record<DisplayMode, ReactNode>> = { MIXED: 'Mixed' };

/** What the mixed mode shows, in one line. */
export const MIXED_NOTE = 'Mixed: prices in USD, your money in CHF';

/** The display mode: CHF, USD or Mixed. */
export function CurrencyToggle({ value, onChange, note = true }: CurrencyToggleProps) {
  return (
    <div className="currency-setting">
      <div className="currency-toggle">
        <span>
          Currency
          {note ? <Info>{MIXED_NOTE}</Info> : null}
        </span>
        <Segmented label="Currency" options={DISPLAY_MODES} value={value} onChange={onChange} labels={MODE_LABELS} />
      </div>
    </div>
  );
}

/** The eye at the top of every page on phones: hides and shows every amount. */
export function PrivacyButton() {
  const hidden = useAmountsHidden();
  return (
    <button type="button" className="top-button" aria-pressed={hidden} aria-label="Hide amounts" title={hidden ? 'Show amounts' : 'Hide amounts'} onClick={() => setAmountsHidden(!hidden)}>
      <Icon name={hidden ? 'EyeOff' : 'Eye'} size={20} />
    </button>
  );
}

/** The same switch in the sidebar. */
export function PrivacyToggle() {
  const hidden = useAmountsHidden();
  return (
    <label className="privacy-toggle">
      <Icon name={hidden ? 'EyeOff' : 'Eye'} size={20} />
      <span>Hide amounts</span>
      <input type="checkbox" className="switch" checked={hidden} onChange={(event) => setAmountsHidden(event.target.checked)} />
    </label>
  );
}

/** Logarithmic value axis on or off, for every chart that offers it (charts/scale.ts). */
export function ScaleToggle() {
  const log = useLogScale();
  return (
    <button type="button" className="chart-tool" aria-pressed={log} title="Logarithmic scale" onClick={() => setLogScale(!log)}>
      Log
    </button>
  );
}
