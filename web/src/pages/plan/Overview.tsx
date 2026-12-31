// The top of the plan: what came in and what was there before, what of it is paid, what is still to come until the next
// salary, and what is left; beside it, smaller, what of that is from this salary alone.
// In whole francs that add up as they stand. A tap on a line shows the bookings behind it, or opens the cost.
import { useState, type ReactNode } from 'react';
import { addDays, type PlanBooking, type PlanComing, type PlanResponse } from '@wealthview/shared';
import { CountingNumber } from '../../components/CountingNumber';
import { formatShortDay, formatValue } from '../../components/format';
import { Sheet } from '../../components/layout/Sheet';
import { ListRow } from '../../components/list/List';
import { useAmountsHidden } from '../../components/privacy';
import { Value } from '../../components/Value';
import { begins, CostSheet } from './Costs';
import { Amount, Chf, longDay, Split, wholeParts, type Show } from './parts';

const COLORS = { paid: 'var(--muted)', toCome: 'var(--series-6)', left: 'var(--positive)' };
const whole = (value: number) => formatValue(value, 'number');

/** "Mon 25 January"; why it is not the usual day is said beside it. */
const weekday = (day: string, length: 'short' | 'long') => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: length, timeZone: 'UTC' });
const ordinal = (day: number) => `${day}${day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'}`;

const dayBefore = (day: string) => addDays(day, -1);

/** On a weekend the salary comes later than the user's day: that day, in words. */
function weekendDay(until: string, payday: number): string | null {
  if (Number(until.slice(8)) === payday) return null;
  const usual = `${until.slice(0, 7)}-${String(payday).padStart(2, '0')}`;
  const name = usual < until && !Number.isNaN(Date.parse(usual)) ? weekday(usual, 'long') : '';
  return name.startsWith('S') ? `the ${ordinal(payday)} is a ${name}` : null;
}

export function Overview({ plan, show, onSettings }: { plan: PlanResponse; show: Show; onSettings(): void }) {
  const hidden = useAmountsHidden();
  const [shown, setShown] = useState<{ title: string; entries: PlanBooking[]; out?: boolean } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const { month, overview, today } = plan;
  const { paid, toCome } = overview;
  const all = Math.round(overview.cameIn.amount + month.before);
  const [cameIn, before] = wholeParts(all, [overview.cameIn.amount, month.before]) as [number, number];
  const sumOf = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const [paidSum, come, left] = wholeParts(all, [sumOf(paid.map((part) => part.amount)), -sumOf(toCome.map((row) => row.amount ?? 0)), month.left]) as [number, number, number];
  const paidParts = wholeParts(paidSum, paid.map((part) => part.amount));
  const comeParts = wholeParts(come, toCome.map((row) => -(row.amount ?? 0)));
  const missing = plan.costs.filter((cost) => cost.amount === null && !begins(cost, today)).map((cost) => cost.name);
  const hasSalary = month.salary.arrived || month.salary.amount > 0;
  const weekend = weekendDay(month.until, plan.settings.payday);
  const big = (label: string, value: number, perDay = false) => (
    <div>
      <span>{label}</span>
      <b className={value < 0 ? 'negative' : undefined}>{hidden ? <span className="num masked">{whole(0)}</span> : <CountingNumber className="num" value={value} text={(item) => whole(perDay ? Math.trunc(item) : Math.round(item))} />}<Chf /></b>
    </div>
  );
  const cost = plan.costs.find((item) => item.id === editing);
  return (
    <section className="hero plan-overview">
      <div className="plan-top">
        <h1 className="visually-hidden">Plan</h1>
        {big('Left a day', month.leftPerDay, true)}
        {big(`Left until ${hasSalary ? 'salary, ' : ''}${weekday(month.until, 'short')} ${longDay(month.until)}`, left)}
        {before === 0 ? null : (
          <div className="plan-only">
            <span>{hasSalary ? 'Only from this salary' : 'Only this month'}</span>
            <b className={left < before ? 'negative' : undefined}>
              <Value value={left - before} format="number" />
              <Chf />
            </b>
            <small>
              <Value value={Math.trunc(month.perDay)} format="number" /> a day
            </small>
          </div>
        )}
        <button type="button" className="quiet" onClick={onSettings}>
          Salary and messages
        </button>
      </div>
      <Split
        parts={[
          { key: 'paid', value: paidSum, color: COLORS.paid },
          { key: 'come', value: come, color: COLORS.toCome },
          { key: 'left', value: left, color: COLORS.left },
        ]}
      />
      <p className="plan-came">
        <button type="button" className="plan-name" onClick={() => setShown({ title: 'Came in', entries: [...overview.cameIn.entries, ...(before === 0 ? [] : [{ entryId: '', day: dayBefore(month.from), name: hasSalary ? 'On your accounts before the salary' : 'On your accounts at the start', amount: month.before }])] })}>
          <span>
            <Value value={cameIn} format="number" />
            <Chf /> came in{hasSalary && !month.salary.arrived ? ', the salary is expected' : ''}
            {before === 0 ? null : (
              <>
                {before > 0 ? ' + ' : ' - '}
                <Value value={Math.abs(before)} format="number" /> from before
              </>
            )}
          </span>
        </button>
        <span>
          {month.daysLeft} {month.daysLeft === 1 ? 'day' : 'days'} to go{weekend ? `, ${weekend}` : ''}
        </span>
      </p>
      <div className="plan-two">
        <Lines title="Paid" total={paidSum} color={COLORS.paid}>
          {paid.map((part, index) => (
            <li key={part.key}>
              <button type="button" className="plan-name" onClick={() => setShown({ title: part.name, entries: part.entries, out: true })}>
                {part.name}
              </button>
              <Value value={paidParts[index]!} format="number" />
            </li>
          ))}
        </Lines>
        <Lines title="Still to come" total={come} color={COLORS.toCome}>
          {toCome.map((row, index) => (
            <li key={`${row.kind} ${row.costId} ${row.day}`}>
              <small>{row.kind === 'daily' ? 'every day' : row.kind === 'goals' ? 'planned' : formatShortDay(row.day)}</small>
              <span>
                <RowName row={row} onOpen={setEditing} />
                {row.kind === 'daily' ? (
                  <small>
                    {' '}
                    <Amount value={month.daily!.perDay} /> a day
                  </small>
                ) : null}
              </span>
              <span className={row.short ? 'negative' : undefined}>{row.amount === null ? <small className="sub-warning">amount missing</small> : <Value value={comeParts[index]!} format="number" />}</span>
            </li>
          ))}
          {toCome.length === 0 ? <li className="muted">Nothing</li> : null}
        </Lines>
      </div>
      {toCome.some((row) => row.short) ? <p className="negative">Red: your accounts would be below zero after it</p> : null}
      {missing.length > 0 ? <p className="sub-warning">Without {missing.join(', ')}: the amount is missing</p> : null}
      {shown ? <Bookings {...shown} onClose={() => setShown(null)} /> : null}
      {cost ? <CostSheet cost={cost} others={plan.costs} today={today} show={show} onClose={() => setEditing(null)} /> : null}
    </section>
  );
}

function Lines({ title, total, color, children }: { title: string; total: number; color: string; children: ReactNode }) {
  return (
    <div>
      <h2>
        <i style={{ background: color }} />
        {title}
        <span>
          <Value value={total} format="number" />
          <Chf />
        </span>
      </h2>
      <ul>{children}</ul>
    </div>
  );
}

/** Its name; a tap opens the cost it is of. */
export function RowName({ row, onOpen }: { row: PlanComing; onOpen(costId: string): void }) {
  return row.costId ? (
    <button type="button" className="plan-name" onClick={() => onOpen(row.costId!)}>
      {row.name}
    </button>
  ) : (
    row.name
  );
}

/** `out`: what was paid; money that came back has a minus. */
function Bookings({ title, entries, out = false, onClose }: { title: string; entries: PlanBooking[]; out?: boolean; onClose(): void }) {
  const newest = [...entries].sort((a, b) => b.day.localeCompare(a.day));
  return (
    <Sheet title={title} onClose={onClose}>
      <ul className="list">
        {newest.map((entry, index) => (
          <li key={`${entry.entryId} ${index}`}>
            <ListRow title={entry.name || title} sub={entry.note ? `${entry.note} · ${formatShortDay(entry.day)}` : formatShortDay(entry.day)} end={<Value value={out ? -entry.amount : entry.amount} format="money" />} />
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
