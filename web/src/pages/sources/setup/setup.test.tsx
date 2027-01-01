// The setups of the sources: as few steps as possible, a check at once, several in a row.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SourceDto, SourceKind } from '@wealthview/shared';
import { mockResponse } from '../../../api/mock/index';
import { callsOf, openSourceDetails, renderApp, stubApi, type ApiCall } from '../../../components/testing';
import { returnAddress } from './Revolut';

const kraken = mockResponse('sources').sources.find((source) => source.kind === 'kraken')!;
const sourceOf = (kind: SourceKind, change: Partial<SourceDto> = {}): SourceDto => ({ ...kraken, id: `${kind}-1`, kind, name: kind, config: {}, accounts: [], storedSecrets: [], ...change });
const dialog = () => within(document.querySelector<HTMLElement>('.source-details[open]') ?? screen.getByRole('dialog'));
const type = (label: string, value: string) => fireEvent.change(dialog().getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(dialog().getByRole('button', { name }));
const linkTo = (name: string) => dialog().getByRole('link', { name }).getAttribute('href');

/** The page with these sources; `answer` can add some. */
async function page(url: string, sources: SourceDto[], answer: (call: ApiCall, sources: SourceDto[]) => unknown = () => undefined) {
  const calls = stubApi((call) => answer(call, sources) ?? (call.name === 'sources' ? { sources } : undefined));
  await renderApp(url);
  if (url.includes('?edit=')) openSourceDetails();
  return calls;
}
const refused = (message: string) => Response.json({ error: 'bad_request', message }, { status: 400 });

afterEach(() => sessionStorage.clear());

describe('one source', () => {
  it('Kraken: the page of its keys, the three rights, two fields, and what is wrong stays in sight', async () => {
    let answer: unknown = refused('Remove these permissions in Kraken: Funds "Withdraw"');
    const calls = await page('/sources?add=kraken', [], (call) => (call.name === 'createSource' ? answer : undefined));
    expect(linkTo('Open Kraken\'s API keys')).toBe('https://pro.kraken.com/app/settings/api');
    expect([...document.querySelectorAll('.rights dd')].map((item) => item.textContent)).toEqual(['Query', 'Query closed orders & trades', 'Query ledger entries']);
    expect(dialog().queryByLabelText(/Futures/)).toBeNull();
    type('API key', ' public-key ');
    type('Private key', 'private-key');
    press('Check and add');
    expect(await dialog().findByText('Remove these permissions in Kraken: Funds "Withdraw"')).toBeTruthy();
    expect((dialog().getByLabelText('API key') as HTMLInputElement).value).toBe(' public-key ');
    answer = { source: sourceOf('kraken') };
    press('Check and add');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsOf(calls, 'createSource')[1]!.body).toEqual({ kind: 'kraken', name: 'Kraken', config: {}, secrets: { apiKey: 'public-key', apiSecret: 'private-key' } });
    expect(screen.getByText(/about 5 minutes/)).toBeTruthy();
  });

  it('Kraken: futures get their key later, in the same sheet', async () => {
    const source = sourceOf('kraken', { storedSecrets: ['apiKey', 'apiSecret'] });
    const calls = await page('/sources?edit=kraken-1', [source], (call) => (call.name === 'updateSource' ? { source } : undefined));
    expect(dialog().queryByLabelText('API key')).toBeNull();
    press('Add futures key');
    type('Futures: public key', 'future-public');
    type('Futures: private key', 'future-private');
    press('Check and save');
    await waitFor(() => expect(callsOf(calls, 'updateSource')[0]?.body).toEqual({ secrets: { futuresKey: 'future-public', futuresSecret: 'future-private' } }));
  });

  it('Revolut X: shows only the public key and asks only for the API key', async () => {
    const calls = await page('/sources?add=revolutx', [], (call) => (call.name === 'createSource' ? { source: sourceOf('revolutx') } : undefined));
    expect((await dialog().findByLabelText('Public key')).tabIndex).toBe(0);
    expect(dialog().getByLabelText('Public key').textContent).toMatch(/^-----BEGIN PUBLIC KEY-----/);
    type('API key', 'a'.repeat(64));
    press('Check and add');
    await waitFor(() => expect(callsOf(calls, 'createSource')[0]?.body).toEqual({ kind: 'revolutx', name: 'Revolut X', config: {}, secrets: { apiKey: 'a'.repeat(64) }, ownKey: true }));
  });

  it('a wallet: one thing to paste, and a key only where one is needed', async () => {
    const bitcoin = { label: 'Bitcoin, Native SegWit', config: { btcWallets: [{ xpub: 'zpub1', scriptType: 'p2wpkh' }] }, needs: [] };
    const ether = { label: 'Address on Ethereum', config: { evmAddresses: [{ address: '0x1', chains: ['1'] }] }, needs: ['etherscanApiKey'], more: { label: 'OP and Gnosis', config: { evmAddresses: [{ address: '0x1', chains: ['1', '10', '100'] }] }, needs: ['etherscanApiKey', 'blockscoutApiKey'] } };
    const calls = await page('/sources?add=onekey', [], (call) => (call.name === 'recognizeWallet' ? { found: [(call.body as { text: string }).text.startsWith('0x') ? ether : bitcoin] } : undefined));
    const add = () => dialog().getByRole('button', { name: 'Add wallet' }) as HTMLButtonElement;
    expect(add().disabled).toBe(true);
    type('Public key or address', 'zpub'.padEnd(111, 'a'));
    expect(await dialog().findByText('Bitcoin, Native SegWit')).toBeTruthy();
    expect(add().disabled).toBe(false);
    type('Public key or address', '0x'.padEnd(42, 'a'));
    expect(add().disabled).toBe(true);
    expect(await dialog().findByLabelText('Etherscan API key')).toBeTruthy();
    expect(dialog().queryByLabelText('Blockscout API key')).toBeNull();
    fireEvent.click(dialog().getByLabelText('Also OP and Gnosis'));
    type('Etherscan API key', 'etherscan-key');
    expect(add().disabled).toBe(true);
    type('Blockscout API key', 'blockscout-key');
    fireEvent.click(add());
    await waitFor(() => expect(callsOf(calls, 'createSource')[0]?.body).toEqual({ kind: 'onekey', name: 'Hardware wallet', config: ether.more.config, secrets: { etherscanApiKey: 'etherscan-key', blockscoutApiKey: 'blockscout-key' } }));
  });

  it('a wallet: never takes a recovery phrase, not even to look at it', async () => {
    const calls = await page('/sources?add=onekey', []);
    type('Public key or address', 'abandon ability able about above absent absorb abstract absurd abuse access accident');
    expect(dialog().getByText(/looks like a recovery phrase/)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(callsOf(calls, 'recognizeWallet')).toHaveLength(0);
  });

  it('a second wallet joins the first one, with the key that is there', async () => {
    const first = { btcWallets: [{ xpub: 'zpub0', scriptType: 'p2wpkh' }] };
    const found = { label: 'Address', config: { evmAddresses: [{ address: '0x1', chains: ['1'] }] }, needs: ['etherscanApiKey'] };
    const calls = await page('/sources?edit=onekey-1', [sourceOf('onekey', { config: first, storedSecrets: ['etherscanApiKey'] })], (call) => (call.name === 'recognizeWallet' ? { found: [found] } : undefined));
    type('Public key or address', '0x'.padEnd(42, 'a'));
    await waitFor(() => expect((dialog().getByRole('button', { name: 'Add wallet' }) as HTMLButtonElement).disabled).toBe(false));
    press('Add wallet');
    await waitFor(() => expect(callsOf(calls, 'updateSource')[0]?.body).toEqual({ config: { ...first, ...found.config } }));
  });

  it('Finanzen Invest: asks for savings plans only of funds nobody knows', async () => {
    const source = sourceOf('finanzeninvest', { storedSecrets: ['positions'], config: { cash: '5' }, fundsWithoutPlan: [{ isin: 'IE00TEST0001', name: 'World', day: '2026-03-05' }, { isin: 'IE00TEST0002', name: 'Bonds', day: '2026-03-05' }] });
    const calls = await page('/sources?edit=finanzeninvest-1', [source], (call) => (call.name === 'updateSource' ? { source } : undefined));
    type('EUR per month for World', '50');
    expect((dialog().getByRole('button', { name: 'Save plans' }) as HTMLButtonElement).disabled).toBe(true);
    type('Day of the month for World', '15');
    press('Save plans');
    await waitFor(() => expect(callsOf(calls, 'updateSource')[0]?.body).toEqual({ config: { cash: '5', plans: [{ isin: 'IE00TEST0001', amount: '50', day: '15', from: '2026-03-06' }] } }));
  });

  it('by hand: three fields are enough', async () => {
    const calls = await page('/sources?add=manual', []);
    type('What', 'eur');
    type('How much', '1500');
    press('Add');
    await waitFor(() => expect(callsOf(calls, 'createManualEntry')[0]?.body).toMatchObject({ kind: 'deposit', account: { newName: 'By hand' }, asset: { newSymbol: 'EUR' }, quantity: '1500', chfValue: null }));
  });
});

describe('Revolut', () => {
  it('returns to the address of the page over https, else to one that is pasted', () => {
    const at = (href: string) => returnAddress(null, new URL(href) as unknown as Location);
    expect(at('https://wealth.example/sources')).toBe('https://wealth.example/api/bank/callback');
    expect(at('http://192.168.1.10:8080/sources')).toBe('https://localhost/api/bank/callback');
    expect(at('https://localhost:8443/')).toBe('https://localhost/api/bank/callback');
    expect(returnAddress('https://known.example/api/bank/callback')).toBe('https://known.example/api/bank/callback');
  });

  it('goes from the application to the permission in one sheet, and takes the pasted address', async () => {
    const made = sourceOf('revolut', { config: { appId: 'app-1', returnUrl: 'https://localhost/api/bank/callback' }, consent: { validUntil: null } });
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    const open = vi.fn(() => tab);
    vi.stubGlobal('open', open);
    const calls = await page('/sources?add=revolut', [], (call, sources) => {
      if (call.name === 'createSource') sources.push(made);
      return call.name === 'createSource' ? { source: made } : call.name === 'startConsent' ? { url: 'https://bank.example/allow' } : undefined;
    });
    press('Set up');
    expect(dialog().getByText('https://localhost/api/bank/callback')).toBeTruthy();
    type('Application ID', ' app-1 ');
    press('Check');
    await waitFor(() => expect(callsOf(calls, 'createSource')[0]?.body).toEqual({ kind: 'revolut', name: 'Revolut', config: { appId: 'app-1', returnUrl: 'https://localhost/api/bank/callback' }, secrets: {}, ownKey: true }));
    fireEvent.click(await dialog().findByRole('button', { name: 'Allow access' }));
    const field = await dialog().findByLabelText('Address of the page that opens next');
    expect(tab.location.href).toBe('https://bank.example/allow');
    expect(tab.opener).toBeNull();
    fireEvent.change(field, { target: { value: 'https://localhost/api/bank/callback?state=s&code=c' } });
    press('Finish');
    await waitFor(() => expect(callsOf(calls, 'finishConsent')[0]?.body).toEqual({ address: 'https://localhost/api/bank/callback?state=s&code=c' }));
    vi.unstubAllGlobals();
  });
});

describe('the first setup', () => {
  it('asks what there is and goes through it one after the other, to the overview', async () => {
    const calls = await page('/sources', [], (call) => (call.name === 'createSource' ? { source: sourceOf('kraken') } : undefined));
    expect(screen.queryByRole('button', { name: 'Add source' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Manual entry/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Kraken/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Revolut X/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Set up these 3' }));
    expect(await screen.findByRole('dialog', { name: 'Add Kraken' })).toBeTruthy();
    expect(dialog().getByText('Then Revolut X, Manual entry.')).toBeTruthy();
    expect(dialog().queryByRole('group', { name: 'Kind' })).toBeNull();
    type('API key', 'public-key');
    type('Private key', 'private-key');
    press('Check and add');
    expect(await screen.findByRole('dialog', { name: 'Add Revolut X' })).toBeTruthy();
    expect(dialog().getByText(/^Kraken added.*Then Manual entry.$/)).toBeTruthy();
    press('Skip');
    expect(await screen.findByRole('dialog', { name: 'Add manually' })).toBeTruthy();
    expect(dialog().getByText('This is the last one.')).toBeTruthy();
    press('Skip');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(callsOf(calls, 'overview').length).toBeGreaterThan(0));
  });

  it('takes a file without asking whose it is', async () => {
    const calls = await page('/sources', [], (call, sources) => {
      if (call.name === 'importFile') sources.push(sourceOf('raiffeisen', { name: 'Raiffeisen' }));
      return undefined;
    });
    fireEvent.change(screen.getByLabelText('Files from a bank or broker'), { target: { files: [new File(['a'], 'konto.csv')] } });
    await waitFor(() => expect(callsOf(calls, 'importFile')[0]?.body).toEqual({ name: 'konto.csv', data: btoa('a') }));
    expect(await screen.findByText('Raiffeisen', { selector: '.source-title b' })).toBeTruthy();
  });

  it.each([
    [0, 'The file is empty'],
    [21 * 1024 * 1024, 'The file is larger than 20 MB'],
  ] as const)('reports an unusable file of %i bytes before uploading it', async (size, message) => {
    const calls = await page('/sources', [], (call) => (call.name === 'importFile' ? refused('Upload attempted') : undefined));
    const file = new File(['a'], 'konto.csv');
    Object.defineProperty(file, 'size', { value: size });
    fireEvent.change(screen.getByLabelText('Files from a bank or broker'), { target: { files: [file] } });
    expect((await screen.findByRole('alert')).textContent).toBe(`konto.csv: ${message}`);
    expect(callsOf(calls, 'importFile')).toHaveLength(0);
  });

  it('keeps the error for a later file in sight after the first file made a source', async () => {
    const source = sourceOf('raiffeisen', { name: 'Raiffeisen' });
    await page('/sources', [], (call, sources) => {
      if (call.name !== 'importFile') return;
      if (sources.length > 0) return refused('Unknown file format');
      sources.push(source);
      return { source, added: 1, created: true };
    });
    const files = [new File(['a'], 'konto.csv'), new File(['b'], 'wrong.csv')];
    fireEvent.change(screen.getByLabelText('Files from a bank or broker'), { target: { files } });
    expect(await screen.findByText('Raiffeisen', { selector: '.source-title b' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('wrong.csv: Unknown file format');
  });

  it('goes on with the next one after the page of the bank', async () => {
    sessionStorage.setItem('wv-setup-waiting', 'manual');
    sessionStorage.setItem('wv-asked-bank', '1');
    await page('/sources?bank=allowed', [sourceOf('revolut')]);
    expect(await screen.findByRole('dialog', { name: 'Add manually' })).toBeTruthy();
  });
});
