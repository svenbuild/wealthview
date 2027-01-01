import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SourcesResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { POLL_MS } from '../../api/polling';
import { advanceUntilCalls, callsOf, openSourceDetails, renderApp, stubApi, type ApiCall } from '../../components/testing';

const sources = mockResponse('sources').sources;
const sourceOf = (kind: string) => sources.find((source) => source.kind === kind)!;
const [kraken, onekey, revolut] = [sourceOf('kraken'), sourceOf('onekey'), sourceOf('revolutx')];
const ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const dialog = () => within(screen.getByRole('dialog'));
/** The generated form of the open sheet. */
function byHand() {
  openSourceDetails();
  return within(document.querySelector<HTMLElement>('.source-details')!);
}

/** Text with no-break spaces as plain spaces ("1 h", "3 accounts" never split over two lines on the page). */
const plain = (element: Element) => element.textContent!.replace(/\u00a0/g, ' ');

/** The card of a source, by its name. */
function card(name: string): HTMLElement {
  return screen.getByText(name, { selector: '.source-title b' }).closest('li')!;
}

/** Info line, status line and counts of a source card. */
function cardText(name: string) {
  const item = card(name);
  return {
    info: plain(item.querySelector('.source-title small')!),
    status: plain(item.querySelector('.source-status')!),
    counts: plain(item.querySelector('.source-foot .muted')!),
  };
}

/** The mock sources, with one of them changed. */
function sourcesWith(id: string, change: Partial<SourcesResponse['sources'][number]>): SourcesResponse {
  return { sources: sources.map((source) => (source.id === id ? { ...source, ...change } : source)) };
}

/** Kraken with a stored key (the demo mocks have none). */
function withStoredKey(call: ApiCall): SourcesResponse | undefined {
  if (call.name !== 'sources') return undefined;
  return sourcesWith(kraken.id, { hasSecret: true, storedSecrets: ['apiKey', 'apiSecret'] });
}

describe('sources page', () => {
  it('lists every source with status, last error and entries', async () => {
    stubApi();
    await renderApp('/sources');
    const cards = within(document.querySelector<HTMLElement>('.source-list')!).getAllByRole('listitem');
    // By creation time, then name.
    expect(cards.map((item) => item.querySelector('.source-title b')!.textContent)).toEqual(['Kraken', 'OneKey', 'Revolut X']);
    expect(cardText('Kraken')).toEqual({ info: 'Syncs every 1 h', status: 'Synced 21 Nov 2026, 06:40', counts: '418 entries, 1 account' });
    expect(cardText('OneKey')).toEqual({ info: 'Hardware wallet, syncs every 6 h', status: 'Synced 21 Nov 2026, 01:00', counts: '22 entries, 3 accounts' });
    expect(cardText('Revolut X')).toEqual({
      info: 'Syncs every 1 h',
      status: `Last sync failed${revolut.lastError}. Last successful sync 20 Nov 2026, 06:25.`,
      counts: '255 entries, 1 account',
    });
    expect(within(card('Revolut X')).getByText('Last sync failed').className).toContain('status-problem');
    for (const name of ['Kraken', 'OneKey', 'Revolut X']) {
      expect(within(card(name)).getByRole('button', { name: `Sync now, ${name}` })).toBeTruthy();
      expect(within(card(name)).getByRole('button', { name: `Edit ${name}` })).toBeTruthy();
    }
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('names the kind of a renamed source and says when it waits, is off or misses history', async () => {
    stubApi((call) => {
      if (call.name !== 'sources') return undefined;
      return {
        sources: sources.map((source) => {
          if (source.id === kraken.id) return { ...source, name: 'Main exchange', accounts: source.accounts.map((account) => ({ ...account, backfillComplete: false })) };
          if (source.id === onekey.id) return { ...source, status: 'never', lastRunAt: null, lastOkAt: null, entriesCount: 0 };
          return { ...source, status: 'disabled', enabled: false, lastError: null };
        }),
      };
    });
    await renderApp('/sources');
    expect(cardText('Main exchange')).toEqual({ info: 'Kraken, syncs every 1 h', status: 'Synced 21 Nov 2026, 06:40', counts: '418 entries, 1 account, 1 with incomplete history' });
    expect(cardText('OneKey').status).toBe('Waiting for its first sync');
    expect(cardText('OneKey').counts).toBe('0 entries, 3 accounts');
    expect(cardText('Revolut X')).toMatchObject({ info: 'Automatic sync off', status: 'Automatic sync is off' });
  });

  it('shows a provider pause calmly, with the time of the next try and the last good sync', async () => {
    const message = 'The Bitcoin data service is rate-limiting requests.';
    stubApi((call) => (call.name === 'sources' ? sourcesWith(onekey.id, { status: 'waiting', lastError: message, nextTryAt: '2026-11-21T07:00:00.000Z' }) : undefined));
    await renderApp('/sources');
    expect(cardText('OneKey').status).toBe(
      `Waiting for the data service${message} WealthView will try again at 21 Nov 2026, 08:00. Last successful sync 21 Nov 2026, 01:00.`,
    );
    expect(within(card('OneKey')).getByText('Waiting for the data service').className).toContain('status-off');
  });

  it('builds the add form from the connector fields with empty, masked secret inputs', async () => {
    const calls = stubApi();
    await renderApp('/sources');
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
    const form = byHand();
    const apiKey = form.getByLabelText('API key') as HTMLInputElement;
    const secret = form.getByLabelText('Private key') as HTMLInputElement;
    expect(apiKey.type).toBe('password');
    expect(secret.type).toBe('password');
    expect(apiKey.value).toBe('');
    expect(form.getByText(/Read-only key: Funds/)).toBeTruthy();

    fireEvent.click(form.getByRole('button', { name: 'Add source' }));
    expect(form.getAllByText('Required.')).toHaveLength(2);
    expect(callsOf(calls, 'createSource')).toHaveLength(0);

    fireEvent.change(apiKey, { target: { value: 'public-key' } });
    fireEvent.change(secret, { target: { value: 'private-key' } });
    fireEvent.click(form.getByRole('button', { name: 'Add source' }));
    await waitFor(() => expect(callsOf(calls, 'createSource')).toHaveLength(1));
    expect(callsOf(calls, 'createSource')[0]!.body).toEqual({ kind: 'kraken', name: 'Kraken', config: {}, secrets: { apiKey: 'public-key', apiSecret: 'private-key' } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(/^Kraken added. Its first sync runs now/)).toBeTruthy();
  });

  it('offers all kinds with their logos', async () => {
    stubApi();
    await renderApp('/sources?add=kraken');
    const kinds = within(screen.getByRole('group', { name: 'Kind' })).getAllByRole('button');
    expect(kinds.map((button) => button.textContent)).toEqual(['Kraken', 'Revolut X', 'Hardware wallet', 'Revolut', 'Raiffeisen', 'Finanzen Invest', 'Manual entry']);
    // The banks and the broker have a line icon.
    expect(kinds.slice(0, 3).map((button) => button.querySelector('img')?.getAttribute('src') ?? '')).toEqual([
      expect.stringContaining('kraken'),
      expect.stringContaining('revolutx'),
      expect.stringContaining('onekey'),
    ]);
  });

  it('shows a text area for the Revolut X key', async () => {
    stubApi();
    await renderApp('/sources?add=revolutx');
    const pem = byHand().getByLabelText('Ed25519 private key (PEM)') as HTMLTextAreaElement;
    expect(pem.tagName).toBe('TEXTAREA');
    expect(pem.value).toBe('');
  });

  it('adds a OneKey wallet only with a valid public key, never a recovery phrase', async () => {
    const calls = stubApi();
    await renderApp('/sources?add=onekey');
    const form = byHand();
    expect((form.getByLabelText('Name') as HTMLInputElement).value).toBe('Hardware wallet');
    fireEvent.click(form.getByRole('button', { name: 'Add Bitcoin wallet' }));
    const xpub = form.getByLabelText('Extended public key');

    fireEvent.change(xpub, { target: { value: SEED } });
    fireEvent.click(form.getByRole('button', { name: 'Add source' }));
    expect(form.getByText(/looks like a recovery phrase/)).toBeTruthy();

    fireEvent.change(xpub, { target: { value: 'xpub-not-valid' } });
    fireEvent.click(form.getByRole('button', { name: 'Add source' }));
    expect(form.getByText('Not a valid extended public key.')).toBeTruthy();
    expect(callsOf(calls, 'createSource')).toHaveLength(0);

    fireEvent.change(xpub, { target: { value: ZPUB } });
    fireEvent.change(form.getByLabelText('Address type'), { target: { value: 'p2tr' } });
    fireEvent.click(form.getByRole('button', { name: 'Add EVM address' }));
    fireEvent.change(form.getByLabelText('Address'), { target: { value: '0x8ba1f109551bd432803012645ac136ddd64dba72' } });
    fireEvent.click(form.getByLabelText('Arbitrum'));
    fireEvent.click(form.getByRole('button', { name: 'Add source' }));
    await waitFor(() => expect(callsOf(calls, 'createSource')).toHaveLength(1));
    expect(callsOf(calls, 'createSource')[0]!.body).toEqual({
      kind: 'onekey',
      name: 'Hardware wallet',
      config: {
        btcWallets: [{ xpub: ZPUB, scriptType: 'p2tr' }],
        evmAddresses: [{ address: '0x8ba1f109551bd432803012645ac136ddd64dba72', chains: ['42161'] }],
      },
      secrets: {},
    });
  });

  it('refuses a recovery phrase as the source name', async () => {
    const calls = stubApi();
    await renderApp('/sources?add=onekey');
    byHand();
    fireEvent.change(dialog().getByLabelText('Name'), { target: { value: SEED } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add source' }));
    expect(dialog().getByText(/looks like a recovery phrase/)).toBeTruthy();
    expect(callsOf(calls, 'createSource')).toHaveLength(0);
  });

  it('clears field errors once the form changes', async () => {
    stubApi();
    await renderApp('/sources?add=onekey');
    byHand();
    fireEvent.click(dialog().getByRole('button', { name: 'Add Bitcoin wallet' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Add source' }));
    expect(dialog().getByText('Required.')).toBeTruthy();
    fireEvent.click(dialog().getByRole('button', { name: 'Remove Bitcoin wallet 1' }));
    expect(dialog().queryByText('Required.')).toBeNull();
    expect(dialog().queryByText('Please check the marked fields.')).toBeNull();
  });

  it('reloads the list every few seconds while a source syncs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const calls = stubApi((call) => (call.name === 'sources' ? sourcesWith(onekey.id, { status: 'syncing' }) : undefined));
      await renderApp('/sources');
      expect(within(card('OneKey')).getByText('Syncing')).toBeTruthy();
      expect(cardText('OneKey').status).toContain('Syncing now');
      expect(within(card('OneKey')).getByRole('progressbar', { name: 'Sync of OneKey' })).toBeTruthy();
      expect((within(card('OneKey')).getByRole('button', { name: 'Syncing, OneKey' }) as HTMLButtonElement).disabled).toBe(true);
      const before = callsOf(calls, 'sources').length;
      await advanceUntilCalls(calls, 'sources', before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the end of a short sync soon after Sync now', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answers = 0;
      const calls = stubApi((call) => {
        if (call.name === 'syncSource') return { started: true, message: null };
        if (call.name !== 'sources') return undefined;
        answers += 1;
        return sourcesWith(kraken.id, { status: answers === 2 ? 'syncing' : 'ok' });
      });
      await renderApp('/sources');
      fireEvent.click(within(card('Kraken')).getByRole('button', { name: 'Sync now, Kraken' }));
      await waitFor(() => expect(cardText('Kraken').status).toContain('Syncing now'));
      expect(await advanceUntilCalls(calls, 'sources', 3)).toBeLessThan(POLL_MS);
      await waitFor(() => expect(cardText('Kraken').status).toBe('Synced 21 Nov 2026, 06:40'));
      // Done: no further request.
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
      expect(callsOf(calls, 'sources')).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps polling after one failed refresh while a source syncs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answers = 0;
      const syncing = { sources: sources.map((source) => (source.id === onekey.id ? { ...source, status: 'syncing' } : source)) };
      const calls = stubApi((call) => {
        if (call.name !== 'sources') return undefined;
        answers += 1;
        return answers === 2 ? Response.json({ error: 'x', message: 'Busy' }, { status: 503 }) : syncing;
      });
      await renderApp('/sources');
      await advanceUntilCalls(calls, 'sources', 2);
      // One failed poll is quiet: no error, the cards stay.
      expect(document.querySelector('.error')).toBeNull();
      expect(screen.queryByText('Busy')).toBeNull();
      expect(card('OneKey')).toBeTruthy();
      // The next poll keeps the normal pace: sooner than the slow retry (6 intervals) that starts after three failures.
      expect(await advanceUntilCalls(calls, 'sources', 3)).toBeLessThan(POLL_MS * 6);
      expect(document.querySelector('.error')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so in plain words only after three failed polls in a row', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answers = 0;
      const syncing = sourcesWith(onekey.id, { status: 'syncing' });
      const calls = stubApi((call) => {
        if (call.name !== 'sources') return undefined;
        answers += 1;
        if (answers === 1) return syncing;
        // The server cannot be reached.
        throw new TypeError('Failed to fetch');
      });
      await renderApp('/sources');
      const plainMessage = 'WealthView is restarting, back in a moment';
      for (const failures of [1, 2]) {
        await advanceUntilCalls(calls, 'sources', 1 + failures);
        expect(screen.queryByText(plainMessage)).toBeNull();
      }
      await advanceUntilCalls(calls, 'sources', 4);
      expect(await screen.findByText(plainMessage)).toBeTruthy();
      expect(screen.queryByText('Failed to fetch')).toBeNull();
      // The last known cards stay below the message.
      expect(card('OneKey')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the error while it retries and drops it once the server answers again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answers = 0;
      const syncing = sourcesWith(onekey.id, { status: 'syncing' });
      const calls = stubApi((call) => {
        if (call.name !== 'sources') return undefined;
        answers += 1;
        if (answers === 1 || answers >= 6) return syncing;
        throw new TypeError('Failed to fetch');
      });
      await renderApp('/sources');
      const plainMessage = 'WealthView is restarting, back in a moment';
      for (let poll = 2; poll <= 4; poll++) await advanceUntilCalls(calls, 'sources', poll);
      expect(await screen.findByText(plainMessage)).toBeTruthy();
      // The fifth poll fails too: the message never blinks away while it runs. A restart is over soon, so it goes on asking.
      expect(await advanceUntilCalls(calls, 'sources', 5)).toBeLessThanOrEqual(POLL_MS);
      expect(screen.getByText(plainMessage)).toBeTruthy();
      // The sixth is answered: the message goes.
      await advanceUntilCalls(calls, 'sources', 6);
      await waitFor(() => expect(screen.queryByText(plainMessage)).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a first import as running with its progress, not as incomplete history', async () => {
    const importing = sourcesWith(kraken.id, {
      status: 'syncing',
      lastOkAt: null,
      entriesCount: 0,
      progress: { done: 1500, total: 3000, label: 'Kraken ledger entries' },
      accounts: kraken.accounts.map((account) => ({ ...account, backfillComplete: false })),
    });
    stubApi((call) => (call.name === 'sources' ? importing : undefined));
    await renderApp('/sources');
    const text = cardText('Kraken');
    expect(text.status).toContain('First import running');
    expect(text.status).toContain("1'500 of 3'000 Kraken ledger entries read so far. The numbers fill in as the import continues.");
    expect(text.counts).toBe('1 account, entries are counted once the import finishes');
    expect(screen.queryByText(/incomplete history/)).toBeNull();
    const bar = within(card('Kraken')).getByRole('progressbar', { name: 'Sync of Kraken' });
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect(within(card('Kraken')).getByRole('button', { name: 'Syncing, Kraken' }).textContent).toBe('Syncing');
  });

  it('closes only its own sheet when a save finishes late', async () => {
    let finish = () => {};
    stubApi((call) => (call.name === 'createSource' ? new Promise<undefined>((resolve) => (finish = () => resolve(undefined))) : undefined));
    await renderApp('/sources?add=kraken');
    const form = byHand();
    fireEvent.change(form.getByLabelText('API key'), { target: { value: 'k' } });
    fireEvent.change(form.getByLabelText('Private key'), { target: { value: 's' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add source' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Hardware wallet' }));
    expect(dialog().getByLabelText('Public key or address')).toBeTruthy();
    finish();
    expect(await screen.findByText(/^Kraken added. Its first sync runs now/)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dialog().getByLabelText('Public key or address')).toBeTruthy();
  });

  it('does not bring the user back when a save finishes after leaving the page', async () => {
    let finish = () => {};
    stubApi((call) => (call.name === 'createSource' ? new Promise<undefined>((resolve) => (finish = () => resolve(undefined))) : undefined));
    await renderApp('/sources?add=onekey');
    fireEvent.click(byHand().getByRole('button', { name: 'Add source' }));
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings', level: 1 });
    finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings');
  });

  it('opens saved values directly on edit and keeps the guide first when adding', async () => {
    stubApi();
    const view = await renderApp(`/sources?edit=${onekey.id}`);
    expect((dialog().getByLabelText('Name') as HTMLInputElement).value).toBe('OneKey');
    expect((dialog().getByLabelText('Extended public key') as HTMLInputElement).value).toBe(ZPUB);
    expect(dialog().queryByLabelText('Public key or address')).toBeNull();
    openSourceDetails();
    expect(dialog().getByLabelText('Public key or address')).toBeTruthy();
    view.unmount();

    await renderApp('/sources?add=onekey');
    expect(dialog().getByLabelText('Public key or address')).toBeTruthy();
    expect(dialog().queryByLabelText('Name')).toBeNull();
  });

  it('removes a list item', async () => {
    stubApi();
    await renderApp(`/sources?edit=${onekey.id}`);
    const form = dialog();
    expect((form.getByLabelText('Extended public key') as HTMLInputElement).value).toBe(ZPUB);
    fireEvent.click(form.getByRole('button', { name: 'Remove Bitcoin wallet 1' }));
    expect(form.queryByLabelText('Extended public key')).toBeNull();
    expect(form.getByText(/reads this source's full history again/)).toBeTruthy();
  });

  it('edits without prefilled secrets and sends only what changed', async () => {
    const calls = stubApi(withStoredKey);
    await renderApp(`/sources?edit=${kraken.id}`);
    const form = dialog();
    const apiKey = form.getByLabelText('API key') as HTMLInputElement;
    expect(apiKey.value).toBe('');
    expect(form.getAllByText(/Stored. Leave empty to keep the current value./)).toHaveLength(2);

    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText('Nothing changed.')).toBeTruthy();
    expect(callsOf(calls, 'updateSource')).toHaveLength(0);

    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Kraken main' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(callsOf(calls, 'updateSource')).toHaveLength(1));
    expect(callsOf(calls, 'updateSource')[0]!.path).toBe(`/api/sources/${kraken.id}`);
    expect(callsOf(calls, 'updateSource')[0]!.body).toEqual({ name: 'Kraken main' });
  });

  it('sends a new secret and a changed config on edit', async () => {
    const calls = stubApi(withStoredKey);
    const view = await renderApp(`/sources?edit=${kraken.id}`);
    fireEvent.change(dialog().getByLabelText('Private key'), { target: { value: 'new-secret' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(callsOf(calls, 'updateSource').map((call) => call.body)).toEqual([{ secrets: { apiSecret: 'new-secret' } }]));
    view.unmount();

    await renderApp(`/sources?edit=${onekey.id}`);
    fireEvent.click(dialog().getByRole('button', { name: 'Remove EVM address 1' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(callsOf(calls, 'updateSource')).toHaveLength(2));
    expect(callsOf(calls, 'updateSource')[1]!.body).toEqual({
      config: { btcWallets: [{ label: 'Savings', xpub: ZPUB, scriptType: 'p2wpkh' }], evmAddresses: [] },
    });
  });

  it('tests the connection, syncs and deletes after a confirmation', async () => {
    const calls = stubApi();
    await renderApp(`/sources?edit=${revolut.id}`);
    const form = dialog();
    fireEvent.click(form.getByRole('button', { name: 'Test connection' }));
    expect(await form.findByText('Connection works')).toBeTruthy();
    expect(callsOf(calls, 'testSource')[0]!.path).toBe(`/api/sources/${revolut.id}/test`);

    fireEvent.click(form.getByRole('button', { name: 'Sync now' }));
    expect(await form.findByText('Sync of Revolut X started.')).toBeTruthy();
    expect(callsOf(calls, 'syncSource')[0]!.path).toBe(`/api/sources/${revolut.id}/sync`);

    fireEvent.click(form.getByRole('button', { name: 'Delete source' }));
    expect(callsOf(calls, 'deleteSource')).toHaveLength(0);
    fireEvent.click(form.getByRole('button', { name: 'Delete permanently' }));
    await waitFor(() => expect(callsOf(calls, 'deleteSource').map((call) => call.path)).toEqual([`/api/sources/${revolut.id}`]));
    expect(await screen.findByText('Revolut X deleted.')).toBeTruthy();
  });

  it('says a test may wait while a sync of the same source pauses for the rate limit', async () => {
    let answer!: (value: unknown) => void;
    const held = new Promise((resolve) => (answer = resolve));
    stubApi((call) => {
      if (call.name === 'testSource') return held;
      if (call.name === 'sources') return sourcesWith(kraken.id, { status: 'syncing' });
      return undefined;
    });
    await renderApp(`/sources?edit=${kraken.id}`);
    fireEvent.click(dialog().getByRole('button', { name: 'Test connection' }));
    expect(await dialog().findByText('Testing connection')).toBeTruthy();
    expect(dialog().getByText(/the test waits too \(up to 5 minutes\)/)).toBeTruthy();
    answer({ ok: true, message: 'Key is read-only.', warnings: [] });
    expect(await dialog().findByText('Connection works')).toBeTruthy();
    expect(dialog().queryByText('Testing connection')).toBeNull();
  });

  it('shows a failed connection test with its message', async () => {
    stubApi((call) => (call.name === 'testSource' ? { ok: false, message: 'Key has trade permission', warnings: ['IP allowlist missing'] } : undefined));
    await renderApp(`/sources?edit=${kraken.id}`);
    fireEvent.click(dialog().getByRole('button', { name: 'Test connection' }));
    expect(await dialog().findByText('Connection failed')).toBeTruthy();
    expect(dialog().getByText('Key has trade permission')).toBeTruthy();
    expect(dialog().getByText('IP allowlist missing')).toBeTruthy();
  });

  it('starts a sync from a card and shows when one is already running', async () => {
    const calls = stubApi((call) => (call.name === 'syncSource' ? { started: false, message: 'A sync is already running.' } : undefined));
    await renderApp('/sources');
    fireEvent.click(screen.getByRole('button', { name: 'Sync now, OneKey' }));
    expect(await screen.findByText('A sync is already running.')).toBeTruthy();
    expect(callsOf(calls, 'syncSource')[0]!.path).toBe(`/api/sources/${onekey.id}/sync`);
    // The list is loaded again, so the status shows the new run.
    await waitFor(() => expect(callsOf(calls, 'sources')).toHaveLength(2));
  });

  it('shows a server error of a save', async () => {
    stubApi((call) => (call.name === 'createSource' ? Response.json({ error: 'bad_request', message: 'Name already used' }, { status: 400 }) : undefined));
    await renderApp('/sources?add=onekey');
    fireEvent.click(byHand().getByRole('button', { name: 'Add source' }));
    expect(await dialog().findByText('Name already used')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('opens the edit sheet from a card', async () => {
    stubApi();
    await renderApp('/sources');
    fireEvent.click(within(card('Kraken')).getByRole('button', { name: 'Edit Kraken' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  describe('banks', () => {
    const bank = (change: Partial<SourcesResponse['sources'][number]>) => ({ sources: [{ ...kraken, id: 'bank', kind: 'revolut' as const, name: 'Bank', ...change }] });

    it('lead to the page of the bank to allow the access', async () => {
      const assign = vi.fn();
      vi.stubGlobal('location', { ...window.location, assign });
      stubApi((call) => (call.name === 'sources' ? bank({ consent: { validUntil: null } }) : call.name === 'startConsent' ? { url: 'https://bank.example/allow' } : undefined));
      await renderApp('/sources');
      const button = within(card('Bank')).getByRole('button', { name: 'Allow access' });
      expect(button.className).toContain('primary');
      fireEvent.click(button);
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://bank.example/allow'));
    });

    it('say until when they may be read, and ask for it again shortly before', async () => {
      const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
      stubApi((call) => (call.name === 'sources' ? { sources: [...bank({ consent: { validUntil: inDays(100) } }).sources, ...bank({ id: 'b2', name: 'Soon', consent: { validUntil: inDays(5) } }).sources, ...bank({ id: 'b3', name: 'Over', consent: { validUntil: inDays(-1) } }).sources] } : undefined));
      await renderApp('/sources');
      const renew = (name: string) => within(card(name)).getByRole('button', { name: 'Renew' }).className;
      expect(cardText('Bank').status).toContain('Access until');
      expect([renew('Bank'), renew('Soon'), renew('Over')]).toEqual(['quiet', 'small primary', 'small primary']);
      expect(cardText('Over').status).toContain('Access has expired');
    });

    it('take several files at once and say what was new', async () => {
      const calls = stubApi((call) => (call.name === 'sources' ? bank({ kind: 'raiffeisen' }) : call.name === 'importSource' ? { source: bank({}).sources[0]!, added: 7 } : undefined));
      await renderApp('/sources');
      const input = within(card('Bank')).getByLabelText('Add files to Bank');
      fireEvent.change(input, { target: { files: [new File(['one'], 'a.csv'), new File(['two'], 'b.csv')] } });
      expect(await screen.findByText('14 new entries imported.')).toBeTruthy();
      expect(callsOf(calls, 'importSource').map((call) => call.body)).toEqual([{ name: 'a.csv', data: btoa('one') }, { name: 'b.csv', data: btoa('two') }]);
    });

    it('say what came back from the bank', async () => {
      stubApi();
      sessionStorage.setItem('wv-asked-bank', '1');
      await renderApp('/sources?bankError=Refused');
      expect(screen.getByRole('alert').textContent).toBe('Refused');
      expect(sessionStorage.getItem('wv-asked-bank')).toBeNull();
    });

    it('never show the words of a link somebody sent, only that a permission failed', async () => {
      stubApi();
      await renderApp('/sources?bankError=Account+locked,+call+0900+000+000');
      expect(screen.getByRole('alert').textContent).toBe('The bank didn\'t grant access. Try again here.');
    });
  });
});
