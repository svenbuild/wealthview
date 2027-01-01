import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanResponse } from '@wealthview/shared';
import { MASK, setAmountsHidden } from '../../components/privacy';
import { callsOf, enabledButton, renderApp, stubApi, stubPhoneWidth, visibleText, type ApiCall } from '../../components/testing';
import * as messages from '../../update/messages';
import { PLAN } from './fixture';
import { stopsUpTo } from './parts';

let calls: ApiCall[];
/** The page with `plan`; every change answers with `after`. */
async function openPlan({ plan = PLAN, after = plan, url = '/plan' }: { plan?: PlanResponse; after?: PlanResponse; url?: string } = {}) {
  calls = stubApi((call) => (call.path.startsWith('/api/plan') ? (call.method === 'GET' ? plan : after) : undefined));
  return renderApp(url);
}
const sent = () => calls.filter((call) => call.path.startsWith('/api/plan') && call.method !== 'GET').map(({ method, path, body }) => [method, path, body]);
const section = (title: string | RegExp) => within(screen.getByRole('heading', { name: title }).closest('section')!);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => setAmountsHidden(false));
afterEach(() => vi.restoreAllMocks());

describe('plan page', () => {
  it('explains that Plan requires a CHF account and a monthly payday', async () => {
    await openPlan({ plan: { ...PLAN, ready: false } });
    expect(screen.getByText(/CHF bank account/).textContent).toContain('monthly');
  });

  it('does not announce an expected salary when there is none', async () => {
    const { container } = await openPlan({ plan: { ...PLAN, month: { ...PLAN.month, salary: { arrived: false, amount: 0 } }, coming: [] } });
    expect(container.querySelector('.plan-came')!.textContent).not.toContain('salary is expected');
    expect(container.querySelector('.plan-top')!.textContent).not.toContain('Left until salary');
  });

  /** The lines under `title`, as [name, francs]. */
  const lines = (title: string) => {
    const part = screen.getByRole('heading', { name: new RegExp(`^${title}`) }).parentElement!;
    const francs = (text: string) => Number(text.replaceAll("'", ''));
    return { total: francs(part.querySelector('h2 .num')!.textContent!), rows: [...part.querySelectorAll('li')].map((line) => [line.textContent!, francs(line.lastElementChild!.textContent!)] as const) };
  };
  const bigOnes = (container: HTMLElement) => [...container.querySelectorAll('.plan-top > div:not(.plan-only)')].map((item) => [item.querySelector('span')!.textContent, item.querySelector('b')!.textContent]);

  it('starts with what is left, and what is paid and still to come adds up to it', async () => {
    const { container } = await openPlan();
    expect(bigOnes(container)).toEqual([['Left per day', '120 CHF'], ['Left until salary, Mon 25 January', "1'560 CHF"]]);
    expect(container.querySelector('.plan-only')!.textContent).toBe("From this salary only1'300 CHF100 a day");
    expect(container.querySelector('.plan-came')!.textContent).toBe("5'050 CHF came in + 260 from before13 days to go");
    const [paid, toCome] = [lines('Paid'), lines('Still to come')];
    expect([paid.total, toCome.total]).toEqual([2710, 1040]);
    for (const part of [paid, toCome]) expect(part.rows.reduce((sum, [, value]) => sum + value, 0)).toBe(part.total);
    expect(paid.rows.map(([text]) => text)).toEqual(['Fixed costs50', "Shops, food, cash1'360", 'Crypto250', 'Muster Broker150', 'Savings account500', 'Taxes set aside400']);
    expect(toCome.rows[0]![0]).toBe('every dayCrypto 10 a day130');
    expect(toCome.rows[3]![0]).toBe('20 JanLoan Muster400');
    expect(screen.getByText('Without Liability: no amount yet')).toBeTruthy();
    // Always in CHF, over no range and in no view.
    expect(callsOf(calls, 'plan').map((call) => String(call.query))).toEqual(['']);
    expect(screen.queryByRole('group', { name: 'Range' })).toBeNull();
  });

  it('still adds up in whole francs when every amount has centimes', async () => {
    const paid = PLAN.overview.paid.slice(0, 3).map((part) => ({ ...part, amount: 33.4 }));
    const toCome = PLAN.overview.toCome.slice(1, 4).map((row) => ({ ...row, amount: -10.5 }));
    await openPlan({ plan: { ...PLAN, month: { ...PLAN.month, before: 0, free: 268.6, perDay: 20.66, left: 268.6, leftPerDay: 20.66 }, overview: { cameIn: { amount: 400.3, entries: [] }, paid, toCome } } });
    const [was, comes] = [lines('Paid'), lines('Still to come')];
    expect(was.total + comes.total + 269).toBe(400);
    for (const part of [was, comes]) expect(part.rows.reduce((sum, [, value]) => sum + value, 0)).toBe(part.total);
  });

  it('never shows less than nothing as paid', async () => {
    const toCome = [{ ...PLAN.overview.toCome[1]!, amount: -19.5 }];
    await openPlan({ plan: { ...PLAN, month: { ...PLAN.month, before: 0, free: 3980.5, perDay: 132.68, left: 3980.5, leftPerDay: 132.68 }, overview: { cameIn: { amount: 4000, entries: [] }, paid: [], toCome } } });
    expect([lines('Paid').total, lines('Still to come').total]).toEqual([0, 20]);
  });

  it('takes off what was missing before, and leaves the second number out when nothing was there', async () => {
    const { container, unmount } = await openPlan({ plan: { ...PLAN, month: { ...PLAN.month, before: -120.4, left: 1179.6, leftPerDay: 90.74 } } });
    expect(bigOnes(container).map(([, value]) => value)).toEqual(['90 CHF', "1'180 CHF"]);
    expect(container.querySelector('.plan-came')!.textContent).toContain("5'050 CHF came in - 120 from before");
    expect(container.querySelector('.plan-only b')!.textContent).toBe("1'300 CHF");
    unmount();
    const none = await openPlan({ plan: { ...PLAN, month: { ...PLAN.month, before: 0, left: 1300, leftPerDay: 100 } } });
    // The plan of before stands there until the new one arrives.
    await waitFor(() => expect(none.container.querySelector('.plan-only')).toBeNull());
    expect(none.container.querySelector('.plan-came')!.textContent).toBe("5'050 CHF came in13 days to go");
  });

  it('says why the salary comes later than usual, and is red when nothing is left', async () => {
    const { container } = await openPlan({ plan: { ...PLAN, month: { ...PLAN.month, before: 0, free: -260, perDay: -20, left: -260, leftPerDay: -20 }, overview: { ...PLAN.overview, cameIn: { amount: 3490, entries: [] } }, settings: { ...PLAN.settings, payday: 24 } } });
    expect(container.querySelector('.plan-came')!.textContent).toContain('13 days to go, the 24th is a Sunday');
    expect([...container.querySelectorAll('.plan-top b')].map((item) => [item.className, item.textContent])).toEqual([['negative', '-20 CHF'], ['negative', '-260 CHF']]);
  });

  it('shows the bookings behind a line with one tap, and opens a payment to change it', async () => {
    const { container } = await openPlan();
    const top = within(container.querySelector<HTMLElement>('.plan-overview')!);
    fireEvent.click(top.getByRole('button', { name: 'Fixed costs' }));
    expect([...screen.getByRole('dialog', { name: 'Fixed costs' }).querySelectorAll('li')].map((line) => line.textContent)).toEqual(['Muster Mobile5 Jan30.00', 'Muster Video2 Jan20.00']);
    click('Close');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(top.getByRole('button', { name: /came in/ }));
    expect(within(screen.getByRole('dialog', { name: 'Came in' })).getByText('Muster Employer')).toBeTruthy();
    click('Close');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(top.getByRole('button', { name: 'Loan Muster' }));
    expect(screen.getByRole('dialog', { name: 'Loan Muster' })).toBeTruthy();
  });

  it('answers a question with one tap and shows the new plan without asking again', async () => {
    await openPlan({ after: { ...PLAN, questions: PLAN.questions.slice(0, 1), month: { ...PLAN.month, free: 2200, perDay: 169.23, left: 2460, leftPerDay: 189.23 }, overview: { ...PLAN.overview, cameIn: { amount: 5950, entries: [] } } } });
    const question = within(screen.getByText(/withdrawn from savings on 8 January/).closest('li')!);
    expect(question.getAllByRole('button').map((button) => button.textContent)).toEqual(['New kitchen', 'Car', 'Emergency fund', 'Taxes', 'Something else']);
    fireEvent.click(question.getByRole('button', { name: 'Car' }));
    await waitFor(() => expect(screen.queryByText(/withdrawn from savings/)).toBeNull());
    expect(screen.getByText("2'460")).toBeTruthy();
    expect(sent()).toEqual([['PUT', '/api/plan/answers/taken-1', { to: { goalId: 'car' } }]]);
    expect(callsOf(calls, 'plan')).toHaveLength(1);
    const came = within(screen.getByText(/^Muster Insurance:.*on 5 January/).closest('li')!);
    fireEvent.click(came.getByRole('button', { name: 'Free' }));
    await waitFor(() => expect(sent()[1]).toEqual(['PUT', '/api/plan/answers/came-1', { to: 'free' }]));
  });

  it('scrolls to the question a message asks', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function () {
      seen.push(this.id);
    };
    await openPlan({ url: '/plan?ask=taken-1' });
    expect(seen).toContain('ask-taken-1');
  });

  it('says when a change was not saved, and keeps the plan', async () => {
    calls = stubApi((call) => (call.name === 'plan' ? PLAN : call.name === 'planAnswer' ? Response.json({ error: 'x', message: 'Not saved' }, { status: 500 }) : undefined));
    await renderApp('/plan');
    click('Free');
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved');
    expect(screen.getByText(/withdrawn from savings/)).toBeTruthy();
  });

  it('takes the sure suggestions at once, the others one by one, or drops one', async () => {
    await openPlan();
    const [news, storage, maps] = PLAN.suggestions.map(({ party, kind, name, amount, every, next }) => ({ party, kind, name, amount, every, next, state: 'on' }));
    expect(section('Fixed costs').getByText(/new, is this a fixed cost/)).toBeTruthy();
    click('Not a fixed cost: Muster Storage');
    await waitFor(() => expect(sent()).toEqual([['POST', '/api/plan/costs', { costs: [{ ...storage, state: 'off' }] }]]));
    fireEvent.click(await enabledButton('Add the certain ones'));
    await waitFor(() => expect(sent()[1]).toEqual(['POST', '/api/plan/costs', { costs: [news, storage] }]));
    fireEvent.click(await enabledButton('Add Muster Maps'));
    await waitFor(() => expect(sent()[2]).toEqual(['POST', '/api/plan/costs', { costs: [maps] }]));
  });

  it('takes a cancelled one off the page at once, and brings it back with Undo', async () => {
    calls = stubApi((call) => (call.name === 'plan' ? PLAN : call.name === 'addPlanCosts' ? { ...PLAN, suggestions: PLAN.suggestions.slice(1), added: ['new1'] } : /PlanCost/.test(call.name) ? { ...PLAN, suggestions: PLAN.suggestions.slice(1) } : undefined));
    await renderApp('/plan');
    click('Canceled: Muster News');
    expect((await screen.findByText(/Muster News is canceled/)).textContent).toContain('Undo');
    expect(section('Fixed costs').queryByRole('button', { name: 'Canceled: Muster News' })).toBeNull();
    fireEvent.click(await enabledButton('Undo'));
    await waitFor(() => expect(sent()).toMatchObject([['POST', '/api/plan/costs', { costs: [{ name: 'Muster News', state: 'cancelled' }] }], ['DELETE', '/api/plan/costs/new1', {}]]));
    await waitFor(() => expect(screen.queryByText(/is cancelled/)).toBeNull());
    fireEvent.click(section('Fixed costs').getByRole('button', { name: /^Muster Insurance/ }));
    fireEvent.click(await enabledButton('Cancelled'));
    await screen.findByText(/Muster Insurance is canceled/);
    fireEvent.click(await enabledButton('Undo'));
    await waitFor(() => expect(sent().slice(2)).toMatchObject([['PUT', '/api/plan/costs/insurance', { state: 'cancelled' }], ['PUT', '/api/plan/costs/insurance', { state: 'on', amount: 220 }]]));
  });

  it('asks for the amount of the year of a cost that changes every year', async () => {
    const kasse = { ...PLAN.costs.find((cost) => cost.id === 'health')!, amount: null, asked: { year: 2028, amount: null } };
    calls = stubApi((call) => (call.name === 'plan' ? { ...PLAN, costs: [kasse] } : call.name === 'updatePlanCost' ? PLAN : undefined));
    await renderApp('/plan');
    const row = section('Fixed costs').getByRole('button', { name: /^Health insurance/ });
    // A quiet line until it begins.
    expect(row.textContent).toBe('Health insurancefrom November');
    fireEvent.click(row);
    type('Amount in 2028, CHF', '350');
    click('Save');
    await waitFor(() => expect(sent()).toMatchObject([['PUT', '/api/plan/costs/health', { amount: 350, newEveryYear: true, from: '2027-11' }]]));
  });

  it('shows the subscriptions as one row that opens in place', async () => {
    await openPlan();
    const row = screen.getByRole('button', { name: /^Subscriptions/ });
    // 75 + 20 + 15 a month; what comes once a year stands under what is coming.
    expect(row.textContent).toContain('110.00');
    expect(row.textContent).toContain("1'320 a year");
    expect(screen.queryByText('Muster Gym', { selector: 'b' })).toBeNull();
    fireEvent.click(row);
    const gym = screen.getByText('Muster Gym', { selector: 'b' }).closest('button')!;
    expect(gym.textContent).toContain('75.00900 a year');
    // The rest stands there too, folded, with what it is a year.
    fireEvent.click(section('Fixed costs').getByRole('button', { name: /^Not every month/ }));
    expect(section('Fixed costs').getByText('Muster Cloud', { selector: 'b' }).closest('button')!.textContent).toContain('120.00a year');
    expect(section('Fixed costs').getByRole('button', { name: /^Health insurance/ }).textContent).toContain('from November');
    expect(section('Fixed costs').getByText('no amount yet')).toBeTruthy();
    expect(section('Fixed costs').getByText(/Muster Radio was charged again/)).toBeTruthy();
    fireEvent.click(section('Starting with your next salary').getByRole('button', { name: 'Muster Cloud' }));
    expect(screen.getByRole('dialog', { name: 'Muster Cloud' })).toBeTruthy();
    click('Close');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Muster Music', { selector: 'b' }).closest('button')!.textContent).toContain('went up, was 13');
  });

  it('changes, deletes and adds a fixed cost', async () => {
    await openPlan();
    fireEvent.click(section('Fixed costs').getByRole('button', { name: /^Loan Muster/ }));
    type('Amount in CHF', '450');
    click('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([['PUT', '/api/plan/costs/loan', { kind: 'fixed', name: 'Loan Muster', amount: 450, every: 'month', newEveryYear: false, next: '2027-01-20', until: '2027-04', from: null, state: 'on' }]]);
    fireEvent.click(section('Fixed costs').getByRole('button', { name: /^Loan Muster/ }));
    click('Delete');
    click('Delete permanently');
    await waitFor(() => expect(sent()[1]!.slice(0, 2)).toEqual(['DELETE', '/api/plan/costs/loan']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    click('+ Add');
    type('Name', 'Muster Rent');
    type('Amount in CHF', "1'000");
    type('Next charge', '1.6.2027');
    fireEvent.blur(screen.getByLabelText('Next charge'));
    click('Add');
    // Its first day is months away: it has not begun.
    await waitFor(() => expect(sent()[2]).toEqual(['POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Muster Rent', amount: 1000, every: 'month', newEveryYear: false, next: '2027-06-01', until: null, from: '2027-06', state: 'on' }] }]));
  });

  it('names what starts, and marks in red what the account is too short for', async () => {
    await openPlan();
    const coming = section('Starting with your next salary');
    expect(coming.getByText('every year').closest('li')!.textContent).toBe('14 JunMuster Cloud every year-120.00');
    expect(coming.getByText('starts').closest('li')!.textContent).toContain('Health insurance');
    expect(coming.getByText('Salary').closest('li')!.textContent).toContain("+5'000.00");
    expect([...document.querySelectorAll('.plan-two .negative')].map((amount) => amount.textContent)).toEqual(['400', '220', '200']);
    expect(screen.getByText(/^Red: your accounts/)).toBeTruthy();
  });

  it('puts money aside for taxes, and takes an entry out again', async () => {
    await openPlan();
    click('+ Set aside');
    type('Amount in CHF', '200');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Set aside' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([['POST', '/api/plan/taxes', { amount: 200, day: '2027-01-12' }]]);
    click('+ Set aside');
    click('Delete the entry from 4 Jan 2027');
    await waitFor(() => expect(sent()[1]!.slice(0, 2)).toEqual(['DELETE', '/api/plan/taxes/tax-1']));
  });

  it('edits a goal; what is in the main one follows from the others', async () => {
    await openPlan();
    const savings = section('Savings account');
    expect(savings.getByRole('button', { name: /^New kitchen/ }).textContent).toContain("1'500 in it, 300 used, of 3'000 · 500 a month, full in April");
    expect(savings.getByRole('button', { name: /^Car/ }).textContent).toContain("of 20'000 · gets the rest, full in August 2029");
    fireEvent.click(savings.getByRole('button', { name: /^New kitchen/ }));
    type('Per month', '600');
    click('Save');
    await waitFor(() => expect(sent()).toEqual([['PUT', '/api/plan/goals/licence', { name: 'New kitchen', target: 3000, perMonth: 600, main: false, refill: false }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(savings.getByRole('button', { name: /^Car/ }));
    expect(screen.queryByLabelText('Saved so far')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('slides an amount in round steps, up to all there is, and keeps a typed one', async () => {
    await openPlan();
    fireEvent.click(section('Savings account').getByRole('button', { name: /^New kitchen/ }));
    const slider = (label: string) => screen.getByLabelText<HTMLInputElement>(`Slide: ${label}`);
    const slide = (label: string, share: number) => fireEvent.change(slider(label), { target: { value: String(Math.round(Number(slider(label).max) * share)) } });
    const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
    type('Target in CHF', '2735.50');
    expect(field('Target in CHF')).toBe('2735.50');
    slide('Per month', 0);
    expect(field('Per month')).toBe('');
    slide('Per month', 1);
    expect(field('Per month')).toBe('5000');
    fireEvent.change(slider('Per month'), { target: { value: '12' } });
    expect(field('Per month')).toBe('120');
    // Never more than the goal needs: 300 of it are used.
    slide('Saved so far', 1);
    expect(field('Saved so far')).toBe('2435.5');
    click('Save');
    await waitFor(() => expect(sent()).toEqual([['PUT', '/api/plan/goals/licence', { name: 'New kitchen', target: 2735.5, perMonth: 120, main: false, refill: false, saved: 2435.5 }]]));
    expect(stopsUpTo(823.45).slice(-3)).toEqual([810, 820, 823.45]);
    expect(stopsUpTo(600).slice(-2)).toEqual([590, 600]);
  });

  it('shows what was used in a paler part, and lets each one be changed', async () => {
    await openPlan();
    const savings = section('Savings account');
    const row = savings.getByRole('button', { name: /^New kitchen/ });
    expect([...row.querySelectorAll<HTMLElement>('.plan-rail > i')].map((part) => [part.className, part.style.width])).toEqual([['', '50%'], ['used', '10%']]);
    expect(savings.getByRole('button', { name: /^Emergency fund/ }).querySelectorAll('.plan-rail > i')).toHaveLength(1);
    fireEvent.click(row);
    const choice = screen.getByLabelText<HTMLSelectElement>('What the withdrawal on 6 Jan 2027 was for');
    expect(choice.value).toBe('licence');
    expect(screen.getByLabelText<HTMLSelectElement>('What the withdrawal on 29 Dec 2026 was for').value).toBe('other');
    fireEvent.change(choice, { target: { value: 'other' } });
    await waitFor(() => expect(sent()).toEqual([['PUT', '/api/plan/answers/lesson-1', { to: { goalId: 'licence', other: true } }]]));
  });

  it('adds the first goal as the one that gets the rest', async () => {
    await openPlan({ plan: { ...PLAN, savings: { ...PLAN.savings, goals: [], unassigned: 3800 } } });
    expect(screen.getByText('No goal').closest('li')!.textContent).toContain("3'800.00");
    click('+ New goal');
    type('Name', 'Car');
    type('Target in CHF', '20000');
    click('Add');
    await waitFor(() => expect(sent()).toEqual([['POST', '/api/plan/goals', { name: 'Car', target: 20000, perMonth: 0, main: true, refill: false }]]));
  });

  it('asks for the savings account with one tap', async () => {
    await openPlan({ plan: { ...PLAN, savings: { ...PLAN.savings, account: null } } });
    click('Muster Savings');
    await waitFor(() => expect(sent()).toEqual([['PUT', '/api/plan/settings', { savingsAccountId: 'savings' }]]));
  });

  it('saves the salary and the messages as they are changed', async () => {
    await openPlan();
    click('Salary and notifications');
    type('Net salary in CHF', '5100');
    fireEvent.blur(screen.getByLabelText('Net salary in CHF'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Spent more than available' }));
    type('13th salary', '');
    fireEvent.blur(screen.getByLabelText('13th salary'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hide amounts on the lock screen' }));
    await waitFor(() => expect(sent().map(([, , body]) => body)).toEqual([{ salary: 5100 }, { messages: { ...PLAN.settings.messages, over: true } }, { thirteenth: null }, { hideAmounts: true }]));
    // A browser and an older app have no messages to allow.
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  it('offers the permission for messages until it is given', async () => {
    vi.spyOn(messages, 'messagesState').mockResolvedValue({ allowed: false });
    vi.spyOn(messages, 'allowMessages').mockResolvedValue(true);
    await openPlan();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.queryByText(/Messages are off/)).toBeNull());
  });

  it('tells last month in two sentences, the whole of it after a tap, and the months before', async () => {
    const older = { ...PLAN.reports[0]!, from: '2026-10-25', to: '2026-11-24', result: 410, reason: null, cancelled: null };
    await openPlan({ plan: { ...PLAN, reports: [PLAN.reports[0]!, older] } });
    const part = () => section(/^(Last month|Previous month)$/);
    expect(part().getByText('spent more than came in', { exact: false }).textContent).toBe('320 CHF spent more than came in');
    expect(part().getByText(/^Mostly due to one item/).textContent).toBe('Mostly due to one item: Muster Gym, 900. Without it, 580 would have been left.');
    expect(part().queryByText('What was different')).toBeNull();
    click('Show month');
    const sum = [...document.querySelectorAll('.plan-report .sum dd')].map((cell) => Number(cell.textContent!.replace(/[^-\d.]/g, '')));
    expect(sum[0]! - sum[1]! - sum[2]! - sum[3]!).toBe(sum[4]);
    expect(part().getByRole('link', { name: /^Leisure/ }).getAttribute('href')).toBe('/transactions?category=leisure&from=2026-11-25&to=2026-12-21');
    expect(part().getByText(/2 subscriptions canceled/)).toBeTruthy();
    click('Previous month');
    // At once, with its days: nothing is asked for.
    expect(part().getByText('left over', { exact: false }).textContent).toBe('410 CHF left over');
    expect(part().getByText(/25 Oct to 24 Nov/)).toBeTruthy();
    expect(callsOf(calls, 'plan')).toHaveLength(1);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous month' }).disabled).toBe(true);
  });

  it('says what is paid in and what it is worth, now and later, together and by provider', async () => {
    await openPlan();
    const part = section('If your funds and shares keep growing');
    const rows = () => [...part.getByRole('table').querySelectorAll('tr:has(td)')].map((row) => [...row.children].map((cell) => (cell.tagName === 'TH' ? cell.textContent : Number(cell.textContent!.replace(/[^-\d]/g, '')))));
    const columns = () => [...part.getByRole('list').children].map((column) => column.textContent);
    // 7'100 paid for what is worth 8'000, and 150 a month.
    expect(columns()).toEqual(["8'000 CHF+900 growth7'100 paid inToday", "20'382 CHF+4'282 growth16'100 paid inIn 5 years", "36'186 CHF+11'086 growth25'100 paid inIn 10 years"]);
    expect(part.queryByRole('table')).toBeNull();
    click('8%');
    expect(columns()[0]).toBe("8'000 CHF+900 growth7'100 paid inToday");
    const [worth, growth, paid] = columns()[2]!.replaceAll("'", '').match(/\d+/g)!.map(Number) as [number, number, number];
    expect(growth).toBeGreaterThan(11_086);
    expect(paid + growth).toBe(worth);
    click('Show Raiffeisen and Finanzen Invest');
    expect(part.getByText('Muster Growth, Muster Gold')).toBeTruthy();
    expect(rows().map((row) => row.slice(0, 2))).toEqual([['Paid in', 5000], ['Worth', 6000], ['Paid in', 2100], ['Worth', 2000]]);
  });

  it('shows only the worth as a column when it is less than what was paid in', async () => {
    await openPlan({ plan: { ...PLAN, outlook: [{ ...PLAN.outlook[0]!, now: 6000, paidIn: 7200, perMonth: 0 }] } });
    const today = section('If your funds and shares keep growing').getByRole('list').children[0]!;
    expect(today.textContent).toBe("6'000 CHF-1'200 growth7'200 paid inToday");
    expect(today.querySelector<HTMLElement>('.grown')!.style.height).toBe('0px');
    // "paid in" stands over the bar, which is the worth.
    expect(today.querySelector('.paid')!.textContent).toBe('');
  });

  it('keeps raw amounts out of the markup of the plan bars in privacy mode', async () => {
    setAmountsHidden(true);
    const { container } = await openPlan();
    const bars = [...container.querySelectorAll<HTMLElement>('.plan-split i')];
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) expect(Number(bar.style.flexGrow)).toBeLessThanOrEqual(1);
  });

  it('hides every amount in privacy mode', async () => {
    setAmountsHidden(true);
    const { container } = await openPlan();
    fireEvent.click(screen.getByRole('button', { name: /^Subscriptions/ }));
    expect(bigOnes(container).map(([, value]) => value)).toEqual([`${MASK} CHF`, `${MASK} CHF`]);
    // What is left are days, years and how many days there are until the salary.
    const numbers = visibleText(container.querySelector('main')!).replace(/\d+ [A-Z][a-z]+|20\d\d|13 +days|1 +more expensive|In (5|10) years|[258] *%/g, '');
    expect(numbers).not.toMatch(/\d/);
    fireEvent.click(section('Savings account').getByRole('button', { name: /^Car/ }));
    expect((screen.getByLabelText('Target in CHF') as HTMLInputElement).value).toBe(MASK);
  });

  it('without a bank it leads to the sources', async () => {
    await openPlan({ plan: { ...PLAN, ready: false } });
    expect(screen.getByRole('link', { name: 'Add one' }).getAttribute('href')).toBe('/sources');
  });

  it('is a tab on phones, and the gear at the top opens More with one tap', async () => {
    stubPhoneWidth();
    await openPlan();
    const bar = screen.getByRole('navigation', { name: 'Main' });
    expect(within(bar).getByRole('link', { name: 'Plan' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'More' }));
    expect(within(screen.getByRole('dialog', { name: 'More' })).getByRole('link', { name: 'Sources' })).toBeTruthy();
  });
});
