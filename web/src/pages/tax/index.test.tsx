import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaxStatusResponse } from '@wealthview/shared';
import { setAmountsHidden } from '../../components/privacy';
import { advanceUntilCalls, callsOf, enabledButton, renderApp, stubApi, TAX_PERSON, taxStatus } from '../../components/testing';

const group = (title: string) => screen.getByRole('heading', { name: title }).closest('section')!;
/** The page asks again after 3 s: this clock is moved on by the test, and a wait longer than 10 s fails it. */
const fakeClock = () => vi.useFakeTimers({ shouldAdvanceTime: true });

afterEach(() => vi.useRealTimers());

describe('taxes page', () => {
  it('shows the Kursliste status, what to check and the downloads of the year', async () => {
    const calls = stubApi((call) => (call.name === 'taxStatus' ? taxStatus() : undefined));
    await renderApp('/tax?year=2025');
    expect(callsOf(calls, 'taxStatus')[0]!.path).toBe('/api/tax/2025');
    const list = group('ESTV-Kursliste 2025');
    expect(within(list).getByText('Geladen')).toBeTruthy();
    expect(list.textContent).toContain('82 Kryptowährungen und 166 Devisen, von der ESTV am');
    expect(within(list).getByRole('button', { name: 'Erneut laden' })).toBeTruthy();

    expect(group('Vor dem Einreichen prüfen').textContent).toContain('ARB: Nicht in der Kursliste.');

    const downloads = group('Steuerauszug Kryptowährungen');
    expect(downloads.textContent).toContain('2 mit der Kursliste bewertet, 1 mit dem Marktkurs vom 31. Dezember, 1 ohne Kurs mit dem Kaufpreis.');
    fireEvent.click(within(downloads).getAllByRole('button', { name: 'Explanation' })[0]!);
    expect(screen.getByRole('tooltip').textContent).toContain('157 Buchungen im Jahr 2025: Kraken 145, OneKey 12.');
    const pdf = within(downloads).getByRole('link', { name: 'PDF herunterladen' });
    expect(pdf.getAttribute('href')).toBe('/api/tax/2025/report.pdf');
    expect(pdf.getAttribute('download')).toBe('Steuerauszug_Krypto_2025.pdf');
    const csv = within(downloads).getByRole('link', { name: 'CSV herunterladen' });
    expect(csv.getAttribute('href')).toBe('/api/tax/2025/transactions.csv');
    expect(csv.getAttribute('download')).toBe('Transaktionen_Krypto_2025.csv');
  });

  it('lists funds, shares and accounts apart from the coins, and only what there is', async () => {
    const security = { name: 'Some World ETF', isin: 'XX0000000003', accountName: 'Depot', units: '12', value: 1254, source: 'kursliste' as const, income: 12, received: 7.8, withheld: true, estimated: false };
    const bank = {
      securities: [security, { ...security, name: 'New Fund', isin: 'XX0000000004', value: 150, source: 'market' as const, income: null, received: 7.5, withheld: false }],
      accounts: [{ name: 'Verrechnungskonto', sourceName: 'Broker', currency: 'EUR', balance: '20', value: 18.6, interest: 0, bonus: 0, estimated: true }, { name: 'Revolut', sourceName: 'Revolut', currency: 'CHF', balance: '50', value: 50, interest: 0, bonus: 80, estimated: false }],
      reload: true,
    };
    stubApi((call) => (call.name === 'taxStatus' ? taxStatus({ bank, matched: [], missing: [], providers: [], openPoints: [] }) : undefined));
    await renderApp('/tax?year=2025');
    const list = group('Fonds, Aktien und Konten 2025');
    expect(list.textContent).toContain('Alles bei Banken und Brokern per 31. Dezember, in CHF. Ohne Kryptowährungen. Die Kursliste oben erneut laden');
    expect(within(list).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['Some World ETFXX0000000003, Depot', '12', "1'254.00", '12.00Spalte A, 35 % zurück'],
      ['New FundXX0000000004, Depot', '12', '150.00Marktkurs', '7.50 ausbezahlt'],
      ['VerrechnungskontoBroker', '20.00 EUR', '18.60geschätzt', ''],
      ['RevolutRevolut', '', '50.00', 'Prämie 80.00, kein Zins'],
    ]);
    // No coins that year: no Steuerauszug to make.
    expect(screen.queryByRole('link', { name: 'PDF herunterladen' })).toBeNull();
    act(() => setAmountsHidden(true));
    expect(group('Fonds, Aktien und Konten 2025').textContent).not.toContain("1'254.00");
  });

  it('loads the status again with everything else, and keeps what is typed meanwhile and after a failed try', async () => {
    const calls = stubApi((call) => (call.name === 'taxStatus' ? taxStatus() : undefined));
    await renderApp('/tax?year=2025');
    const field = () => within(group('Steuerpflichtige Person')).getByLabelText('AHV-Nr. oder Steuer-Nr. (freiwillig)');
    fireEvent.change(field(), { target: { value: '756.1' } });
    const asked = callsOf(calls, 'taxStatus').length;
    act(() => void window.dispatchEvent(new Event('online')));
    expect(field()).toHaveProperty('value', '756.1');
    await vi.waitFor(() => expect(callsOf(calls, 'taxStatus')).toHaveLength(asked + 1));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 502 })));
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(field()).toHaveProperty('value', '756.1');
  });

  it('saves the taxpayer details and hides them in privacy mode', async () => {
    const calls = stubApi((call) => {
      if (call.name === 'taxStatus') return taxStatus();
      if (call.name === 'updateTaxPerson') return call.body;
      return undefined;
    });
    await renderApp('/tax?year=2025');
    const form = group('Steuerpflichtige Person');
    expect(within(form).getByLabelText('Name')).toHaveProperty('value', 'Muster');
    fireEvent.change(within(form).getByLabelText('AHV-Nr. oder Steuer-Nr. (freiwillig)'), { target: { value: '756.0000.0000.02' } });
    fireEvent.click(await enabledButton('Speichern'));
    await vi.waitFor(() => expect(callsOf(calls, 'updateTaxPerson')).toHaveLength(1));
    expect(callsOf(calls, 'updateTaxPerson')[0]!.body).toEqual({ ...TAX_PERSON, taxId: '756.0000.0000.02' });

    act(() => setAmountsHidden(true));
    expect(within(group('Steuerpflichtige Person')).queryByRole('textbox')).toBeNull();
    expect(group('Steuerpflichtige Person').textContent).not.toContain('Muster');
  });

  it('loads the Kursliste from ESTV and asks again while the server fetches it', async () => {
    fakeClock();
    let state: TaxStatusResponse['kursliste']['state'] = 'missing';
    const calls = stubApi((call) => {
      if (call.name === 'fetchKursliste') state = 'loading';
      if (call.name === 'taxStatus' || call.name === 'fetchKursliste') {
        const answer = taxStatus({ state });
        // The second status question finds the fetch done.
        if (state === 'loading' && callsOf(calls, 'taxStatus').length > 2) state = 'loaded';
        return answer;
      }
      return undefined;
    });
    await renderApp('/tax?year=2025');
    expect(group('ESTV-Kursliste 2025').textContent).toContain('Noch nicht geladen');
    fireEvent.click(await enabledButton('ESTV-Kursliste laden'));
    expect(await screen.findByText('Wird von der ESTV geladen')).toBeTruthy();
    expect(callsOf(calls, 'fetchKursliste')).toHaveLength(1);
    // The page load, the one right after the click, and two on the clock: the last one finds the fetch done.
    expect(await advanceUntilCalls(calls, 'taxStatus', 4)).toBeLessThan(10_000);
    expect(await screen.findByText('Geladen')).toBeTruthy();
  });

  it('keeps the status and goes on asking when one question fails while the server fetches the Kursliste', async () => {
    fakeClock();
    let asked = 0;
    const calls = stubApi((call) => {
      if (call.name !== 'taxStatus') return undefined;
      asked += 1;
      return asked === 2 ? Response.json({ error: 'x', message: 'Bad gateway' }, { status: 502 }) : taxStatus({ state: asked < 4 ? 'loading' : 'loaded' });
    });
    await renderApp('/tax?year=2025');
    expect(group('ESTV-Kursliste 2025').textContent).toContain('Wird von der ESTV geladen');
    expect(await advanceUntilCalls(calls, 'taxStatus', 2)).toBeLessThan(10_000);
    expect(await screen.findByText('Bad gateway', { exact: false })).toBeTruthy();
    expect(group('ESTV-Kursliste 2025').textContent).toContain('Wird von der ESTV geladen');
    expect(await advanceUntilCalls(calls, 'taxStatus', 4)).toBeLessThan(10_000);
    expect(await screen.findByText('Geladen')).toBeTruthy();
  });

  it('never shows the old details again after they were saved, also when the next question fails', async () => {
    let saved = false;
    stubApi((call) => {
      if (call.name === 'updateTaxPerson') {
        saved = true;
        return call.body;
      }
      if (call.name !== 'taxStatus') return undefined;
      return saved ? Response.json({ error: 'x', message: 'Bad gateway' }, { status: 502 }) : taxStatus();
    });
    await renderApp('/tax?year=2025');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Neu' } });
    fireEvent.click(await enabledButton('Speichern'));
    await vi.waitFor(() => expect(saved).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByDisplayValue('Muster')).toBeNull();
  });

  it('offers no second fetch before the server has answered with the new state', async () => {
    let started = false;
    stubApi((call) => {
      if (call.name === 'fetchKursliste') started = true;
      if (call.name === 'fetchKursliste' || (call.name === 'taxStatus' && !started)) return taxStatus({ state: 'missing' });
      return call.name === 'taxStatus' ? new Promise(() => {}) : undefined;
    });
    await renderApp('/tax?year=2025');
    fireEvent.click(await enabledButton('ESTV-Kursliste laden'));
    await vi.waitFor(() => expect(started).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('button', { name: 'ESTV-Kursliste laden' })).toBeNull();
  });

  it('goes on asking when the first question after the start fails', async () => {
    fakeClock();
    let asked = 0;
    let started = false;
    const calls = stubApi((call) => {
      if (call.name === 'fetchKursliste') started = true;
      if (call.name === 'fetchKursliste') return taxStatus({ state: 'loading' });
      if (call.name !== 'taxStatus') return undefined;
      if (!started) return taxStatus({ state: 'missing' });
      asked += 1;
      return asked === 1 ? Response.json({ error: 'x', message: 'Bad gateway' }, { status: 502 }) : taxStatus();
    });
    await renderApp('/tax?year=2025');
    fireEvent.click(await enabledButton('ESTV-Kursliste laden'));
    // The click asks at once, not only after the 3 s.
    await vi.waitFor(() => expect(asked).toBe(1));
    expect(await screen.findByText('Wird von der ESTV geladen')).toBeTruthy();
    // The page load, the failed one right after the click, and one on the clock.
    expect(await advanceUntilCalls(calls, 'taxStatus', 3)).toBeLessThan(10_000);
    expect(await screen.findByText('Geladen')).toBeTruthy();
  });

  it('shows a refused year at once and does not ask again', async () => {
    fakeClock();
    let asked = 0;
    stubApi((call) => {
      if (call.name !== 'taxStatus') return undefined;
      asked += 1;
      return Response.json({ error: 'bad_request', message: 'Bitte ein Steuerjahr von 2026 bis 2024 wählen' }, { status: 400 });
    });
    await renderApp('/tax?year=1999');
    expect(await screen.findByText('Bitte ein Steuerjahr von 2026 bis 2024 wählen', { exact: false })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(asked).toBe(1);
  });

  it('stops asking when the year is refused while its Kursliste is fetched (its oldest source was removed)', async () => {
    fakeClock();
    let asked = 0;
    const calls = stubApi((call) => {
      if (call.name !== 'taxStatus') return undefined;
      asked += 1;
      return asked === 1 ? taxStatus({ state: 'loading' }) : Response.json({ error: 'bad_request', message: 'Bitte ein Steuerjahr wählen' }, { status: 400 });
    });
    await renderApp('/tax?year=2025');
    expect(await advanceUntilCalls(calls, 'taxStatus', 2)).toBeLessThan(10_000);
    expect(await screen.findByText('Bitte ein Steuerjahr wählen', { exact: false })).toBeTruthy();
    expect(screen.queryByText('Wird von der ESTV geladen')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(asked).toBe(2);
  });

  it('uploads a Kursliste zip as it is', async () => {
    const calls = stubApi((call) => (call.name === 'taxStatus' || call.name === 'uploadKursliste' ? taxStatus({ state: 'missing' }) : undefined));
    await renderApp('/tax?year=2025');
    const zip = new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'kursliste_2025.zip', { type: 'application/zip' });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[accept^=".zip"]')!, { target: { files: [zip] } });
    await vi.waitFor(() => expect(callsOf(calls, 'uploadKursliste')).toHaveLength(1));
    expect(callsOf(calls, 'uploadKursliste')[0]!.body).toBe(zip);
  });

  it('offers no document for a year that is not over', async () => {
    stubApi((call) => (call.name === 'taxStatus' ? taxStatus({ year: 2026, complete: false, state: 'missing', matched: [], missing: [], providers: [] }) : undefined));
    await renderApp('/tax?year=2026');
    expect(screen.getByText('Das Steuerjahr 2026 ist noch nicht abgeschlossen. Der Steuerauszug ist ab dem 1. Januar 2027 verfügbar.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'PDF herunterladen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ESTV-Kursliste laden' })).toBeNull();
    expect(group('ESTV-Kursliste 2026').textContent).toContain('Die ESTV veröffentlicht die Werte 2026 Anfang Januar 2027.');
  });
});
