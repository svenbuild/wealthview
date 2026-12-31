import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ManualEntryRequest, TransactionsResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { setAmountsHidden } from '../../components/privacy';
import { callsOf, enabledButton, renderApp, stubApi } from '../../components/testing';
import { formRequest } from './ManualEntrySheet';

const options = mockResponse('manualOptions');
const kraken = options.accounts.find((account) => account.name === 'Kraken')!;
const form = {
  localTime: '2025-03-01T10:00',
  kind: 'income' as const,
  account: kraken.id,
  newAccount: '',
  toAccount: '',
  newToAccount: '',
  asset: 'BTC',
  newSymbol: '',
  quantity: '0.5',
  chfValue: '',
  note: '',
};

describe('manual entry form', () => {
  it('builds the request, a new account and coin by name', () => {
    expect(formRequest(form)).toEqual({
      request: { localTime: '2025-03-01T10:00', kind: 'income', account: { id: kraken.id }, asset: { id: 'BTC' }, quantity: '0.5', chfValue: null, note: null },
    });
    const result = formRequest({ ...form, kind: 'transfer', account: '__new', newAccount: ' Paper ', toAccount: kraken.id, asset: '__new', newSymbol: 'pepe', chfValue: '12' });
    expect(result).toEqual({
      request: { localTime: '2025-03-01T10:00', kind: 'transfer', account: { newName: 'Paper' }, toAccount: { id: kraken.id }, asset: { newSymbol: 'PEPE' }, quantity: '0.5', chfValue: null, note: null },
    });
  });

  it('names the fields to fix', () => {
    expect(formRequest({ ...form, kind: 'buy' })).toEqual({ errors: { chfValue: 'Enter the CHF paid.' } });
    expect(formRequest({ ...form, account: '', quantity: '0', asset: '__new', newSymbol: 'x' })).toEqual({
      errors: { account: 'Pick an account.', quantity: 'A number above 0, e.g. 12.5', newSymbol: 'The ticker symbol, e.g. DOT (2 to 12 letters or digits).' },
    });
    expect(formRequest({ ...form, kind: 'transfer', toAccount: kraken.id })).toEqual({ errors: { toAccount: 'Pick another account than the one it leaves.' } });
  });
});

describe('manual entries on the Transactions page', () => {
  it('adds an entry from the sheet', async () => {
    const calls = stubApi((call) => (call.name === 'createManualEntry' ? { id: 'M1', request: call.body } : undefined));
    await renderApp('/transactions');
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
    await screen.findByLabelText('Date and time (Swiss time)');
    const sheet = within(screen.getByRole('dialog'));
    fireEvent.change(sheet.getByLabelText('Date and time (Swiss time)'), { target: { value: '1.3.2025' } });
    fireEvent.blur(sheet.getByLabelText('Date and time (Swiss time)'));
    fireEvent.change(sheet.getByLabelText('Time'), { target: { value: '10:00' } });
    fireEvent.change(sheet.getByLabelText('Account'), { target: { value: '__new' } });
    fireEvent.change(sheet.getByLabelText('Name of the new account'), { target: { value: 'Paper wallet' } });
    fireEvent.change(sheet.getByLabelText('Asset'), { target: { value: 'BTC' } });
    fireEvent.change(sheet.getByLabelText('Quantity'), { target: { value: '0.25' } });
    fireEvent.change(sheet.getByLabelText('Value in CHF'), { target: { value: "1'000.50" } });
    fireEvent.click(sheet.getByRole('button', { name: 'Add entry' }));
    await waitFor(() => expect(callsOf(calls, 'createManualEntry')).toHaveLength(1));
    expect(callsOf(calls, 'createManualEntry')[0]!.body).toEqual({
      localTime: '2025-03-01T10:00',
      kind: 'income',
      account: { newName: 'Paper wallet' },
      asset: { id: 'BTC' },
      quantity: '0.25',
      chfValue: 1000.5,
      note: null,
    } satisfies ManualEntryRequest);
    expect(await screen.findByText('Entry added. The numbers are recomputed.')).toBeTruthy();
  });

  it('does not bring the user back when a delete finishes after leaving the page', async () => {
    let finish = () => {};
    const calls = stubApi((call) => {
      if (call.name === 'manualEntry') return { id: 'M7', request: { localTime: '2025-03-01T10:00', kind: 'income', account: { id: kraken.id }, asset: { id: 'BTC' }, quantity: '0.5', chfValue: null, note: null } satisfies ManualEntryRequest };
      return call.name === 'deleteManualEntry' ? new Promise<undefined>((resolve) => (finish = () => resolve(undefined))) : undefined;
    });
    await renderApp('/transactions?manual=M7');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete entry' }));
    fireEvent.click(await enabledButton('Delete for good'));
    await waitFor(() => expect(callsOf(calls, 'deleteManualEntry')).toHaveLength(1));
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings', level: 1 });
    finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings');
  });

  it('locks the amounts in privacy mode', async () => {
    stubApi();
    setAmountsHidden(true);
    await renderApp('/transactions?add=entry');
    await screen.findByLabelText('Quantity');
    const sheet = within(screen.getByRole('dialog'));
    expect((sheet.getByLabelText('Quantity') as HTMLInputElement).disabled).toBe(true);
    expect((sheet.getByRole('button', { name: 'Add entry' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('marks a manual entry and opens its form', async () => {
    const list = mockResponse('transactions');
    const manual = { ...list.rows[0]!, entryId: 'E-M', groupId: 'manual:M7', origin: 'manual' as const, override: null, transfer: null };
    const stored: ManualEntryRequest = { localTime: '2025-03-01T10:00', kind: 'income', account: { id: kraken.id }, asset: { id: 'BTC' }, quantity: '0.5', chfValue: null, note: 'Gift' };
    const calls = stubApi((call) => {
      if (call.name === 'transactions') return { ...list, rows: [manual, list.rows[1]!] } satisfies TransactionsResponse;
      if (call.name === 'operations') return { ...mockResponse('operations'), operations: [manual, list.rows[1]!].map((row) => ({ time: row.time, rows: [row] })) };
      if (call.name === 'manualEntry') return { id: 'M7', request: stored };
      return undefined;
    });
    await renderApp('/transactions?entry=E-M');
    expect(within(document.querySelector<HTMLElement>('.entries')!).getAllByText('Manual')).toHaveLength(1);
    fireEvent.click(await screen.findByRole('button', { name: 'Change or delete entry' }));
    await waitFor(() => expect((screen.getByLabelText('Note') as HTMLInputElement).value).toBe('Gift'));
    expect(callsOf(calls, 'manualEntry').at(-1)!.path).toBe('/api/manual/M7');
  });
});
