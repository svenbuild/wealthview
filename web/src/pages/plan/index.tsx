// Plan: what is free until the next salary and the sum behind it, fixed costs, what is coming, and what the money on the
// savings account is for. Always in CHF, the money the salary comes in.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { PlanAnswer, PlanComing, PlanOutlook, PlanQuestion, PlanReport, PlanResponse } from '@wealthview/shared';
import { useApi } from '../../api/useApi';
import { formatShortDay } from '../../components/format';
import { Icon } from '../../components/layout/icons';
import { PageHeader, PageState, Section } from '../../components/layout/Page';
import { ListRow, ShortList } from '../../components/list/List';
import { ActionNote } from '../../components/manage/manage';
import { useAmountsHidden } from '../../components/privacy';
import { SourceLogo } from '../../components/SourceLogo';
import { Segmented } from '../../components/layout/Toggles';
import { Sum } from '../../components/Sum';
import { Value } from '../../components/Value';
import { allowMessages, messagesState, refreshMessages } from '../../update/messages';
import { Costs, CostSheet } from './Costs';
import { Amount, Chf, dayText, longDay, monthText, useChange, type Show } from './parts';
import { Overview, RowName } from './Overview';
import { Savings } from './Savings';
import { SettingsSheet } from './SettingsSheet';
import './plan.css';

export default function PlanPage() {
  const { data, loading, error, show } = useApi('plan');
  const [settings, setSettings] = useState(false);
  const allow = useMessagesOff();
  if (!data) {
    return (
      <>
        <PageHeader title="Plan" />
        <PageState loading={loading} error={error} />
      </>
    );
  }
  if (!data.ready) {
    return (
      <>
        <PageHeader title="Plan" />
        <p className="empty">
          Plan works with a monthly budget and needs a CHF bank account. <Link to="/sources">Add one</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <Overview plan={data} show={show} onSettings={() => setSettings(true)} />
      {allow ? (
        <p className="plan-off">
          Notifications are turned off on this phone.
          <button type="button" className="small" onClick={allow}>
            Allow
          </button>
        </p>
      ) : null}
      <div className="plan">
        <div>
          {data.questions.length > 0 ? <Questions plan={data} show={show} /> : null}
          <Costs plan={data} show={show} />
          <Coming plan={data} show={show} />
        </div>
        <div>
          <Savings plan={data} show={show} />
          {data.reports.length > 0 ? <Report reports={data.reports} /> : null}
          {data.outlook.length > 0 ? <Outlook outlook={data.outlook} /> : null}
        </div>
      </div>
      {settings ? <SettingsSheet plan={data} show={show} allow={allow} onClose={() => setSettings(false)} /> : null}
    </>
  );
}

/** Asks Android for the permission to show messages; null when it is there, or this is no app that has them. */
function useMessagesOff(): (() => void) | null {
  const [off, setOff] = useState(false);
  useEffect(() => {
    let active = true;
    const read = () => void messagesState().then((state) => active && setOff(state?.allowed === false), () => {});
    read();
    // Back from Android's settings.
    document.addEventListener('visibilitychange', read);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  const allow = useCallback(() => {
    void allowMessages().then((allowed) => {
      setOff(!allowed);
      if (allowed) void refreshMessages();
    });
  }, []);
  return off ? allow : null;
}

const COLORS = { fixed: 'var(--series-6)', saving: 'var(--series-1)', spent: 'var(--series-4)' };

function Questions({ plan, show }: { plan: PlanResponse; show: Show }) {
  const change = useChange(show);
  const asked = useSearchParams()[0].get('ask');
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (asked) [...(list.current?.children ?? [])].find((item) => item.id === `ask-${asked}`)?.scrollIntoView?.({ block: 'center' });
  }, [asked]);
  const answers = (question: PlanQuestion): { label: string; to: PlanAnswer }[] => [
    ...plan.savings.goals.map((goal) => ({ label: goal.name, to: { goalId: goal.id } })),
    { label: 'Taxes', to: 'taxes' },
    // It is missing then, in the one that gets the rest.
    ...plan.savings.goals.filter((goal) => goal.main && question.kind === 'taken').map((goal) => ({ label: 'Something else', to: { goalId: goal.id, other: true } })),
    ...(question.kind === 'came' ? [{ label: 'Free', to: 'free' as const }] : []),
  ];
  return (
    <section className="card" aria-label="Questions">
      <ul className="list plan-questions" ref={list}>
        {plan.questions.map((question) => (
          <li key={question.entryId} id={`ask-${question.entryId}`} className={question.entryId === asked ? 'asked' : undefined}>
            <p className="plan-ask">
              {question.kind === 'taken' ? (
                <>
                  <Amount value={question.amount} /> withdrawn from savings on {longDay(question.day)}. What for?
                </>
              ) : (
                <>
                  {question.name ?? 'Came in'}: <Amount value={question.amount} /> on {longDay(question.day)}. What is it for?
                </>
              )}
            </p>
            <div className="buttons">
              {answers(question).map(({ label, to }) => (
                <button key={label} type="button" className="small" disabled={change.busy} onClick={() => void change.send('planAnswer', { params: { entryId: question.entryId }, body: { to } })}>
                  {label}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <ActionNote action={change} />
    </section>
  );
}

/** What a row says beside its name. */
function noteOf({ kind, every, until }: PlanComing, today: string): string {
  const words = [kind === 'ends' ? 'last one' : kind === 'starts' ? 'starts' : until ? `until ${monthText(until, today)}` : '', { month: '', halfyear: 'every 6 months', year: 'every year' }[every]];
  return words.filter(Boolean).join(', ');
}

function Coming({ plan, show }: { plan: PlanResponse; show: Show }) {
  const [editing, setEditing] = useState<string | null>(null);
  const cost = plan.costs.find((item) => item.id === editing);
  const { coming, today } = plan;
  return (
    <Section
      title={plan.month.salary.amount > 0 ? 'Starting with your next salary' : 'Next budget period'}
      className="plan-coming"
      info="Your next expected income and the first charge of each fixed cost in the next budget period. Tap a cost to edit it. Red means your accounts would drop below zero."
    >
      <div className="plan-lines">
        <ShortList
          rows={coming}
          rowKey={(row) => `${row.day} ${row.kind} ${row.name} ${row.amount}`}
          limit={25}
          empty="Nothing"
          render={(row) => (
            <>
              <small>{dayText(row.day, today)}</small>
              <span>
                <RowName row={row} onOpen={setEditing} />
                {noteOf(row, today) ? <small> {noteOf(row, today)}</small> : null}
              </span>
              <span className={row.short ? 'negative' : undefined}>
                {row.amount === null ? <small className="sub-warning">no amount yet</small> : <Value value={row.amount} format="money" signed colored={false} />}
              </span>
            </>
          )}
        />
      </div>
      {cost ? <CostSheet cost={cost} others={plan.costs} today={today} show={show} onClose={() => setEditing(null)} /> : null}
    </Section>
  );
}

/** The last finished month, and with the arrows the ones before. */
function Report({ reports }: { reports: PlanReport[] }) {
  const [params] = useSearchParams();
  const [open, setOpen] = useState(params.has('report'));
  const [picked, setBack] = useState(0);
  const back = Math.min(picked, reports.length - 1);
  return <Month report={reports[back]!} back={back} isOldest={back === reports.length - 1} onBack={setBack} open={open} onOpen={setOpen} />;
}

interface MonthProps {
  report: PlanReport;
  back: number;
  isOldest: boolean;
  onBack(back: number): void;
  open: boolean;
  onOpen(open: boolean): void;
}

/** What became of a finished month, in one or two sentences; a tap opens the whole of it. */
function Month({ report, back, isOldest, onBack, open, onOpen }: MonthProps) {
  const { reason, result } = report;
  const left = (value: number) => <Amount value={Math.round(Math.abs(value))} />;
  return (
    <Section
      title={back === 0 ? 'Last month' : 'Previous month'}
      className="plan-report"
      aside={
        <span className="month-pick">
          <button type="button" aria-label="Previous month" disabled={isOldest} onClick={() => onBack(back + 1)}>
            <Icon name="Back" size={18} />
          </button>
          {formatShortDay(report.from)} to {formatShortDay(report.to)}
          <button type="button" aria-label="Next month" disabled={back === 0} onClick={() => onBack(back - 1)}>
            <Icon name="Chevron" size={18} />
          </button>
        </span>
      }
    >
      <p className="plan-result">
        <b className={result < 0 ? 'negative' : 'positive'}>{left(result)}</b>
        <Chf /> {result < 0 ? 'spent more than came in' : 'left over'}
      </p>
      {reason ? (
        <p>
          {result < 0 ? 'Mostly due to one item' : 'Includes one large item'}: {reason.name}{reason.note ? ` (${reason.note})` : ''}, {left(reason.amount)}. Without it, {left(reason.without)} {reason.without < 0 ? 'would still have been overspent' : 'would have been left'}.
        </p>
      ) : null}
      <button type="button" className="quiet" aria-expanded={open} onClick={() => onOpen(!open)}>
        {open ? 'Less' : 'Show month'}
      </button>
      {open ? <WholeReport report={report} /> : null}
    </Section>
  );
}

function WholeReport({ report }: { report: PlanReport }) {
  const { different, rest, cancelled } = report;
  const days = { from: report.from, to: report.to };
  return (
    <>
      <Sum
        currency="CHF"
        lines={[
          { label: 'Came in', value: report.cameIn },
          { label: 'Fixed costs', value: report.fixed, minus: true, color: COLORS.fixed },
          { label: 'Saved and invested', value: report.saved, minus: true, color: COLORS.saving },
          { label: 'Spent', value: report.spent, minus: true, color: COLORS.spent },
        ]}
        total={{ label: 'Result', value: report.result, unit: <Chf /> }}
      />
      {different.length > 0 ? (
        <>
          <h3>What was different</h3>
          <ul className="list">
            {different.map((line) => (
              <li key={line.category}>
                <Link to={`/transactions?${new URLSearchParams({ category: line.category, ...days })}`} className="row-link">
                  <ListRow title={line.name} sub={line.reason ? `${line.reason}${line.note ? ` (${line.note})` : ''}, once` : undefined} end={<Value value={line.spent} format="money" />} endSub={<>usually <Amount value={Math.round(line.usual)} /></>} />
                </Link>
              </li>
            ))}
            <li>
              <ListRow title="Everything else" end={<Value value={rest.spent} format="money" />} endSub={<>usually <Amount value={Math.round(rest.usual)} /></>} />
            </li>
          </ul>
        </>
      ) : null}
      <h3>Balances at the end</h3>
      <ul className="list">
        {report.accounts.map((account) => (
          <li key={account.name}>
            <ListRow title={account.name} end={<Value value={account.balance} format="money" />} />
          </li>
        ))}
      </ul>
      {cancelled ? (
        <>
          <h3>This month</h3>
          <p>
            {cancelled.count === 1 ? 'One subscription' : `${cancelled.count} subscriptions`} canceled: about <Amount value={Math.round(cancelled.amount)} /> less per month
          </p>
        </>
      ) : null}
    </>
  );
}

const RATES = ['2', '5', '8'] as const;
const YEARS = [0, 5, 10];
const yearsText = (years: number) => (years === 0 ? 'Today' : `In ${years} years`);
/** Pixels: the highest column, and the least one its two lines of text fit in. */
const COLUMN = 190;
const TWO_LINES = 42;

/** At the start of a year from now: what was paid in until then, and what it is worth. Whole francs, so that every sum is right as it stands. */
function at({ now, paidIn, perMonth }: Pick<PlanOutlook, 'now' | 'paidIn' | 'perMonth'>, rate: number, years: number) {
  const growth = (1 + rate) ** (1 / 12);
  const worth = Math.round(now * (1 + rate) ** years + (perMonth * (growth ** (12 * years) - 1)) / (growth - 1));
  const paid = Math.round(paidIn + perMonth * 12 * years);
  return { years, paid, worth, growth: worth - paid };
}

function Outlook({ outlook }: { outlook: PlanOutlook[] }) {
  const [percent, setPercent] = useState<(typeof RATES)[number]>('5');
  const [open, setOpen] = useState(false);
  const hidden = useAmountsHidden();
  const rate = Number(percent) / 100;
  const add = (key: 'now' | 'paidIn' | 'perMonth') => outlook.reduce((total, row) => total + row[key], 0);
  const sum = { now: add('now'), paidIn: add('paidIn'), perMonth: add('perMonth') };
  const times = YEARS.map((years) => at(sum, rate, years));
  const most = Math.max(...times.map((time) => Math.max(time.worth, time.paid)), 1);
  const line = (name: string, values: number[], className?: string) => (
    <tr className={className}>
      <th scope="row">{name}</th>
      {values.map((value, index) => (
        <td key={index}>
          <Value value={value} format="number" />
        </td>
      ))}
    </tr>
  );
  const lines = (row: Parameters<typeof at>[0]) => {
    const own = YEARS.map((years) => at(row, rate, years));
    return { paid: own.map((time) => time.paid), worth: own.map((time) => time.worth) };
  };
  return (
    <Section title="If your funds and shares keep growing" info="A calculation, not a forecast: it assumes the same growth every year. Paid in is what you paid for your current holdings plus future purchases.">
      <p className="muted plan-scope">
        Excludes crypto and bank balances. Assumes you add <Amount value={Math.round(sum.perMonth)} /> per month
      </p>
      <Segmented<(typeof RATES)[number]> label="Growth per year" options={RATES} value={percent} onChange={setPercent} labels={{ '2': '2% per year', '5': '5%', '8': '8%' }} />
      <ul className="plan-columns">
        {times.map(({ years, worth, growth, paid }) => {
          const height = (Math.max(0, Math.min(paid, worth)) / most) * COLUMN;
          // The bar is what is paid in only as long as that is not worth less now.
          const fits = growth >= 0 && height >= TWO_LINES;
          const paidIn = (
            <>
              <Value value={paid} format="number" /> <small>paid in</small>
            </>
          );
          return (
            <li key={years}>
              <b>
                <Value value={worth} format="number" />
                <Chf />
              </b>
              <span className="growth">
                <Value value={growth} format="number" signed colored={false} /> growth
              </span>
              {fits || hidden ? null : <span className="muted">{paidIn}</span>}
              {hidden ? null : <i className="grown" style={{ height: (Math.max(0, growth) / most) * COLUMN }} />}
              {hidden ? <span className="muted">{paidIn}</span> : <i className="paid" style={{ height }}>{fits ? paidIn : null}</i>}
              <span className="when">{yearsText(years)}</span>
            </li>
          );
        })}
      </ul>
      {open ? (
      <table className="plan-outlook">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">At {percent}% per year</span>
            </th>
            {YEARS.map((years) => (
              <th key={years} scope="col">
                {yearsText(years)}
              </th>
            ))}
          </tr>
        </thead>
        {outlook.map((row) => (
              <tbody key={row.name}>
                <tr>
                  <th scope="rowgroup" colSpan={4}>
                    <SourceLogo kind={row.sourceKind} size={20} sourceId={row.sourceId} /> {row.name}
                    <small>{row.holdings.join(', ')}</small>
                  </th>
                </tr>
                {line('Paid in', lines(row).paid)}
                {line('Worth', lines(row).worth, 'total')}
              </tbody>
            ))}
      </table>
      ) : null}
      {outlook.length > 1 ? (
        <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Total only' : `Show ${outlook.map((row) => row.name).join(' and ')}`}
        </button>
      ) : null}
    </Section>
  );
}
