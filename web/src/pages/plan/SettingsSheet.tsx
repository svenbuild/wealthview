// The salary, the savings account and the phone's messages. Everything is saved as soon as it is changed.
import { useState } from 'react';
import { PLAN_MESSAGE_KINDS, type PlanMessageKind, type PlanResponse, type PlanSettingsInput } from '@wealthview/shared';
import { parseChfValue } from '../../components/chfValue';
import { MONTH_NAMES } from '../../components/format';
import { Info } from '../../components/Info';
import { Select } from '../../components/layout/Select';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, Field } from '../../components/manage/manage';
import { AmountField, amountText, useChange, type Show } from './parts';

const MESSAGES: Record<PlanMessageKind, string> = {
  salary: 'Salary received',
  report: 'Monthly report',
  taken: 'Withdrawal from savings',
  came: 'Large deposit received',
  tight: 'Salary account running low',
  over: 'Spent more than available',
  subscription: 'New or more expensive subscription',
  goal: 'Goal reached',
  bank: 'Bank access expiring',
  shop: 'New shop to sort',
};

interface SettingsSheetProps {
  plan: PlanResponse;
  show: Show;
  /** Android has not allowed messages yet. */
  allow: (() => void) | null;
  onClose(): void;
}

export function SettingsSheet({ plan, show, allow, onClose }: SettingsSheetProps) {
  const { settings } = plan;
  const [salary, setSalary] = useState(amountText(settings.salary));
  const [extra, setExtra] = useState(amountText(settings.thirteenth?.amount));
  const [month, setMonth] = useState(settings.thirteenth?.month ?? 12);
  // Shown at once: the answer comes a moment later.
  const [messages, setMessages] = useState(settings.messages);
  const [hideAmounts, setHideAmounts] = useState(settings.hideAmounts);
  const change = useChange(show);
  const save = (body: PlanSettingsInput) => void change.send('updatePlanSettings', { body });
  const salaryValue = parseChfValue(salary);
  const extraValue = parseChfValue(extra);
  const saveSalary = () => {
    if (salaryValue !== undefined && (salaryValue || null) !== settings.salary) save({ salary: salaryValue || null });
  };
  const saveExtra = (inMonth: number) => {
    if (extraValue === undefined || ((extraValue || null) === (settings.thirteenth?.amount ?? null) && inMonth === (settings.thirteenth?.month ?? inMonth))) return;
    save({ thirteenth: extraValue ? { amount: extraValue, month: inMonth } : null });
  };
  const close = () => {
    // A field saves when it is left, also when the sheet is dragged away from under it.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onClose();
  };
  return (
    <Sheet title="Salary and notifications" onClose={close}>
      <div className="form">
        <div className="plan-pair">
          <AmountField id="plan-salary" label="Net salary in CHF" value={salary} onChange={setSalary} onBlur={saveSalary} error={salaryValue === undefined ? 'e.g. 5000' : null} placeholder="Last one" />
          <Field label="Paid on the" htmlFor="plan-payday">
            <Select id="plan-payday" value={settings.payday} onChange={(event) => save({ payday: Number(event.target.value) })}>
              {Array.from({ length: 31 }, (_, index) => (
                <option key={index} value={index + 1}>
                  {index + 1}.
                </option>
              ))}
            </Select>
          </Field>
          <AmountField id="plan-extra" label="13th salary" value={extra} onChange={setExtra} onBlur={() => saveExtra(month)} error={extraValue === undefined ? 'e.g. 5000' : null} placeholder="None" />
          <Field label="Paid in" htmlFor="plan-extra-month">
            <Select
              id="plan-extra-month"
              value={month}
              onChange={(event) => {
                setMonth(Number(event.target.value));
                saveExtra(Number(event.target.value));
              }}
            >
              {MONTH_NAMES.map((name, index) => (
                <option key={name} value={index + 1}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Savings account" htmlFor="plan-savings">
          <Select id="plan-savings" value={settings.savingsAccountId ?? ''} onChange={(event) => save({ savingsAccountId: event.target.value || null })}>
            <option value="">None</option>
            {settings.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </Select>
        </Field>
        <ActionNote action={change} />
      </div>
      <div className="sheet-part">
        <div className="plan-switch">
          <h3>
            Messages
            <Info>Shown on your phone by the Android app.</Info>
          </h3>
          {allow ? (
            <button type="button" className="primary small" onClick={allow}>
              Allow
            </button>
          ) : null}
        </div>
        {PLAN_MESSAGE_KINDS.map((kind) => (
          <label key={kind} className="plan-switch">
            {MESSAGES[kind]}
            <input
              type="checkbox"
              className="switch"
              checked={messages[kind]}
              onChange={(event) => {
                const next = { ...messages, [kind]: event.target.checked };
                setMessages(next);
                save({ messages: next });
              }}
            />
          </label>
        ))}
        <label className="plan-switch plan-lock">
          Hide amounts on the lock screen
          <input
            type="checkbox"
            className="switch"
            checked={hideAmounts}
            onChange={(event) => {
              setHideAmounts(event.target.checked);
              save({ hideAmounts: event.target.checked });
            }}
          />
        </label>
      </div>
    </Sheet>
  );
}
