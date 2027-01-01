import { useState } from 'react';
import { addDays, type FundWithoutPlan, type SourceDto } from '@wealthview/shared';
import { apiRequest } from '../../../api/client';
import { Info } from '../../../components/Info';
import { ActionNote, useAction } from '../../../components/manage/manage';
import { importAny } from '../../../components/upload';
import { syncSoon, type SetupProps } from './kinds';
import { DropFiles, OpenPage, Step, Steps } from './Steps';

export function FinanzenInvestSetup({ source, onCreated, onChanged }: SetupProps) {
  const action = useAction();
  const open = source?.fundsWithoutPlan ?? [];
  const hasFile = source?.storedSecrets.includes('positions') === true;
  const read = (files: File[]) =>
    void action.run(async () => {
      const { sources, text } = await importAny(files, source).finally(onChanged);
      if (!source && sources[0]) onCreated(sources[0]);
      return text;
    });
  return (
    <Steps>
      <Step number={1} title="Import your positions file" done={hasFile}>
        {hasFile ? null : (
          <>
            <OpenPage link="finanzenInvest">Open Finanzen Invest</OpenPage>
            <p>
              Open <b>Positionen</b> and click the download arrow at the top right.
            </p>
          </>
        )}
        <DropFiles label="Positions file" text={hasFile ? 'Add a newer file' : 'Drop the file here or choose it'} busy={action.busy} accept=".csv" onFiles={read} />
        <ActionNote action={action} />
      </Step>
      <Step number={2} title="Savings plans" optional={open.length > 0} waits={!hasFile} done={hasFile && open.length === 0}>
        {!hasFile || !source ? null : open.length === 0 ? <p>All funds are already covered by your bank or a savings plan.</p> : <Plans source={source} funds={open} onChanged={onChanged} />}
      </Step>
    </Steps>
  );
}

const AMOUNT = /^\d+([.,]\d{1,2})?$/;
const DAY = /^([1-9]|[12]\d|3[01])$/;

/** What each fund buys a month: between two files the depot goes on with it. */
function Plans({ source, funds, onChanged }: { source: SourceDto; funds: FundWithoutPlan[]; onChanged(): void }) {
  const [plans, setPlans] = useState<Record<string, { amount: string; day: string }>>({});
  const action = useAction();
  const of = (isin: string) => plans[isin] ?? { amount: '', day: '' };
  const filled = funds.filter(({ isin }) => of(isin).amount.trim() !== '' || of(isin).day.trim() !== '');
  const isReady = filled.length > 0 && filled.every(({ isin }) => AMOUNT.test(of(isin).amount.trim()) && DAY.test(of(isin).day.trim()));
  const save = () =>
    action.run(async () => {
      const known = Array.isArray(source.config.plans) ? (source.config.plans as unknown[]) : [];
      const added = filled.map(({ isin, day }) => ({ isin, amount: of(isin).amount.trim(), day: of(isin).day.trim(), from: addDays(day, 1) }));
      await apiRequest('updateSource', { params: { sourceId: source.id }, body: { config: { ...source.config, plans: [...known, ...added] } } });
      syncSoon(source.id);
      onChanged();
      return 'Savings plans saved.';
    });
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="lead">
        Which of these do you buy every month?
        <Info>WealthView then adds the purchases automatically at that day's price. Your next positions file corrects them to the exact amounts.</Info>
      </p>
      <div className="plan-rows">
        <span />
        <small>EUR per month</small>
        <small>On day</small>
        {funds.map(({ isin, name }) => (
          <div key={isin} className="plan-row">
            <span>{name}</span>
            <input inputMode="decimal" aria-label={`EUR per month for ${name}`} value={of(isin).amount} onChange={(event) => setPlans({ ...plans, [isin]: { ...of(isin), amount: event.target.value } })} />
            <input inputMode="numeric" aria-label={`Day of the month for ${name}`} value={of(isin).day} onChange={(event) => setPlans({ ...plans, [isin]: { ...of(isin), day: event.target.value } })} />
          </div>
        ))}
      </div>
      <ActionNote action={action} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={!isReady || action.busy}>
          {action.busy ? 'Saving' : 'Save plans'}
        </button>
      </div>
    </form>
  );
}
