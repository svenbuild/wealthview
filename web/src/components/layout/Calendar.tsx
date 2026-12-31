// The calendar of the app: one month at a time, with the year and the month to pick directly. It picks one day, or a
// range: the first tap is one end, the second the other, whichever comes first. Days outside of `min` and `max` cannot be
// picked. Arrow keys move by day and week, Page Up and Page Down by month.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { addDays } from '@wealthview/shared';
import { formatLongDay } from '../format';
import { Icon } from './icons';
import { Select } from './Select';
import { Sheet } from './Sheet';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
/** Day of the week, Monday first. */
const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
const lastOf = (month: string) => addDays(`${addDays(`${month}-28`, 5).slice(0, 7)}-01`, -1);
const monthBefore = (month: string) => addDays(`${month}-01`, -1).slice(0, 7);
const monthAfter = (month: string) => addDays(`${month}-28`, 5).slice(0, 7);
const clamp = (day: string, min: string, max: string) => (day < min ? min : day > max ? max : day);

/** "31.12.2026", "31/12/26", "31122026" (a keypad without dots), "31 12" with the year of `near`, or "2026-12-31"; null: no day. */
export function readDay(text: string, near: string): string | null {
  const iso = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(text);
  const own = /^\s*(\d{1,2})[./\s-]+(\d{1,2})(?:[./\s-]+(\d{4}|\d{2}))?[.\s]*$/.exec(text) ?? /^\s*(\d{2})(\d{2})(\d{4}|\d{2})\s*$/.exec(text);
  const [year, month, day] = iso ? [iso[1]!, iso[2]!, iso[3]!] : own ? [own[3] ? own[3].padStart(4, '20') : near.slice(0, 4), own[2]!, own[1]!] : ['', '', ''];
  const result = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const time = Date.parse(`${result}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === result ? result : null;
}
const writeDay = (day: string) => (day ? day.split('-').reverse().join('.') : '');

interface CalendarProps {
  from: string;
  to: string;
  min: string;
  max: string;
  onPick(day: string): void;
}

/** Where nothing says when the data starts: the first day the server takes a manual entry of. */
export const FIRST_DAY = '2009-01-01';

export function Calendar({ from, to, min, max, onPick }: CalendarProps) {
  const [focused, setFocused] = useState(() => clamp(to || max, min, max));
  const [month, setMonth] = useState(focused.slice(0, 7));
  // The fields above it can name another day: its month shows.
  const [shown, setShown] = useState(`${from}/${to}`);
  if (shown !== `${from}/${to}`) {
    const day = to !== shown.split('/')[1] ? to : from;
    setShown(`${from}/${to}`);
    if (day) {
      setMonth(day.slice(0, 7));
      setFocused(day);
    }
  }
  const grid = useRef<HTMLDivElement>(null);
  const byKeys = useRef(false);
  useEffect(() => {
    if (byKeys.current) grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    byKeys.current = false;
  }, [focused]);
  const show = (next: string) => {
    const kept = clamp(next, min.slice(0, 7), max.slice(0, 7));
    setMonth(kept);
    setFocused(clamp(`${kept}-01`, min, max));
  };
  const onKey = (event: KeyboardEvent) => {
    /** The 31st in a shorter month is its last day. */
    const sameDay = (next: string) => clamp(`${next}-${focused.slice(8)}`, '', lastOf(next));
    const steps: Record<string, () => string> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      Home: () => addDays(focused, -weekday(focused)),
      End: () => addDays(focused, 6 - weekday(focused)),
      PageUp: () => sameDay(monthBefore(month)),
      PageDown: () => sameDay(monthAfter(month)),
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const next = clamp(step(), min, max);
    byKeys.current = true;
    setFocused(next);
    setMonth(next.slice(0, 7));
  };
  const first = `${month}-01`;
  const days = Array.from({ length: Number(lastOf(month).slice(8)) }, (_, index) => addDays(first, index));
  const [year, number] = month.split('-') as [string, string];
  const years = Array.from({ length: Number(max.slice(0, 4)) - Number(min.slice(0, 4)) + 1 }, (_, index) => String(Number(max.slice(0, 4)) - index));
  return (
    <div className="calendar">
      <div className="calendar-head">
        <button type="button" className="round-button" aria-label="Month before" disabled={month <= min.slice(0, 7)} onClick={() => show(monthBefore(month))}>
          <Icon name="Back" size={16} />
        </button>
        <Select inline aria-label="Month" value={number} onChange={(event) => show(`${year}-${event.target.value}`)}>
          {MONTHS.map((name, index) => {
            const value = String(index + 1).padStart(2, '0');
            return (
              <option key={name} value={value} disabled={`${year}-${value}` < min.slice(0, 7) || `${year}-${value}` > max.slice(0, 7)}>
                {name}
              </option>
            );
          })}
        </Select>
        <Select inline aria-label="Year" value={year} onChange={(event) => show(`${event.target.value}-${number}`)}>
          {years.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </Select>
        <button type="button" className="round-button" aria-label="Month after" disabled={month >= max.slice(0, 7)} onClick={() => show(monthAfter(month))}>
          <Icon name="Chevron" size={16} />
        </button>
      </div>
      <div className="calendar-days" role="group" aria-label={`${MONTHS[Number(number) - 1]} ${year}`} ref={grid} onKeyDown={onKey}>
        {WEEKDAYS.map((name) => (
          <span key={name} className="calendar-weekday" aria-hidden="true">
            {name}
          </span>
        ))}
        {days.map((day, index) => {
          const end = day === from || day === to;
          const inside = from !== '' && to !== '' && day >= from && day <= to;
          return (
            <button
              key={day}
              type="button"
              style={index === 0 ? { gridColumnStart: weekday(day) + 1 } : undefined}
              className={['calendar-day', inside && 'inside', end && 'end', day === from && 'first', day === (to || from) && 'last'].filter(Boolean).join(' ')}
              aria-label={formatLongDay(day)}
              aria-pressed={end || inside}
              disabled={day < min || day > max}
              tabIndex={day === focused ? 0 : -1}
              onClick={() => {
                setFocused(day);
                onPick(day);
              }}
            >
              {index + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface DayInputProps {
  id: string;
  value: string;
  min: string;
  max: string;
  /** Empty when the field is cleared, or holds no day that can be picked. */
  onChange(day: string): void;
  /** A day outside of `min` and `max` becomes the nearest one inside, instead of being refused. */
  nearest?: boolean;
  /** The next tap in the calendar goes here. */
  active?: boolean;
  onFocus?(): void;
}

/** A day to type, in the way it is written here (31.12.2026). What is no day stays in the field, marked as wrong. */
function DayInput({ id, value, min, max, onChange, nearest, active, onFocus }: DayInputProps) {
  const [text, setText] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  // Picked in the calendar meanwhile: what was typed is over.
  const [last, setLast] = useState(value);
  if (last !== value) {
    setLast(value);
    if (value !== '') {
      setText(null);
      setInvalid(false);
    }
  }
  const done = () => {
    if (text === null) return;
    const read = text.trim() === '' ? '' : readDay(text, value || max);
    const day = read && nearest ? clamp(read, min, max) : read;
    const wrong = day === null || (day !== '' && (day < min || day > max));
    if (!wrong) setText(null);
    setInvalid(wrong);
    if (wrong || day !== value) onChange(wrong ? '' : day);
  };
  return (
    <input
      id={id}
      className={active ? 'day-input active' : 'day-input'}
      inputMode="numeric"
      autoComplete="off"
      placeholder="dd.mm.yyyy"
      value={text ?? writeDay(value)}
      aria-invalid={invalid || undefined}
      onChange={(event) => setText(event.target.value)}
      onFocus={onFocus}
      onBlur={done}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || text === null) return;
        event.preventDefault();
        done();
      }}
    />
  );
}

/** A single day in a form: typed, or picked in the calendar behind the button. */
export function DayField(props: Omit<DayInputProps, 'active' | 'onFocus'> & { label: string }) {
  const { label, ...field } = props;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open || !pop.current) return;
    // Under the field, to the side with room.
    pop.current.classList.toggle('from-right', pop.current.getBoundingClientRect().right > document.documentElement.clientWidth);
    pop.current.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
    pop.current.scrollIntoView?.({ block: 'nearest' });
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <span className="day-field" ref={box}>
      <DayInput {...field} />
      <button type="button" ref={button} className="day-open" aria-label={`Pick ${label}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="Calendar" size={18} />
      </button>
      {open ? (
        // Part of the form and no sheet of its own: Escape and a pull downwards would close the form with it.
        <div
          className="day-pop"
          role="dialog"
          aria-label={label}
          ref={pop}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            close();
          }}
        >
          <Calendar
            from={field.value}
            to={field.value}
            min={field.min}
            max={field.max}
            onPick={(day) => {
              field.onChange(day);
              close();
            }}
          />
        </div>
      ) : null}
    </span>
  );
}

interface RangeSheetProps {
  /** The days on screen now. */
  from: string;
  to: string;
  min: string;
  max: string;
  onApply(from: string, to: string): void;
  onClose(): void;
  returnFocus(): HTMLElement | null;
}

/** Two days, picked in the open calendar or typed; whole years and the last month with one tap. */
export function RangeSheet({ from: shownFrom, to: shownTo, min, max, onApply, onClose, returnFocus }: RangeSheetProps) {
  // Days picked in another view can lie outside of what this one has.
  const [from, setFrom] = useState(() => clamp(shownFrom, min, max));
  const [to, setTo] = useState(() => clamp(shownTo, min, max));
  const id = useId();
  /** One end is still open: after the first tap, or when a typed day lies beyond the other one. */
  const open = from === '' || to === '';
  const set = (start: string, end: string) => {
    setFrom(start);
    setTo(end);
  };
  /** The field touched last: the next tap in the calendar is for it, and the other end stays. */
  const [aim, setAim] = useState<'from' | 'to' | null>(null);
  const setStart = (day: string) => set(day, day > to ? '' : to);
  const setEnd = (day: string) => set(day !== '' && day < from ? '' : from, day);
  const pick = (day: string) => {
    const other = from || to;
    setAim(null);
    if (aim && !open) (aim === 'from' ? setStart : setEnd)(day);
    else if (!open || other === '') set(day, '');
    else set(day < other ? day : other, day < other ? other : day);
  };
  const quick = (start: string, end: string) => set(clamp(start, min, max), clamp(end, min, max));
  const month = monthBefore(max.slice(0, 7));
  const years = Array.from({ length: Number(max.slice(0, 4)) - Number(min.slice(0, 4)) + 1 }, (_, index) => String(Number(max.slice(0, 4)) - index));
  const isQuick = (start: string, end: string) => from === clamp(start, min, max) && to === clamp(end, min, max);
  const chip = (label: string, start: string, end: string) => (
    <button key={label} type="button" aria-pressed={isQuick(start, end)} onClick={() => quick(start, end)}>
      {label}
    </button>
  );
  return (
    <Sheet
      title="Custom range"
      variant="dialog"
      className="calendar-sheet"
      onClose={onClose}
      returnFocus={returnFocus}
      actions={
        <>
          <button type="button" className="primary" disabled={open} onClick={() => onApply(from, to)}>
            {!open ? 'Apply' : from === '' ? 'Pick the first day' : 'Pick the last day'}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      <div className="range-fields">
        <div className="field">
          <label htmlFor={`${id}-from`}>From</label>
          <DayInput id={`${id}-from`} value={from} min={min} max={max} active={from === '' || aim === 'from'} nearest onFocus={() => setAim('from')} onChange={setStart} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-to`}>To</label>
          <DayInput id={`${id}-to`} value={to} min={min} max={max} active={to === '' || aim === 'to'} nearest onFocus={() => setAim('to')} onChange={setEnd} />
        </div>
      </div>
      <div className="calendar-quick" role="group" aria-label="Quick ranges">
        {month >= min.slice(0, 7) ? chip('Last month', `${month}-01`, lastOf(month)) : null}
        {years.map((year) => chip(year, `${year}-01-01`, `${year}-12-31`))}
      </div>
      <Calendar from={from} to={to} min={min} max={max} onPick={pick} />
    </Sheet>
  );
}
