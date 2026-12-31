import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MailboxStatus, SourceDto } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { callsOf, openSourceDetails, renderApp, stubApi, type ApiCall } from '../../components/testing';

const IBAN = 'CH1111111111111111111';
const NOTHING: MailboxStatus = { address: null, folder: false, lastMail: null, waiting: [], gaps: [], refused: 0, unread: 0, problem: null };
const kraken = mockResponse('sources').sources.find((source) => source.kind === 'kraken')!;
const sourceWith = (mailbox: Partial<MailboxStatus>, config: Record<string, unknown> = {}): SourceDto => ({
  ...kraken,
  id: 'raiffeisen-1',
  kind: 'raiffeisen',
  name: 'Raiffeisen',
  config: { accounts: [{ iban: IBAN, name: 'Account 1111' }], ...config },
  accounts: [{ ...kraken.accounts[0]!, id: 'account-1', externalId: IBAN, name: 'Account 1111', label: null }],
  mailbox: { ...NOTHING, ...mailbox },
});
const dialog = () => within(screen.getByRole('dialog'));
const type = (label: string, value: string) => fireEvent.change(dialog().getByLabelText(label), { target: { value } });

/** The page with this Raiffeisen source open. */
async function opened(source: SourceDto, answer: (call: ApiCall) => unknown = () => undefined) {
  const calls = stubApi((call) => (call.name === 'sources' ? { sources: [source] } : answer(call)));
  await renderApp(`/sources?edit=${source.id}`);
  openSourceDetails();
  return calls;
}

describe('the setup of Raiffeisen', () => {
  it('starts with the file and goes on in the same sheet', async () => {
    const made = sourceWith({});
    let sources: SourceDto[] = [];
    const calls = stubApi((call) => {
      if (call.name === 'sources') return { sources };
      if (call.name !== 'importFile') return undefined;
      sources = [made];
      return { source: made, added: 3, created: true };
    });
    await renderApp('/sources?add=raiffeisen');
    expect(dialog().queryByLabelText('Name')).toBeNull();
    expect(dialog().queryByLabelText('Address of the mailbox')).toBeNull();
    fireEvent.change(dialog().getByLabelText('CSV files of your accounts'), { target: { files: [new File(['a;b'], 'konto.csv')] } });
    expect(await dialog().findByLabelText('Address of the mailbox')).toBeTruthy();
    expect(callsOf(calls, 'importFile')[0]!.body).toEqual({ name: 'konto.csv', data: btoa('a;b') });
    expect(dialog().getByLabelText('Name of Account 1111')).toBeTruthy();
  });

  it('loads again when one of several files cannot be read: the ones before it are stored', async () => {
    let read = 0;
    const calls = await opened(sourceWith({}), (call) => (call.name !== 'importSource' ? undefined : read++ === 0 ? { source: sourceWith({}), added: 3 } : Response.json({ error: 'bad_request', message: 'This is no account file of Raiffeisen' }, { status: 400 })));
    const before = callsOf(calls, 'sources').length;
    fireEvent.change(dialog().getByLabelText('CSV files of your accounts'), { target: { files: [new File(['a'], 'good.csv'), new File(['b'], 'photo.csv')] } });
    expect(await dialog().findByText('photo.csv: This is no account file of Raiffeisen')).toBeTruthy();
    await waitFor(() => expect(callsOf(calls, 'sources').length).toBeGreaterThan(before));
  });

  it('asks only for address and password at a known provider, and keeps the accounts', async () => {
    const source = sourceWith({});
    const calls = await opened(source, (call) => (call.name === 'updateSource' ? { source } : undefined));
    const button = () => dialog().getByRole('button', { name: 'Test and connect' }) as HTMLButtonElement;
    type('Address of the mailbox', 'someone@gmail.com');
    expect(dialog().queryByLabelText('Mail server (IMAP)')).toBeNull();
    expect(dialog().getByText(/Google calls it App password/)).toBeTruthy();
    type('Mailbox password for WealthView', 'short');
    expect(button().disabled).toBe(true);
    type('Mailbox password for WealthView', 'abcd efgh ijkl mnop');
    fireEvent.click(button());
    await waitFor(() => expect(callsOf(calls, 'updateSource')).toHaveLength(1));
    expect(callsOf(calls, 'updateSource')[0]!.body).toEqual({ config: { ...source.config, mailAddress: 'someone@gmail.com' }, secrets: { mailPassword: 'abcd efgh ijkl mnop' } });
  });

  it('says at once that Outlook does not work, and asks for the server of an unknown provider', async () => {
    await opened(sourceWith({}));
    type('Address of the mailbox', 'someone@outlook.com');
    expect(dialog().getByText(/Outlook\.com and Hotmail do not work here/)).toBeTruthy();
    type('Address of the mailbox', 'someone@example.org');
    expect((dialog().getByLabelText('Port') as HTMLInputElement).value).toBe('993');
    expect(dialog().getByLabelText('Mail server (IMAP)')).toBeTruthy();
  });

  it('waits for the first mail, then says that they arrive', async () => {
    await opened(sourceWith({ address: 'konto@example.org' }));
    expect(dialog().getByText('Waiting for the first mail')).toBeTruthy();
    expect(dialog().getByText('Benachrichtigungen')).toBeTruthy();
  });

  it('asks which account a mail is about, and names what is missing', async () => {
    const source = sourceWith({
      address: 'konto@example.org',
      lastMail: '2026-05-10T18:05',
      waiting: [{ key: 'Alltag|konto@example.org', name: 'Alltag', balance: '1111', day: '2026-05-10' }],
      gaps: [{ iban: IBAN, from: '2026-05-08', to: '2026-05-10' }],
      refused: 1,
    });
    const calls = await opened(source, (call) => (call.name === 'assignMails' ? { source } : undefined));
    expect(screen.getByText('Which account is Alltag?')).toBeTruthy();
    expect(dialog().getByText(/Mails arrive, the last one of 10 May/)).toBeTruthy();
    expect(dialog().getByText(/Account 1111: bookings between 8 May 2026 and 10 May 2026 are missing/)).toBeTruthy();
    expect(dialog().getByText(/One mail in the name of the bank had no valid signature/)).toBeTruthy();
    fireEvent.click(dialog().getByRole('button', { name: 'Account 1111' }));
    await waitFor(() => expect(callsOf(calls, 'assignMails')[0]?.body).toEqual({ key: 'Alltag|konto@example.org', iban: IBAN }));
  });

  it('asks for a new password when the mailbox no longer takes the old one', async () => {
    await opened(sourceWith({ address: 'konto@example.org', problem: 'password' }, { mailAddress: 'konto@example.org', mailServer: 'imap.example.org', mailPort: 993 }));
    expect(dialog().getByText(/konto@example\.org no longer accepts the password/)).toBeTruthy();
    expect((dialog().getByLabelText('Address of the mailbox') as HTMLInputElement).value).toBe('konto@example.org');
    expect((dialog().getByLabelText('Mail server (IMAP)') as HTMLInputElement).value).toBe('imap.example.org');
  });

  it('needs no mailbox where another service brings the mails, and saving by hand keeps what it does not show', async () => {
    const source = sourceWith({ folder: true }, { mailAccounts: { x: IBAN } });
    const calls = await opened(source, (call) => (call.name === 'updateSource' ? { source } : undefined));
    expect(dialog().getByText(/already gets the mails of the bank/)).toBeTruthy();
    expect(dialog().queryByText('Let the bank write to that mailbox')).toBeNull();
    type('Name in the E-Banking', 'Alltag');
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(callsOf(calls, 'updateSource')[0]?.body).toEqual({ config: { mailAccounts: { x: IBAN }, accounts: [{ iban: IBAN, name: 'Alltag', currency: 'CHF' }], funds: [] } }));
  });
});
