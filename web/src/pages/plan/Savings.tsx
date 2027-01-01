// The savings account: its balance, and what it is for. Taxes and goals together are exactly the balance.
import { useState } from 'react';
import type { PlanAnswer, PlanGoal, PlanGoalInput, PlanResponse } from '@wealthview/shared';
import { parseChfValue } from '../../components/chfValue';
import { formatLongDay } from '../../components/format';
import { DayField } from '../../components/layout/Calendar';
import { Icon } from '../../components/layout/icons';
import { Section } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, ConfirmDelete, Field } from '../../components/manage/manage';
import { useAmountsHidden } from '../../components/privacy';
import { Value } from '../../components/Value';
import { Amount, AmountField, amountText, Chf, Dotted, MONTH_STOPS, monthText, Split, stopsUpTo, TARGET_STOPS, TAXES_COLOR, useChange, type Show } from './parts';

/** Goals in the order they were made. */
const GOAL_COLORS = ['var(--series-1)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-2)'];

export function Savings({ plan, show }: { plan: PlanResponse; show: Show }) {
  const [open, setOpen] = useState<PlanGoal | 'taxes' | 'new' | null>(null);
  const { savings, today } = plan;
  const { taxes, goals } = savings;
  const colorOf = (index: number) => GOAL_COLORS[index % GOAL_COLORS.length]!;
  if (!savings.account) return <PickAccount plan={plan} show={show} />;
  return (
    <Section title="Savings account" info="Taxes and goals always add up to the account balance. Each goal gets its monthly amount from what comes in, and one goal gets the rest." aside={savings.account.name}>
      <p className="plan-balance">
        <Value value={savings.balance} format="money" />
        <Chf />
      </p>
      <Split parts={[{ key: 'taxes', value: taxes.saved, color: TAXES_COLOR }, ...goals.map((goal, index) => ({ key: goal.id, value: goal.saved, color: colorOf(index) }))]} />
      <ul className="list plan-pots">
        <li>
          <div className="plan-pot">
            <span>
              <b>Taxes</b>
              <small>
                <Amount value={taxes.thisYear} /> set aside this year
              </small>
            </span>
            <button type="button" className="quiet" onClick={() => setOpen('taxes')}>
              + Set aside
            </button>
            <Value value={taxes.saved} format="money" />
          </div>
        </li>
        {goals.map((goal, index) => (
          <li key={goal.id}>
            <button type="button" className="plan-pot" onClick={() => setOpen(goal)}>
              <b>{goal.name}</b>
              <Value value={goal.saved} format="money" />
              <i className="plan-rail">
                {[goal.saved, goal.used].map((value, part) => (value > 0 ? <i key={part} className={part === 1 ? 'used' : undefined} style={{ width: `${Math.min(100, (value / Math.max(goal.target, goal.saved + goal.used)) * 100)}%`, background: colorOf(index) }} /> : null))}
              </i>
              <small>
                <GoalNote goal={goal} today={today} />
              </small>
            </button>
          </li>
        ))}
        {goals.length === 0 ? (
          <li>
            <div className="plan-pot">
              <span>No goal</span>
              <Value value={savings.unassigned} format="money" />
            </div>
          </li>
        ) : null}
      </ul>
      <button type="button" className="quiet plan-new" onClick={() => setOpen('new')}>
        + New goal
      </button>
      {open === 'taxes' ? <TaxesSheet plan={plan} show={show} onClose={() => setOpen(null)} /> : null}
      {open && open !== 'taxes' ? <GoalSheet goal={open === 'new' ? null : (goals.find((goal) => goal.id === open.id) ?? null)} goals={goals} show={show} onClose={() => setOpen(null)} /> : null}
    </Section>
  );
}

function GoalNote({ goal, today }: { goal: PlanGoal; today: string }) {
  const { target, perMonth, saved, used, main, doneIn } = goal;
  const full = doneIn ? `full in ${monthText(doneIn, today)}` : null;
  return (
    <Dotted
      parts={[
        used > 0 ? (
          <>
            <Amount value={saved} /> in it, <Amount value={used} /> used, of <Amount value={target} />
          </>
        ) : (
          <>
            of <Amount value={target} />
          </>
        ),
        saved + used >= target ? (
          'full'
        ) : perMonth > 0 ? (
          <>
            <Amount value={perMonth} /> a month{full && !main ? `, ${full}` : ''}
          </>
        ) : null,
        main ? `gets the rest${full ? `, ${full}` : ''}` : null,
      ]}
    />
  );
}

/** Not known yet which one it is: one tap. */
function PickAccount({ plan, show }: { plan: PlanResponse; show: Show }) {
  const change = useChange(show);
  return (
    <Section title="Savings account">
      <p className="plan-ask">Which account is it?</p>
      <div className="buttons">
        {plan.settings.accounts.map((account) => (
          <button key={account.id} type="button" className="small" disabled={change.busy} onClick={() => void change.send('updatePlanSettings', { body: { savingsAccountId: account.id } })}>
            {account.name}
          </button>
        ))}
      </div>
      <ActionNote action={change} />
    </Section>
  );
}

function TaxesSheet({ plan, show, onClose }: { plan: PlanResponse; show: Show; onClose(): void }) {
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(plan.today);
  const change = useChange(show);
  const value = parseChfValue(amount);
  const year = plan.today.slice(0, 4);
  const entries = plan.savings.taxes.entries.filter((entry) => entry.day.startsWith(year));
  return (
    <Sheet title="Set aside for taxes" onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void change.send('addPlanTaxes', { body: { amount: value!, day } }).then((saved) => saved && onClose());
        }}
      >
        <AmountField id="tax-amount" label="Amount in CHF" value={amount} onChange={setAmount} error={value === undefined ? 'e.g. 250' : null} placeholder="0" stops={MONTH_STOPS} />
        <Field label="Day" htmlFor="tax-day">
          <DayField id="tax-day" label="Day" value={day} min={`${year}-01-01`} max={plan.today} onChange={setDay} />
        </Field>
        <ActionNote action={change} />
        <div className="form-actions">
          <button type="submit" className="primary" disabled={change.busy || !value || !day}>
            Set aside
          </button>
        </div>
      </form>
      {entries.length > 0 ? (
        <div className="sheet-part">
          <h3>This year</h3>
          <ul className="list plan-lines">
            {entries.map((entry) => (
              <li key={entry.id}>
                <span>{formatLongDay(entry.day)}</span>
                <Value value={entry.amount} format="money" />
                <button type="button" className="plan-x" aria-label={`Delete the entry from ${formatLongDay(entry.day)}`} disabled={change.busy} onClick={() => void change.send('deletePlanTaxes', { params: { taxId: entry.id }, body: {} })}>
                  <Icon name="Close" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Sheet>
  );
}

function GoalSheet({ goal, goals, show, onClose }: { goal: PlanGoal | null; goals: PlanGoal[]; show: Show; onClose(): void }) {
  const hidden = useAmountsHidden();
  const first = goals.length === 0;
  const [name, setName] = useState(goal?.name ?? '');
  const [target, setTarget] = useState(amountText(goal?.target));
  const [perMonth, setPerMonth] = useState(amountText(goal?.perMonth));
  // Only what the user types: an answer changed below changes what is in it.
  const [typed, setTyped] = useState<string | null>(null);
  const saved = typed ?? amountText(goal?.saved);
  const [main, setMain] = useState(goal?.main ?? first);
  const [refill, setRefill] = useState(goal?.refill ?? false);
  const change = useChange(show);
  // What the goal has and what the one that gets the rest could give it, but no more than it still needs.
  const there = Math.round(((goal?.saved ?? 0) + Math.max(0, goals.find((item) => item.main && item !== goal)?.saved ?? 0)) * 100) / 100;
  const needed = Math.max(0, (parseChfValue(target) || Infinity) - (goal?.used ?? 0));
  const most = Math.min(there, needed);
  const amounts = { target: parseChfValue(target), perMonth: parseChfValue(perMonth), saved: parseChfValue(saved) };
  const errorOf = (value: number | null | undefined) => (value === undefined ? 'e.g. 1500' : null);
  const done = (stored: boolean) => stored && onClose();
  const save = () => {
    const body: PlanGoalInput = { name: name.trim(), target: amounts.target!, perMonth: amounts.perMonth ?? 0, main, refill, ...(main || saved === amountText(goal?.saved) ? {} : { saved: amounts.saved ?? 0 }) };
    void (goal ? change.send('updatePlanGoal', { params: { goalId: goal.id }, body }) : change.send('addPlanGoal', { body })).then(done);
  };
  return (
    <Sheet title={goal ? goal.name : 'New goal'} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label="Name" htmlFor="goal-name">
          <input id="goal-name" value={name} maxLength={60} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <AmountField id="goal-target" label="Target in CHF" value={target} onChange={setTarget} error={errorOf(amounts.target)} placeholder="0" stops={TARGET_STOPS} />
        <AmountField id="goal-month" label="Per month" value={perMonth} onChange={setPerMonth} error={errorOf(amounts.perMonth)} placeholder="0" stops={MONTH_STOPS} />
        {main ? null : <AmountField id="goal-saved" label="Saved so far" value={saved} onChange={setTyped} error={errorOf(amounts.saved)} placeholder="0" stops={stopsUpTo(most)} />}
        {/* There is always exactly one: another goal takes it over. */}
        {goal?.main || first ? null : (
          <label className="plan-switch">
            Gets the rest
            <input type="checkbox" className="switch" checked={main} onChange={(event) => setMain(event.target.checked)} />
          </label>
        )}
        <label className="plan-switch">
          Refill after use
          <input type="checkbox" className="switch" checked={refill} onChange={(event) => setRefill(event.target.checked)} />
        </label>
        <ActionNote action={change} />
        <div className="form-actions">
          <button type="submit" className="primary" disabled={change.busy || name.trim() === '' || !amounts.target || amounts.perMonth === undefined || amounts.saved === undefined || (hidden && !goal)}>
            {goal ? 'Save' : 'Add'}
          </button>
          {goal && (!goal.main || goals.length === 1) ? (
            <ConfirmDelete label={`Delete ${goal.name}`} button="Delete" busy={change.busy} onDelete={() => void change.send('deletePlanGoal', { params: { goalId: goal.id }, body: {} }).then(done)}>
              Delete {goal.name}?
              {goal.saved > 0 && !goal.main ? ` Its balance moves to ${goals.find((item) => item.main)?.name}.` : ''}
            </ConfirmDelete>
          ) : null}
        </div>
      </form>
      {goal && goal.taken.length > 0 ? <Taken goal={goal} goals={goals} change={change} /> : null}
    </Sheet>
  );
}

/** What was taken out of a goal; each can be said to be for something else after all. */
function Taken({ goal, goals, change }: { goal: PlanGoal; goals: PlanGoal[]; change: ReturnType<typeof useChange> }) {
  const answerOf = (choice: string): PlanAnswer => (choice === 'taxes' ? 'taxes' : choice === 'other' ? { goalId: goal.id, other: true } : { goalId: choice });
  return (
    <div className="sheet-part">
      <h3>Withdrawn</h3>
      <ul className="list plan-lines plan-taken">
        {goal.taken.map((item) => (
          <li key={item.entryId}>
            <span>{formatLongDay(item.day)}</span>
            <Select inline aria-label={`What the withdrawal on ${formatLongDay(item.day)} was for`} value={item.other ? 'other' : goal.id} disabled={change.busy} onChange={(event) => void change.send('planAnswer', { params: { entryId: item.entryId }, body: { to: answerOf(event.target.value) } })}>
              {goals.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              <option value="taxes">Taxes</option>
              <option value="other">Something else</option>
            </Select>
            <Value value={item.amount} format="money" />
          </li>
        ))}
      </ul>
    </div>
  );
}
