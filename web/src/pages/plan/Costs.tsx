// Fixed costs: what the bookings suggest, the confirmed ones, and all subscriptions in one row that opens in place.
import { Link } from 'react-router';
import { useState, type ReactNode } from 'react';
import { addDays, type PlanCost, type PlanCostInput, type PlanCostState, type PlanEvery, type PlanResponse, type PlanSuggestion } from '@wealthview/shared';
import { parseChfValue } from '../../components/chfValue';
import { DayField } from '../../components/layout/Calendar';
import { Icon } from '../../components/layout/icons';
import { Section } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { Sheet } from '../../components/layout/Sheet';
import { Segmented } from '../../components/layout/Toggles';
import { ListRow } from '../../components/list/List';
import { ActionNote, ConfirmDelete, Field } from '../../components/manage/manage';
import { useAmountsHidden } from '../../components/privacy';
import { Value } from '../../components/Value';
import { Amount, AmountField, amountText, Chf, dayText, Dotted, monthText, useChange, type Show } from './parts';

const inputOf = ({ party, kind, name, amount, every, next }: PlanSuggestion): PlanCostInput => ({ party, kind, name, amount, every, next });

const EVERY_WORDS: Record<PlanEvery, string> = { month: 'a month', halfyear: 'every 6 months', year: 'a year' };
const PER_YEAR: Record<PlanEvery, number> = { month: 12, halfyear: 2, year: 1 };
const sum = (costs: PlanCost[], times: (cost: PlanCost) => number = () => 1) => costs.reduce((total, cost) => total + (cost.amount ?? 0) * times(cost), 0);

/** How to take back a tap on "Cancelled". */
interface Undo {
  name: string;
  run(send: ReturnType<typeof useChange>['send']): Promise<boolean>;
}

/** Everything the user entered: what is charged every month, the subscriptions, the rest, and what begins later. What is cancelled is nowhere. */
export function Costs({ plan, show }: { plan: PlanResponse; show: Show }) {
  const [editing, setEditing] = useState<PlanCost | 'new' | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const undoing = useChange(show);
  const { suggestions, today, costs } = plan;
  const later = costs.filter((cost) => begins(cost, today));
  const monthly = costs.filter((cost) => cost.every === 'month' && !later.includes(cost));
  const seldom = costs.filter((cost) => cost.every !== 'month' && !later.includes(cost));
  const fixed = monthly.filter((cost) => cost.kind === 'fixed');
  const subscriptions = monthly.filter((cost) => cost.kind === 'subscription');
  const isRunning = (cost: PlanCost) => cost.next !== null;
  const dearer = subscriptions.filter((cost) => cost.before !== null).length;
  const row = (cost: PlanCost) => (
    <li key={cost.id}>
      <ListRow
        title={cost.name}
        sub={<CostNote cost={cost} today={today} />}
        end={cost.amount === null ? <span className="sub-warning">no amount yet</span> : <Value value={cost.amount} format="money" />}
        endSub={cost.amount === null ? undefined : cost.every !== 'month' ? EVERY_WORDS[cost.every] : cost.kind === 'subscription' ? <PerYear value={cost.amount * 12} /> : undefined}
        onClick={() => setEditing(cost)}
      />
    </li>
  );
  const names = (list: PlanCost[]) => list.map((cost) => cost.name).join(', ');
  const total = sum(monthly.filter(isRunning));
  return (
    <Section
      title="Fixed costs"
      info="Recurring charges. Anything that isn't monthly counts in the month it is due. Tap one to edit or delete it."
      aside={
        <button type="button" className="quiet" onClick={() => setEditing('new')}>
          + Add
        </button>
      }
    >
      {monthly.length > 0 ? (
        <p className="plan-total">
          <Value value={total} format="money" />
          <Chf /> <small>a month</small>
        </p>
      ) : null}
      {plan.again.map((item) => (
        <p key={item.id} className="sub-warning">
          {item.name} was charged again on {dayText(item.day, today)}even though it's canceled: <Value value={item.amount} format="money" />
        </p>
      ))}
      {undo ? (
        <p role="status">
          {undo.name} is canceled.{' '}
          <button type="button" className="small" disabled={undoing.busy} onClick={() => void undo.run(undoing.send).then((done) => done && setUndo(null))}>
            Undo
          </button>
        </p>
      ) : null}
      <ActionNote action={undoing} />
      {suggestions.length > 0 ? <Suggestions suggestions={suggestions} today={today} show={show} onCancelled={setUndo} /> : null}
      {costs.length > 0 ? (
        <ul className="list">
          {fixed.map(row)}
          <Fold
            title="Subscriptions"
            sub={
              <>
                {dearer > 0 ? <span className="sub-warning">{dearer} more expensive · </span> : null}
                {names(subscriptions)}
              </>
            }
            end={<Value value={sum(subscriptions.filter(isRunning))} format="money" />}
            endSub={<PerYear value={sum(subscriptions.filter(isRunning)) * 12} />}
          >
            {subscriptions.map(row)}
          </Fold>
          <Fold title="Not every month" sub={names(seldom)} end={<Value value={sum(seldom, (cost) => PER_YEAR[cost.every])} format="money" />} endSub="a year">
            {seldom.map(row)}
          </Fold>
          {later.map((cost) => (
            <li key={cost.id}>
              <ListRow title={cost.name} sub={`from ${monthText(cost.from!, today)}`} end={cost.amount === null ? undefined : <Value value={cost.amount} format="money" />} onClick={() => setEditing(cost)} />
            </li>
          ))}
        </ul>
      ) : suggestions.length === 0 ? (
        <p className="empty">None yet</p>
      ) : null}
      {editing ? <CostSheet cost={editing === 'new' ? null : editing} others={costs} today={today} show={show} onCancelled={setUndo} onClose={() => setEditing(null)} /> : null}
    </Section>
  );
}

/** Several as one row that opens in place; nothing without any. */
function Fold({ title, sub, end, endSub, children }: { title: string; sub: ReactNode; end?: ReactNode; endSub?: ReactNode; children: ReactNode[] }) {
  const [open, setOpen] = useState(false);
  if (children.length === 0) return null;
  return (
    <li>
      <ListRow
        className="plan-fold"
        title={
          <>
            {title} <Icon name="Chevron" size={14} />
          </>
        }
        sub={sub}
        end={end ?? children.length}
        endSub={endSub}
        expanded={open}
        onClick={() => setOpen(!open)}
      />
      {open ? <ul className="list plan-inner">{children}</ul> : null}
    </li>
  );
}

/** Its first month is still to come. */
export const begins = (cost: PlanCost, today: string) => cost.from !== null && cost.from > today.slice(0, 7);

function PerYear({ value }: { value: number }) {
  return (
    <>
      <Amount value={value} /> a year
    </>
  );
}

function CostNote({ cost, today }: { cost: PlanCost; today: string }) {
  return (
    <Dotted
      parts={[
        !cost.next ? 'ended' : begins(cost, today) ? `starts ${dayText(cost.next, today)}` : cost.paid && cost.every === 'month' ? 'paid' : dayText(cost.next, today),
        cost.next && cost.until ? `last in ${monthText(cost.until, today)}` : null,
        cost.before === null ? null : (
          <span className="sub-warning">
            went up, was <Amount value={cost.before} />
          </span>
        ),
      ]}
    />
  );
}

const NOTES = { new: 'new, is this a fixed cost?', unsure: 'not sure' };

/** Found in the bookings: the sure ones are taken with one tap, the others one by one. */
function Suggestions({ suggestions, today, show, onCancelled }: { suggestions: PlanSuggestion[]; today: string; show: Show; onCancelled(undo: Undo): void }) {
  const change = useChange(show);
  const add = (items: PlanSuggestion[], state: PlanCostState = 'on') => void change.send('addPlanCosts', { body: { costs: items.map((item) => ({ ...inputOf(item), state })) } });
  const cancel = async (item: PlanSuggestion) => {
    let added = '';
    const done = await change.send('addPlanCosts', { body: { costs: [{ ...inputOf(item), state: 'cancelled' }] } }, (answer) => (added = answer.added[0] ?? ''));
    if (done && added) onCancelled({ name: item.name, run: (send) => send('deletePlanCost', { params: { costId: added }, body: {} }) });
  };
  const sure = suggestions.filter((item) => item.note === null);
  return (
    <div className="plan-found">
      <div className="plan-found-head">
        <span>
          <b>Found in your transactions</b> <small>not included yet</small>
        </span>
        {sure.length > 0 ? (
          <button type="button" className="primary small" disabled={change.busy} onClick={() => add(sure)}>
            {sure.length === suggestions.length ? 'Add all' : 'Add the certain ones'}
          </button>
        ) : null}
      </div>
      <ul>
        {suggestions.map((item) => (
          <li key={item.id}>
            <span>
              {item.name}
              <small>
                {dayText(item.next, today)}
                {item.note ? ` · ${NOTES[item.note]}` : ''}
                {' · '}
                <button type="button" className="quiet" aria-label={`Canceled: ${item.name}`} disabled={change.busy} onClick={() => void cancel(item)}>
                  Canceled?
                </button>
              </small>
            </span>
            <span className="num">
              <Value value={item.amount} format="money" />
              <small>{EVERY_WORDS[item.every]}</small>
            </span>
            {item.note ? (
              <button type="button" className="quiet" aria-label={`Add ${item.name}`} disabled={change.busy} onClick={() => add([item])}>
                Add
              </button>
            ) : null}
            <button type="button" className="plan-x" aria-label={`Not a fixed cost: ${item.name}`} title="Not a fixed cost" disabled={change.busy} onClick={() => add([item], 'off')}>
              <Icon name="Close" size={16} />
            </button>
          </li>
        ))}
      </ul>
      <ActionNote action={change} />
    </div>
  );
}

const KINDS = ['fixed', 'subscription'] as const;
const EVERY = ['month', 'halfyear', 'year'] as const;
/** Months to pick the last one from. */
const MONTHS_AHEAD = 72;

function monthsFrom(today: string, picked: string): string[] {
  const [year, month] = today.split('-').map(Number) as [number, number];
  const months = Array.from({ length: MONTHS_AHEAD }, (_, index) => new Date(Date.UTC(year, month - 1 + index, 1)).toISOString().slice(0, 7));
  return picked && !months.includes(picked) ? [picked, ...months].sort() : months;
}

const HEALTH_INSURANCE = /krankenkasse|krankenversicherung|health insurance/i;
/** The year of the amount shown, else of the next charge: the bill of a year comes in the autumn before it. */
const billYear = ({ asked, next }: PlanCost, today: string) => asked?.year ?? Number((next ?? today).slice(0, 4));

interface CostSheetProps {
  cost: PlanCost | null;
  others: PlanCost[];
  today: string;
  show: Show;
  onCancelled?(undo: Undo): void;
  onClose(): void;
}

export function CostSheet({ cost, others, today, show, onCancelled, onClose }: CostSheetProps) {
  const hidden = useAmountsHidden();
  const [kind, setKind] = useState(cost?.kind === 'subscription' ? 'subscription' : 'fixed');
  const [name, setName] = useState(cost?.name ?? '');
  const [amount, setAmount] = useState(amountText((cost?.asked ? cost.asked.amount : cost?.amount) ?? undefined));
  const [newEveryYear, setNewEveryYear] = useState(Boolean(cost?.asked));
  const [every, setEvery] = useState<PlanEvery>(cost?.every ?? 'month');
  const [next, setNext] = useState(cost?.next ?? '');
  const [until, setUntil] = useState(cost?.until ?? '');
  const change = useChange(show);
  const value = parseChfValue(amount);
  const done = (saved: boolean) => saved && onClose();
  /** One like it is there already: the user may have overlooked it. */
  const twin = cost ? undefined : others.find((item) => value && item.amount !== null && Math.abs(item.amount - value) <= value * 0.02 && item.next !== null && next !== '' && Math.abs(Number(item.next.slice(8)) - Number(next.slice(8))) <= 5);
  const bodyOf = (state: PlanCostState): PlanCostInput => {
    // A monthly one whose first day is more than a month away has not begun.
    const later = every === 'month' && next > addDays(today, 31) ? next.slice(0, 7) : null;
    return { kind: kind as PlanCostInput['kind'], name: name.trim(), amount: value ?? null, every, newEveryYear, next, until: until || null, from: later ?? (next === cost?.next ? cost.from : null), state };
  };
  const save = () => {
    const body = bodyOf('on');
    void (cost ? change.send('updatePlanCost', { params: { costId: cost.id }, body }) : change.send('addPlanCosts', { body: { costs: [body] } })).then(done);
  };
  const cancel = () => {
    const params = { costId: cost!.id };
    const before = bodyOf('on');
    void change.send('updatePlanCost', { params, body: { ...before, state: 'cancelled' } }).then((saved) => {
      if (saved) onCancelled?.({ name: cost!.name, run: (send) => send('updatePlanCost', { params, body: before }) });
      done(saved);
    });
  };
  return (
    <Sheet title={cost ? cost.name : 'New fixed cost'} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Segmented label="Kind" options={KINDS} value={kind as (typeof KINDS)[number]} onChange={setKind} labels={{ fixed: 'Fixed cost', subscription: 'Subscription' }} />
        <Field label="Name" htmlFor="cost-name">
          <input id="cost-name" value={name} maxLength={60} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <AmountField id="cost-amount" label={newEveryYear && cost?.asked ? `Amount in ${cost.asked.year}, CHF` : 'Amount in CHF'} value={amount} onChange={setAmount} error={value === undefined ? 'e.g. 12.50, or leave empty if you don\'t know yet' : null} />
        <label className="plan-switch">
          Amount changes every year
          <input type="checkbox" className="switch" checked={newEveryYear} onChange={(event) => setNewEveryYear(event.target.checked)} />
        </label>
        <Field label="Every">
          <Segmented<PlanEvery> label="Every" options={EVERY} value={every} onChange={setEvery} labels={{ month: 'Month', halfyear: '6 months', year: 'Year' }} />
        </Field>
        <div className="plan-pair">
          <Field label="Next charge" htmlFor="cost-next">
            <DayField id="cost-next" label="Next charge" value={next} min={today} max={addDays(today, 730)} onChange={setNext} />
          </Field>
          <Field label="Last month" htmlFor="cost-until">
            <Select id="cost-until" value={until} onChange={(event) => setUntil(event.target.value)}>
              <option value="">No end</option>
              {monthsFrom(today, until).map((month) => (
                <option key={month} value={month}>
                  {monthText(month, today)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {twin ? (
          <p className="sub-warning" role="status">
            Already added: {twin.name}, <Amount value={twin.amount!} /> on {dayText(twin.next!, today)}
          </p>
        ) : null}
        {cost && HEALTH_INSURANCE.test(cost.name) ? (
          <p className="sub">
            <Link to={`/tax?year=${billYear(cost, today)}`}>Upload the bill for {billYear(cost, today)}</Link>to keep it with your tax documents.
          </p>
        ) : null}
        <ActionNote action={change} />
        <div className="form-actions">
          <button type="submit" className="primary" disabled={change.busy || value === undefined || value === 0 || !next || name.trim() === '' || (hidden && !cost)}>
            {cost ? 'Save' : 'Add'}
          </button>
          {cost ? (
            <button type="button" className="quiet" disabled={change.busy || !next} title="You'll be notified if it is charged again" onClick={cancel}>
              Cancelled
            </button>
          ) : null}
          {cost ? (
            <ConfirmDelete label={`Delete ${cost.name}`} button="Delete" busy={change.busy} onDelete={() => void change.send('deletePlanCost', { params: { costId: cost.id }, body: {} }).then(done)}>
              Delete {cost.name}?
            </ConfirmDelete>
          ) : null}
        </div>
      </form>
    </Sheet>
  );
}
