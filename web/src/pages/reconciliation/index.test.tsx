import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ReconciliationRow } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { renderApp, stubApi } from '../../components/testing';
import { driftShare } from './index';

const rows = mockResponse('reconciliation').rows;
const drift = rows.find((row) => row.status === 'drift')!;

const heading = () => document.querySelector('.recon-verdict')!.textContent;

/** The account card with this heading. */
function accountCard(name: string): HTMLElement {
  return screen.getByRole('heading', { name, level: 2 }).closest('section')!;
}

/** The list row of an asset in an account card. */
function assetRow(card: HTMLElement, symbol: string): HTMLElement {
  return within(card).getByText(symbol, { selector: '.list-row-main b' }).closest('.list-row')!;
}

describe('reconciliation page', () => {
  it('counts the balances and lists the drift first, linked to its entries', async () => {
    stubApi();
    await renderApp('/reconciliation');
    expect(heading()).toBe(`1 of ${rows.length} balances is off`);

    const attention = screen.getByRole('heading', { name: 'Needs attention' }).closest('section')!;
    const links = within(attention).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toContain(`${drift.accountName}, ${drift.symbol}`);
    expect(links[0]!.textContent).toContain(`Show ${drift.symbol} entries`);
    expect(links[0]!.textContent).toContain('(1.19% off)');
    expect(links[0]!.getAttribute('href')).toBe(`/transactions?account=${drift.accountId}&asset=${drift.assetId}`);
    // The attention card comes before the account cards.
    const firstAccount = accountCard(drift.accountName);
    expect(attention.compareDocumentPosition(firstAccount) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says all match when no balance is off', async () => {
    stubApi((call) => (call.name === 'reconciliation' ? { rows: rows.filter((row) => row.status !== 'drift') } : undefined));
    await renderApp('/reconciliation');
    expect(heading()).toBe(`All ${rows.length - 1} compared balances match`);
    expect(screen.queryByRole('heading', { name: 'Needs attention' })).toBeNull();
  });

  it('shows one card per account with computed, reported and difference', async () => {
    stubApi();
    await renderApp('/reconciliation');
    const accounts = new Set(rows.map((row) => row.accountName));
    for (const name of accounts) expect(accountCard(name)).toBeTruthy();
    const card = accountCard(drift.accountName);
    expect(within(card).getAllByRole('listitem')).toHaveLength(rows.filter((row) => row.accountId === drift.accountId).length);
    const row = assetRow(card, drift.symbol);
    expect(row.textContent).toContain('Off');
    expect(row.textContent).toContain('654.75890267');
    expect(row.textContent).toContain('Reported 662.6160095');
    expect(row.textContent).toContain('+7.85710683 (1.19%)');
    // A matching row shows status and both balances, but no difference.
    const match = assetRow(card, 'BTC');
    expect(match.textContent).toContain('Matches');
    expect(match.textContent).toContain('0.17305819');
    expect(match.textContent).toContain('Reported 0.17305819');
    expect(match.textContent).not.toContain('(');
  });

  it('marks balances the source cannot report as not reported', async () => {
    const unavailable: ReconciliationRow = { ...rows[0]!, assetId: 'X', symbol: 'XYZ', reported: null, difference: null, status: 'unavailable', snapshotTime: null, note: 'The bank does not send it.' };
    stubApi((call) => (call.name === 'reconciliation' ? { rows: [...rows, unavailable] } : undefined));
    await renderApp('/reconciliation');
    const row = assetRow(accountCard(unavailable.accountName), 'XYZ');
    expect(within(row).getAllByText('Not reported')).toHaveLength(1);
    // Why, behind the "i".
    fireEvent.click(within(row).getByRole('button', { name: 'Explanation' }));
    expect(screen.getByRole('tooltip').textContent).toBe('The bank does not send it.');
    expect(row.textContent).not.toContain('Reported ');
    expect(heading()).toBe(`1 of ${rows.length} balances is off`);
  });

  it('does not claim a match when no balance could be compared', async () => {
    const unavailable: ReconciliationRow = { ...rows[0]!, reported: null, difference: null, status: 'unavailable', snapshotTime: null };
    stubApi((call) => (call.name === 'reconciliation' ? { rows: [unavailable] } : undefined));
    await renderApp('/reconciliation');
    expect(heading()).toBe('Nothing to compare yet');
    expect(screen.queryByText(/match/i)).toBeNull();
  });

  it('computes the drift share against the reported balance', () => {
    expect(driftShare({ ...drift, reported: '200', difference: '2' })).toBe(0.01);
    expect(driftShare({ ...drift, reported: '0', difference: '2' })).toBeNull();
    expect(driftShare({ ...drift, reported: null, difference: null })).toBeNull();
  });
});
