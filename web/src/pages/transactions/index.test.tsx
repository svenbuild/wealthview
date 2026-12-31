import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ENTRY_KINDS, type OperationsResponse, type TransactionRow, type TransactionsResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { MASK, setAmountsHidden } from '../../components/privacy';
import { formatCount, formatLongDay, swissDay } from '../../components/format';
import { describe as describeOperation } from './operation';
import { chfValueText, parseChfValue } from '../../components/chfValue';
import { filterQuery, readFilters } from './Filters';
import { timeOffset } from './TransferReview';
import { callsOf, enabledButton, renderApp, stubApi, stubPhoneWidth, type ApiCall } from '../../components/testing';

const mock = mockResponse('transactions');
const listed = mockResponse('operations');
/** The row the sheet of the first line opens with. */
const firstMain = describeOperation(listed.operations[0]!, 'CHF').main;
const review = mockResponse('transferReview');
const base = mock.rows[0]!;

function entry(changes: Partial<TransactionRow>): TransactionRow {
  return { ...base, override: null, transfer: null, txHash: null, ...changes };
}

const withdrawal = entry({ entryId: 'W1', groupId: 'g-w1', kind: 'withdrawal', originalKind: 'withdrawal', accountId: 'A', accountName: 'Kraken', assetId: 'ETH', symbol: 'ETH', amount: '-1', time: '2026-11-01T10:00:00.000Z' });
const edited = entry({
  entryId: 'E1',
  groupId: 'g-e1',
  kind: 'adjustment',
  originalKind: 'deposit',
  override: { entryId: 'E1', kindOverride: 'adjustment', chfValueOverride: 100, ignored: false },
});
const linked = entry({ entryId: 'T1', groupId: 'g-t1', kind: 'transfer_out', originalKind: 'withdrawal', amount: '-0.5', transfer: { otherEntryIds: ['T2'], state: 'confirmed' } });
const autoLinked = entry({ entryId: 'U1', groupId: 'g-u1', kind: 'transfer_in', originalKind: 'deposit', amount: '0.5', transfer: { otherEntryIds: ['U0'], state: 'auto' } });

/** A trade: ETH received for EUR given (trade legs on both sides); the tests add its EUR fee. */
const otherLeg = entry({ entryId: 'L2', groupId: 'g-l', kind: 'trade', originalKind: 'trade', symbol: 'ETH' });
const givenLeg = entry({ entryId: 'L3', groupId: 'g-l', kind: 'trade', originalKind: 'trade', assetId: 'EUR', symbol: 'EUR', amount: '-1000' });

/** Deposits the manual pairing could offer for W1: only D1 fits (other account, same asset, unmatched, in window). */
const candidates: TransactionRow[] = [
  entry({ entryId: 'D1', kind: 'deposit', accountId: 'B', accountName: 'OneKey Ethereum', assetId: 'ETH', symbol: 'ETH', amount: '0.99', time: '2026-11-01T11:00:00.000Z' }),
  entry({ entryId: 'D2', kind: 'deposit', accountId: 'A', accountName: 'Kraken', assetId: 'ETH', symbol: 'ETH', amount: '1', time: '2026-11-01T11:00:00.000Z' }),
  entry({ entryId: 'D3', kind: 'transfer_in', accountId: 'C', accountName: 'OneKey Arbitrum', assetId: 'ETH', symbol: 'ETH', amount: '1', transfer: { otherEntryIds: ['X'], state: 'auto' } }),
  // A withdrawal that already paid one deposit can pay more (batched).
  entry({
    entryId: 'X1',
    kind: 'transfer_out',
    accountId: 'A',
    accountName: 'Kraken',
    assetId: 'ETH',
    symbol: 'ETH',
    amount: '-2',
    time: '2026-11-01T09:00:00.000Z',
    transfer: { otherEntryIds: ['Y'], state: 'confirmed' },
  }),
  entry({ entryId: 'D4', kind: 'deposit', accountId: 'B', accountName: 'OneKey Ethereum', assetId: 'BTC', symbol: 'BTC', amount: '1', time: '2026-11-01T11:00:00.000Z' }),
  entry({ entryId: 'D5', kind: 'deposit', accountId: 'B', accountName: 'OneKey Ethereum', assetId: 'ETH', symbol: 'ETH', amount: '1', time: '2027-01-01T11:00:00.000Z' }),
  entry({
    entryId: 'D6',
    kind: 'deposit',
    accountId: 'B',
    accountName: 'OneKey Ethereum',
    assetId: 'ETH',
    symbol: 'ETH',
    amount: '1',
    time: '2026-11-01T12:00:00.000Z',
    override: { entryId: 'D6', kindOverride: null, chfValueOverride: null, ignored: true },
  }),
];

/** Answer of a pair search: the candidates of the requested kind, like the server's kind filter. */
function pairAnswer(call: ApiCall): TransactionsResponse {
  const rows = candidates.filter((row) => row.kind === call.query.get('kind'));
  return { currency: 'CHF', total: rows.length, offset: 0, rows };
}

function customRows(call: ApiCall): TransactionsResponse | undefined {
  if (call.name !== 'transactions') return undefined;
  if (call.query.get('from') && !call.query.get('account')) return pairAnswer(call);
  return { ...mock, rows: [withdrawal, edited, linked, autoLinked, ...mock.rows.slice(0, 3)] };
}

type Answer = (call: ApiCall) => unknown;

/** The list shows the entries that `answer` gives for them, each a line of its own. */
const stubEntries = (answer: Answer) =>
  stubApi(async (call) => {
    if (call.name !== 'operations') return answer(call);
    const { rows, total, offset } = (await answer({ ...call, name: 'transactions' })) as TransactionsResponse;
    return { currency: 'CHF', total, offset, kinds: [...ENTRY_KINDS], operations: rows.map((row) => ({ time: row.time, rows: [row] })) } satisfies OperationsResponse;
  });

const lastQuery = (calls: ApiCall[]) => callsOf(calls, 'operations').at(-1)!.query;
const lines = () => screen.getAllByRole('button', { name: /^Open / });
const dialog = () => screen.getByRole('dialog');
/** The editor is usable once the other legs of its group are known (Save is enabled then). */
const editorReady = () =>
  waitFor(() => expect((within(dialog()).getByRole('button', { name: 'Save override' }) as HTMLButtonElement).disabled).toBe(false));

describe('transactions page', () => {
  it('shows the entries, the count and the transfer review from the mocks', async () => {
    stubApi();
    await renderApp('/transactions');
    expect(screen.getByText(`1–50 of ${formatCount(listed.total)}, values in CHF`)).toBeTruthy();
    expect(lines()).toHaveLength(50);
    // One line per operation, named by what it was and when, under the heading of its day.
    const first = lines()[0]!;
    const [operation] = listed.operations;
    const { title, place } = describeOperation(operation!, 'CHF');
    const amount = first.querySelector('.list-row-end .num .num')!.textContent!;
    expect(screen.getAllByRole('button', { name: (name) => name.startsWith(`Open ${title}`) && name.includes(place) && name.includes(amount) })[0]).toBe(first);
    expect(first.closest('.day')!.querySelector('h3')!.textContent).toBe(formatLongDay(operation!.time));
    const days = new Set(listed.operations.slice(0, 50).map(({ time }) => swissDay(time)));
    expect(document.querySelectorAll('.entries .day')).toHaveLength(days.size);
    // The transfer review is one folded card with the open questions in its title.
    const card = screen.getByRole('region', { name: 'Transfer review' });
    expect(card.querySelector('summary')!.textContent).toContain('1 transfer needs your review');
    expect(card.querySelector('details')!.open).toBe(false);
    expect(screen.getByText(/matches 2 deposits/)).toBeTruthy();
    // Stored decisions are folded away until asked for.
    expect(screen.queryByRole('button', { name: /^Undo decision/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show your 1 decision' }));
    expect(screen.getByRole('button', { name: /^Undo decision/ })).toBeTruthy();
  });

  it('sends every filter to the transactions route and resets the page', async () => {
    const calls = stubApi();
    await renderApp('/transactions?offset=50');
    expect(lastQuery(calls).get('offset')).toBe('50');
    const kraken = mockResponse('sources').sources[0]!;

    fireEvent.change(screen.getByLabelText('Source'), { target: { value: kraken.id } });
    await waitFor(() => expect(lastQuery(calls).get('source')).toBe(kraken.id));
    expect(lastQuery(calls).get('offset')).toBe('0');
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: kraken.accounts[0]!.id } });
    fireEvent.change(screen.getByLabelText('Asset'), { target: { value: 'ETH' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'income' } });
    // The first To lies before the From typed after it: it goes.
    for (const [label, value] of [['To', '1.2.2025'], ['From', '1.1.2026'], ['To', '30.6.2026']] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.blur(screen.getByLabelText(label));
    }
    const search = screen.getByLabelText('Search');
    fireEvent.change(search, { target: { value: ' 0xabc ' } });
    fireEvent.submit(search.closest('form')!);

    await waitFor(() => expect(lastQuery(calls).get('q')).toBe('0xabc'));
    const query = lastQuery(calls);
    expect(Object.fromEntries(query)).toMatchObject({
      currency: 'CHF',
      source: kraken.id,
      account: kraken.accounts[0]!.id,
      asset: 'ETH',
      kind: 'income',
      from: '2026-01-01',
      to: '2026-06-30',
      swissDays: '1',
      limit: '50',
    });
    // The CSV export carries the same filters.
    const csv = screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')!;
    expect(csv.startsWith('/api/transactions/export.csv?')).toBe(true);
    expect(Object.fromEntries(new URL(csv, 'http://localhost').searchParams)).toMatchObject({ source: kraken.id, asset: 'ETH', kind: 'income', q: '0xabc', currency: 'CHF', swissDays: '1' });

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(lastQuery(calls).get('source')).toBeNull());
    expect(lastQuery(calls).get('q')).toBeNull();
    expect(lastQuery(calls).get('swissDays')).toBeNull();
  });

  it('pages with Next and Previous', async () => {
    const calls = stubApi();
    await renderApp('/transactions');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(lastQuery(calls).get('offset')).toBe('50'));
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(lastQuery(calls).get('offset')).toBe('0'));
  });

  it('exports in USD when USD is shown', async () => {
    stubApi();
    await renderApp('/transactions?currency=USD');
    expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toContain('currency=USD');
    expect(document.querySelector('.entries .table-bar .muted')!.textContent).toBe(`1–50 of ${formatCount(listed.total)}, values in USD`);
  });

  it('saves an override (kind, CHF value, ignore) for one entry', async () => {
    const calls = stubApi();
    await renderApp('/transactions');
    fireEvent.click(lines()[0]!);
    await editorReady();
    const sheet = within(dialog());
    fireEvent.change(sheet.getByLabelText('Kind'), { target: { value: 'adjustment' } });
    fireEvent.change(sheet.getByLabelText('Value in CHF'), { target: { value: "1'250.50" } });
    fireEvent.click(sheet.getByLabelText(/Ignore this entry/));
    fireEvent.click(sheet.getByRole('button', { name: 'Save override' }));

    await waitFor(() => expect(callsOf(calls, 'setOverride')).toHaveLength(1));
    const [save] = callsOf(calls, 'setOverride');
    expect(save!.path).toBe(`/api/entries/${firstMain.entryId}/override`);
    expect(save!.body).toEqual({ kindOverride: 'adjustment', chfValueOverride: 1250.5, ignored: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Override saved. The numbers are recomputed.')).toBeTruthy();
  });

  it('refuses a CHF value that is not a number', async () => {
    const calls = stubApi();
    await renderApp('/transactions');
    fireEvent.click(lines()[0]!);
    await editorReady();
    fireEvent.change(within(dialog()).getByLabelText('Value in CHF'), { target: { value: '12,5x' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    expect(await within(dialog()).findByText(/Enter zero or more/)).toBeTruthy();
    expect(callsOf(calls, 'setOverride')).toHaveLength(0);
  });

  it('hides a stored CHF value in privacy mode and keeps it from being edited', async () => {
    stubEntries(customRows);
    setAmountsHidden(true);
    try {
      await renderApp(`/transactions?entry=${edited.entryId}`);
      await editorReady();
      const input = within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement;
      expect(input.value).toBe(MASK);
      expect(input.disabled).toBe(true);
    } finally {
      setAmountsHidden(false);
    }
  });

  it('names the currency of the value once, also in the mixed mode', async () => {
    for (const url of [`/transactions?entry=${edited.entryId}`, `/transactions?entry=${edited.entryId}&currency=MIXED`]) {
      stubEntries(customRows);
      const view = await renderApp(url);
      await editorReady();
      const value = within(dialog()).getByText('Value', { selector: 'dt' }).nextElementSibling!.textContent!;
      expect(value, url).toMatch(/^[\d'.]+ CHF$/);
      view.unmount();
    }
  });

  it('removes a stored override and starts the form with it', async () => {
    const calls = stubEntries(customRows);
    await renderApp(`/transactions?entry=${edited.entryId}`);
    await editorReady();
    const sheet = within(dialog());
    expect((sheet.getByLabelText('Kind') as HTMLSelectElement).value).toBe('adjustment');
    expect((sheet.getByLabelText('Value in CHF') as HTMLInputElement).value).toBe('100');
    fireEvent.click(sheet.getByRole('button', { name: 'Remove override' }));
    await waitFor(() => expect(callsOf(calls, 'deleteOverride').map((call) => call.path)).toEqual([`/api/entries/${edited.entryId}/override`]));
  });

  it('locks the CHF value while another leg of the group holds it', async () => {
    const legWithValue = entry({
      entryId: 'L1',
      groupId: 'g-l',
      kind: 'fee',
      originalKind: 'fee',
      symbol: 'EUR',
      amount: '-1.5',
      override: { entryId: 'L1', kindOverride: null, chfValueOverride: 1182.3, ignored: false },
    });
    stubEntries((call) => (call.name === 'transactions' ? { ...mock, rows: [legWithValue, otherLeg, givenLeg] } : undefined));
    // Each check waits for the editor's own lookup of the group legs: until it answers, the value is locked anyway.
    const view = await renderApp('/transactions?entry=L2');
    await editorReady();
    expect(within(dialog()).getByText(/The EUR fee leg already sets the group value to 1'182.30 CHF/)).toBeTruthy();
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled).toBe(true);
    view.unmount();

    // The leg that holds the value can still change it.
    const holder = await renderApp('/transactions?entry=L1');
    await editorReady();
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled).toBe(false);
    holder.unmount();

    // A deposit and a fee rebate in the same group are booked on their own by the engine: each keeps its own value.
    const deposit = entry({ entryId: 'L4', groupId: 'g-l', kind: 'deposit', originalKind: 'deposit', symbol: 'ETH' });
    const rebate = entry({ entryId: 'L5', groupId: 'g-l', kind: 'fee', originalKind: 'fee', symbol: 'EUR', amount: '0.5' });
    stubEntries((call) => (call.name === 'transactions' ? { ...mock, rows: [legWithValue, otherLeg, givenLeg, deposit, rebate] } : undefined));
    for (const id of ['L4', 'L5']) {
      const view = await renderApp(`/transactions?entry=${id}`);
      await editorReady();
      expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled, id).toBe(false);
      expect(within(dialog()).getByText(/Sets the value of this entry/)).toBeTruthy();
      view.unmount();
    }
  });

  it('finds legs of the group that the table does not show', async () => {
    const legWithValue = entry({ entryId: 'L1', groupId: 'g-l', kind: 'fee', originalKind: 'fee', symbol: 'EUR', amount: '-1.5', override: { entryId: 'L1', kindOverride: null, chfValueOverride: 5, ignored: false } });
    const calls = stubEntries((call) => {
      if (call.name !== 'transactions') return undefined;
      // The table is filtered to ETH; the editor asks for the whole account and day.
      const rows = call.query.get('account') ? [legWithValue, otherLeg, givenLeg] : [otherLeg];
      return { ...mock, total: rows.length, rows };
    });
    await renderApp('/transactions?asset=ETH&entry=L2');
    expect(await within(dialog()).findByText(/The EUR fee leg already sets the group value/)).toBeTruthy();
    const lookup = callsOf(calls, 'transactions').find((call) => call.query.get('account'))!;
    expect(Object.fromEntries(lookup.query)).toMatchObject({ account: base.accountId, from: base.time.slice(0, 10), to: base.time.slice(0, 10) });
  });

  it('pairs further deposits with a withdrawal that is already matched', async () => {
    const matched = entry({
      entryId: 'M1',
      groupId: 'g-m1',
      kind: 'transfer_out',
      originalKind: 'withdrawal',
      accountId: 'A',
      assetId: 'ETH',
      symbol: 'ETH',
      amount: '-2',
      time: '2026-11-01T10:00:00.000Z',
      // Its existing partner is D3 (kind transfer_in once matched).
      transfer: { otherEntryIds: ['D3'], state: 'confirmed' },
    });
    const deposit = entry({ entryId: 'P1', groupId: 'g-p1', kind: 'deposit', accountId: 'C', assetId: 'ETH', symbol: 'ETH', amount: '3', time: '2026-11-01T11:00:00.000Z' });
    const calls = stubEntries((call) => {
      if (call.name !== 'transactions') return undefined;
      if (call.query.get('from') && !call.query.get('account')) return pairAnswer(call);
      return { ...mock, rows: [matched, deposit] };
    });
    const view = await renderApp('/transactions?entry=M1');
    // The matched withdrawal can take D1 as a further deposit; matched, same-account, late and ignored ones do not fit.
    expect(within(dialog()).getByText(/If this withdrawal also paid another of your deposits/)).toBeTruthy();
    const further = await within(dialog()).findAllByRole('radio');
    expect(further).toHaveLength(1);
    fireEvent.click(further[0]!);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Pair as transfer' }));
    await waitFor(() => expect(callsOf(calls, 'setTransferGroup').map((call) => call.body)).toEqual([{ outEntryIds: ['M1'], inEntryId: 'D1', state: 'confirmed' }]));
    view.unmount();

    // A deposit finds the matched withdrawal X1; it may pick several withdrawals (one account paid it in parts).
    await renderApp('/transactions?entry=P1');
    expect(within(dialog()).getByText(/If several withdrawals of one account paid it together, pick all of them/)).toBeTruthy();
    // The list loads after the sheet opens; the other checkbox of the sheet is "Ignore" in the override form.
    const options = await waitFor(() => {
      const boxes = within(dialog()).getAllByRole('checkbox').filter((box) => box.closest('.pair-options'));
      expect(boxes).toHaveLength(1);
      return boxes;
    });
    const rest = /This withdrawal is less than the deposit\. The rest counts as a deposit from\s+outside\./;
    expect(within(dialog()).queryByText(rest)).toBeNull();
    fireEvent.click(options[0]!);
    // X1 sent 2 of the 3 that arrived: said before saving.
    expect(within(dialog()).getByText(rest)).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Pair as transfer' }));
    await waitFor(() => expect(callsOf(calls, 'setTransferGroup')).toHaveLength(2));
    expect(callsOf(calls, 'setTransferGroup')[1]!.body).toEqual({ outEntryIds: ['X1'], inEntryId: 'P1', state: 'confirmed' });
    // The deposit side asks for unmatched and for matched withdrawals.
    const kinds = callsOf(calls, 'transactions')
      .filter((call) => call.query.get('from') && !call.query.get('account'))
      .map((call) => call.query.get('kind'));
    expect(kinds).toEqual(expect.arrayContaining(['withdrawal', 'transfer_out']));
  });

  it('waits for the other legs before the CHF value can be set or saved', async () => {
    let release = () => {};
    const legWithValue = entry({ entryId: 'L1', groupId: 'g-l', kind: 'fee', originalKind: 'fee', symbol: 'EUR', amount: '-1.5', override: { entryId: 'L1', kindOverride: null, chfValueOverride: 900, ignored: false } });
    const calls = stubEntries(async (call) => {
      if (call.name !== 'transactions') return undefined;
      if (!call.query.get('account')) return { ...mock, rows: [otherLeg] };
      await new Promise<void>((resolve) => (release = resolve));
      return { ...mock, rows: [legWithValue, otherLeg, givenLeg] };
    });
    await renderApp('/transactions?asset=ETH&entry=L2');
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled).toBe(true);
    expect((within(dialog()).getByRole('button', { name: 'Save override' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await within(dialog()).findByText(/The EUR fee leg already sets the group value/);
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(within(dialog()).getByLabelText('Kind'), { target: { value: 'adjustment' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(callsOf(calls, 'setOverride').map((call) => call.body)).toEqual([{ kindOverride: 'adjustment', chfValueOverride: null, ignored: false }]));
  });

  it('keeps the stored CHF value when the other legs cannot be checked', async () => {
    const own = entry({ entryId: 'V1', groupId: 'g-v', override: { entryId: 'V1', kindOverride: null, chfValueOverride: 50, ignored: false } });
    const calls = stubEntries((call) => {
      if (call.name !== 'transactions') return undefined;
      if (call.query.get('account')) return Response.json({ error: 'x', message: 'Busy' }, { status: 503 });
      return { ...mock, rows: [own] };
    });
    await renderApp('/transactions?entry=V1');
    expect(await within(dialog()).findByText(/could not be checked \(Busy\), so the CHF value stays as it is/)).toBeTruthy();
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(within(dialog()).getByLabelText(/Ignore this entry/));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(callsOf(calls, 'setOverride').map((call) => call.body)).toEqual([{ kindOverride: null, chfValueOverride: 50, ignored: true }]));
  });

  it('does not lock the CHF value for an ignored leg', async () => {
    const ignoredLeg = entry({ entryId: 'L1', groupId: 'g-l', kind: 'fee', originalKind: 'fee', symbol: 'EUR', amount: '-1.5', override: { entryId: 'L1', kindOverride: null, chfValueOverride: 5, ignored: true } });
    stubEntries((call) => (call.name === 'transactions' ? { ...mock, rows: [ignoredLeg, otherLeg, givenLeg] } : undefined));
    await renderApp('/transactions?entry=L2');
    await editorReady();
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).disabled).toBe(false);
  });

  it('keeps a stored tiny CHF value valid when the form is saved again', async () => {
    const tiny = entry({ entryId: 'S1', groupId: 'g-s', override: { entryId: 'S1', kindOverride: null, chfValueOverride: 0.0000001, ignored: false } });
    const calls = stubEntries((call) => (call.name === 'transactions' ? { ...mock, rows: [tiny] } : undefined));
    await renderApp('/transactions?entry=S1');
    await editorReady();
    expect((within(dialog()).getByLabelText('Value in CHF') as HTMLInputElement).value).toBe('0.0000001');
    fireEvent.change(within(dialog()).getByLabelText('Kind'), { target: { value: 'income' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(callsOf(calls, 'setOverride').map((call) => call.body)).toEqual([{ kindOverride: 'income', chfValueOverride: 0.0000001, ignored: false }]));
  });

  it('applies the search with Enter', async () => {
    const calls = stubApi();
    await renderApp('/transactions');
    const search = screen.getByLabelText('Search');
    fireEvent.change(search, { target: { value: 'kraken' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(lastQuery(calls).get('q')).toBe('kraken'));
  });

  it('closes only its own editor when a save finishes late', async () => {
    let finish = () => {};
    const calls = stubApi((call) =>
      call.name === 'setOverride' ? new Promise<undefined>((resolve) => (finish = () => resolve(undefined))) : undefined,
    );
    await renderApp('/transactions');
    const [first, second] = lines();
    fireEvent.click(first!);
    await editorReady();
    fireEvent.change(within(dialog()).getByLabelText('Kind'), { target: { value: 'adjustment' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(callsOf(calls, 'setOverride')).toHaveLength(1));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
    fireEvent.click(second!);
    const title = dialog().querySelector('h2')!.textContent;
    finish();
    expect(await screen.findByText('Override saved. The numbers are recomputed.')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dialog().querySelector('h2')!.textContent).toBe(title);
  });

  it('does not bring the user back when a save finishes after leaving the page', async () => {
    let finish = () => {};
    const calls = stubApi((call) =>
      call.name === 'setOverride' ? new Promise<undefined>((resolve) => (finish = () => resolve(undefined))) : undefined,
    );
    await renderApp('/transactions');
    fireEvent.click(lines()[0]!);
    await editorReady();
    fireEvent.change(within(dialog()).getByLabelText('Kind'), { target: { value: 'adjustment' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(callsOf(calls, 'setOverride')).toHaveLength(1));
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings', level: 1 });
    finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings');
  });

  it('offers no manual pairing for an ignored entry', async () => {
    const ignoredWithdrawal = { ...withdrawal, override: { entryId: 'W1', kindOverride: null, chfValueOverride: null, ignored: true } };
    stubEntries((call) => (call.name === 'transactions' ? { ...mock, rows: [ignoredWithdrawal] } : undefined));
    await renderApp('/transactions?entry=W1');
    expect(within(dialog()).queryByText('Pair as transfer')).toBeNull();
  });

  it('removes the override when everything is set back to automatic', async () => {
    const calls = stubEntries(customRows);
    await renderApp(`/transactions?entry=${edited.entryId}`);
    await editorReady();
    const sheet = within(dialog());
    fireEvent.change(sheet.getByLabelText('Kind'), { target: { value: '' } });
    fireEvent.change(sheet.getByLabelText('Value in CHF'), { target: { value: '' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(callsOf(calls, 'deleteOverride')).toHaveLength(1));
    expect(callsOf(calls, 'setOverride')).toHaveLength(0);
  });

  it('stores nothing when an entry without override is saved unchanged', async () => {
    const calls = stubApi();
    await renderApp(`/transactions?entry=${firstMain.entryId}`);
    await editorReady();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsOf(calls, 'setOverride')).toHaveLength(0);
    expect(callsOf(calls, 'deleteOverride')).toHaveLength(0);
  });

  it('offers the way back from a page past the end', async () => {
    const calls = stubEntries((call) => (call.name === 'transactions' ? { ...mock, total: 30, offset: 100, rows: [] } : undefined));
    await renderApp('/transactions?offset=100');
    expect(screen.getByText('No transactions on this page (30 in total), values in CHF')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(lastQuery(calls).get('offset')).toBe('0'));
  });

  it('sorts every booking of a shop under the picked category, and back', async () => {
    const spent = entry({ entryId: 'C1', groupId: 'g-c1', kind: 'withdrawal', originalKind: 'withdrawal', symbol: 'CHF', amount: '-8', category: 'food', party: { name: 'Musterbar', by: 'card' } });
    const calls = stubEntries((call) => (call.name === 'transactions' ? { ...mock, rows: [spent] } : call.name === 'setCategory' ? { ok: true } : undefined));
    for (const [picked, sent] of [['leisure', 'leisure'], ['own', 'own'], ['__auto', null]] as const) {
      const view = await renderApp('/transactions?entry=C1');
      const select = within(dialog()).getByLabelText<HTMLSelectElement>('Category');
      await waitFor(() => expect(select.disabled).toBe(false));
      expect(select.value).toBe('food');
      fireEvent.change(select, { target: { value: picked } });
      await waitFor(() => expect(callsOf(calls, 'setCategory').at(-1)?.body).toEqual({ category: sent }));
      view.unmount();
    }
  });

  it('says so when the transfer review cannot be loaded', async () => {
    stubApi((call) => (call.name === 'transferReview' ? Response.json({ error: 'x', message: 'Engine busy' }, { status: 503 }) : undefined));
    await renderApp('/transactions');
    expect(screen.getByText('Transfer review could not be loaded: Engine busy')).toBeTruthy();
  });

  it('confirms, rejects and undoes transfer decisions in the review', async () => {
    const calls = stubApi();
    await renderApp('/transactions');
    const candidate = review.candidates[0]!;
    const [first, second] = candidate.options;
    fireEvent.click(screen.getByRole('button', { name: `Confirm transfer to ${first!.accountName}` }));
    await waitFor(() => expect(callsOf(calls, 'setTransferLink')).toHaveLength(1));
    fireEvent.click(await enabledButton(`Reject transfer to ${second!.accountName}`));
    await waitFor(() => expect(callsOf(calls, 'setTransferLink')).toHaveLength(2));
    expect(callsOf(calls, 'setTransferLink').map((call) => call.body)).toEqual([
      { outEntryId: candidate.out.entryId, inEntryId: first!.entryId, state: 'confirmed' },
      { outEntryId: candidate.out.entryId, inEntryId: second!.entryId, state: 'rejected' },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Show your 1 decision' }));
    fireEvent.click(await enabledButton(/^Undo decision/));
    const link = review.links[0]!.link;
    await waitFor(() => expect(callsOf(calls, 'deleteTransferLink').map((call) => call.path)).toEqual([`/api/transfers/links/${link.outEntryId}/${link.inEntryId}`]));
    // Every decision reloads the review.
    await waitFor(() => expect(callsOf(calls, 'transferReview').length).toBeGreaterThanOrEqual(4));
  });

  it('confirms or rejects several withdrawals that paid one deposit together in one step', async () => {
    const out = review.candidates[0]!.out;
    const deposit = review.candidates[0]!.options[0]!;
    const second = { ...out, entryId: 'G2', amount: '-0.5' };
    const grouped = { ...review, candidates: [{ out, options: [deposit], group: [out, second] }, { out: { ...out, entryId: 'S1' }, options: [deposit], group: null }] };
    const calls = stubApi((call) => (call.name === 'transferReview' ? grouped : undefined));
    await renderApp('/transactions');
    expect(screen.getByText(`These 2 withdrawals of ${deposit.symbol} from ${out.accountName} add up to this deposit. Confirm them as one transfer if they paid it together.`)).toBeTruthy();
    // One deposit: no "matches 1 deposits".
    expect(screen.getByText(`This withdrawal of ${out.symbol} may have gone to this deposit. Confirm it if it did.`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Confirm 2 withdrawals as one transfer to ${deposit.accountName}` }));
    await waitFor(() => expect(callsOf(calls, 'setTransferGroup').map((call) => call.body)).toEqual([{ outEntryIds: [out.entryId, 'G2'], inEntryId: deposit.entryId, state: 'confirmed' }]));
    fireEvent.click(await enabledButton(`Reject 2 withdrawals as one transfer to ${deposit.accountName}`));
    await waitFor(() => expect(callsOf(calls, 'setTransferGroup')).toHaveLength(2));
    expect(callsOf(calls, 'setTransferGroup')[1]!.body).toMatchObject({ state: 'rejected' });
  });

  it('sends a withdrawal smaller than its deposit to the deposit instead of confirming it alone', async () => {
    const out = review.candidates[0]!.out;
    const deposit = review.candidates[0]!.options[0]!;
    const part = { ...out, entryId: 'P2', amount: (Number(deposit.amount) / -4).toFixed(8) };
    const calls = stubApi((call) => (call.name === 'transferReview' ? { ...review, candidates: [{ out: part, options: [deposit], group: null }] } : undefined));
    await renderApp('/transactions');
    expect(screen.getByText(`This withdrawal of ${out.symbol} is smaller than the deposit. Open the deposit and pick every withdrawal that paid it.`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: `Confirm transfer to ${deposit.accountName}` })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `Open the deposit in ${deposit.accountName}` }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(callsOf(calls, 'setTransferLink')).toHaveLength(0);
  });

  it('pairs a withdrawal by hand with a deposit of another account', async () => {
    const calls = stubEntries(customRows);
    await renderApp(`/transactions?entry=${withdrawal.entryId}`);
    const sheet = within(dialog());
    const options = await sheet.findAllByRole('radio');
    // Same account, already matched, other asset, too late and ignored are left out.
    expect(options).toHaveLength(1);
    const lookup = callsOf(calls, 'transactions').find((call) => call.query.get('from') && !call.query.get('account'))!;
    // One day before the withdrawal covers clock skew between sources.
    expect(Object.fromEntries(lookup.query)).toMatchObject({ asset: 'ETH', kind: 'deposit', from: '2026-10-31', to: '2026-12-01' });

    fireEvent.click(options[0]!);
    fireEvent.click(sheet.getByRole('button', { name: 'Pair as transfer' }));
    await waitFor(() => expect(callsOf(calls, 'setTransferGroup').map((call) => call.body)).toEqual([{ outEntryIds: ['W1'], inEntryId: 'D1', state: 'confirmed' }]));
  });

  it('unlinks a confirmed transfer and rejects an automatic one', async () => {
    const calls = stubEntries(customRows);
    const view = await renderApp(`/transactions?entry=${linked.entryId}`);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(callsOf(calls, 'deleteTransferLink').map((call) => call.path)).toEqual(['/api/transfers/links/T1/T2']));
    view.unmount();

    await renderApp(`/transactions?entry=${autoLinked.entryId}`);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Not a transfer' }));
    // U1 is the incoming side, so U0 is the out entry.
    await waitFor(() => expect(callsOf(calls, 'setTransferLink').map((call) => call.body)).toEqual([{ outEntryId: 'U0', inEntryId: 'U1', state: 'rejected' }]));
  });

  it('keeps Tab inside the editor, closes it with Escape and gives focus back', async () => {
    stubApi();
    await renderApp('/transactions');
    const edit = lines()[0]!;
    edit.focus();
    fireEvent.click(edit);
    const buttons = within(dialog()).getAllByRole('button');
    buttons.at(-1)!.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(buttons.at(-1));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(edit);
  });

  it('folds the filters into a sheet at phone width', async () => {
    stubPhoneWidth();
    const calls = stubApi();
    await renderApp('/transactions?asset=ETH');
    expect(screen.queryByLabelText('Source')).toBeNull();
    expect(lines().length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Filters (1)' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Filters' }));
    for (const label of ['Source', 'Account', 'Asset', 'Kind', 'From', 'To', 'Search']) expect(sheet.getByLabelText(label)).toBeTruthy();
    expect((sheet.getByLabelText('Asset') as HTMLSelectElement).value).toBe('ETH');
    fireEvent.change(sheet.getByLabelText('Kind'), { target: { value: 'income' } });
    await waitFor(() => expect(lastQuery(calls).get('kind')).toBe('income'));
    expect(lastQuery(calls).get('asset')).toBe('ETH');
    const { total } = listed;
    // The label counts the lines of the new answer, which can render after the request went out.
    fireEvent.click(await sheet.findByRole('button', { name: `Show ${formatCount(total)}` }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters (2)' })).toBeTruthy();
  });
});

describe('transactions helpers', () => {
  it('parses CHF values', () => {
    expect(parseChfValue('')).toBeNull();
    expect(parseChfValue('9'.repeat(400))).toBeUndefined();
    expect(chfValueText(0.0000001)).toBe('0.0000001');
    expect(parseChfValue(chfValueText(1e-21))).toBe(1e-21);
    expect(chfValueText(1250.5)).toBe('1250.5');
    expect(chfValueText(null)).toBe('');
    expect(parseChfValue(" 1'250.50 ")).toBe(1250.5);
    expect(parseChfValue('-5')).toBeUndefined();
    expect(parseChfValue('1,5')).toBeUndefined();
  });

  it('describes time offsets', () => {
    expect(timeOffset('2026-01-01T10:00:00Z', '2026-01-01T10:30:00Z')).toBe('30 min later');
    expect(timeOffset('2026-01-01T10:00:00Z', '2026-01-01T07:00:00Z')).toBe('3 h before');
    expect(timeOffset('2026-01-01T10:00:00Z', '2026-01-04T10:00:00Z')).toBe('3 days later');
    expect(timeOffset('2026-01-01T10:00:00Z', '2026-01-01T10:00:00Z')).toBe('same time');
  });

  it('reads only known filters and kinds from the URL', () => {
    const filters = readFilters(new URLSearchParams('kind=bogus&asset=BTC&offset=50&entry=x'));
    expect(filters).toEqual({ asset: 'BTC' });
    expect(filterQuery({ kind: 'fee', q: 'x' })).toEqual({ kind: 'fee', q: 'x' });
  });
});
