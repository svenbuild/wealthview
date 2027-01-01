// Revolut: bookings to entries, the shared account, the signed calls and the permission. Invented data.
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FIAT_CURRENCIES, type RawEntry, type SyncContext } from '@wealthview/shared';
import { fakeHttp, jsonResponse } from '../../prices/testSupport';
import { silentLog } from '../../testServer';
import type { BankAccount, BankTransaction, Pocket } from './convert';
import { revolutConnector } from './index';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const NOW = '2026-06-10T12:00:00.000Z';

const chf: BankAccount = { uid: 'u-chf', identification_hash: 'h-chf', name: 'Anna Muster', currency: 'CHF' };
const eur: BankAccount = { uid: 'u-eur', identification_hash: 'h-eur', name: 'Anna Muster', currency: 'EUR' };
const shared: BankAccount = { uid: 'u-both', identification_hash: 'h-both', name: 'Anna Muster & Beat Beispiel', currency: 'CHF' };
const SESSION = { session_id: 's-1', accounts: [chf, eur, shared], access: { valid_until: '2026-12-01T00:00:00Z' } };

/** `at`: the time its reference starts with. */
function booking(at: string, amount: string, code: string, text: string, more: Partial<BankTransaction> & { currency?: string } = {}): BankTransaction {
  const { currency = 'CHF', ...rest } = more;
  return {
    entry_reference: `${Math.floor(Date.parse(at) / 1000).toString(16)}-0000-4000-8000-000000000001`,
    transaction_amount: { currency, amount: amount.replace('-', '') },
    credit_debit_indicator: amount.startsWith('-') ? 'DBIT' : 'CRDT',
    status: 'BOOK',
    booking_date: at.slice(0, 10),
    value_date: null,
    transaction_date: null,
    remittance_information: [text],
    bank_transaction_code: { code },
    ...rest,
  };
}
const pocket = (account: BankAccount, balance: string, transactions: BankTransaction[]): Pocket => ({
  account,
  balances: { balances: [{ balance_amount: { currency: account.currency, amount: balance } }] },
  transactions,
});

const context = (http: SyncContext['http'], secrets: Record<string, string> = {}): SyncContext => ({
  config: { appId: 'app-1' },
  deployment: { esploraUrl: null },
  secrets: { privateKey: PEM, ...secrets },
  http,
  now: () => new Date(NOW),
  log: silentLog,
  signal: new AbortController().signal,
  isKnown: () => false,
  knownIds: () => [],
    bookingsWith: () => [],
});
const noHttp = fakeHttp(() => jsonResponse({}, 500)).http;
const importOf = (value: unknown) => revolutConnector.importFile!(context(noHttp), { name: 'x.json', data: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) });
const facts = (entries: RawEntry[]) => entries.map((entry) => [entry.kind, entry.asset, entry.amount, entry.pair]);

describe('bookings', () => {
  it('become entries with their time and the other side the bank names', async () => {
    const { entries, accounts, balances } = await importOf(
      pocket(chf, '141.5', [
        booking('2026-05-01T10:00:00Z', '200', 'TOPUP', 'Top-up by *5555'),
        booking('2026-05-01T10:01:00Z', '-3', 'EXCHANGE', 'Exchanged to BTC'),
        booking('2026-05-02T10:00:00Z', '-20', 'CARD_PAYMENT', 'Beispiel Laden'),
        booking('2026-05-03T10:00:00Z', '-30', 'TRANSFER', 'To Payward Ltd', { bank_transaction_code: { code: 'SEPA' } }),
        booking('2026-05-04T10:00:00Z', '-1', 'CHARGE', 'Fee'),
        booking('2026-05-05T10:00:00Z', '0.5', 'REWARD', 'Interest'),
        // Moved to another company of the bank: the old number's last booking.
        booking('2026-05-06T10:00:00Z', '-0.53', 'TRANSFER', 'Balance migration to another region'),
        booking('2026-06-09T10:00:00Z', '-5', 'CARD_PAYMENT', 'Not settled', { status: 'PDNG' }),
      ]),
    );
    expect(facts(entries)).toEqual([
      ['deposit', 'CHF', '200', ':5555:'],
      ['withdrawal', 'CHF', '-3', 'revolutx::'],
      ['withdrawal', 'CHF', '-20', undefined],
      ['withdrawal', 'CHF', '-30', 'kraken::'],
      ['fee', 'CHF', '-1', undefined],
      ['income', 'CHF', '0.5', undefined],
    ]);
    expect(entries[0]!.time).toBe('2026-05-01T10:00:00.000Z');
    expect(accounts).toMatchObject([{ externalId: 'main', name: 'Revolut', type: 'bank' }]);
    // The bank has taken the open payment off already.
    expect(balances).toMatchObject([{ asset: 'CHF', amount: '146.5' }]);
  });

  it('take the start of the day when a reference holds no time', async () => {
    const { entries } = await importOf(pocket(chf, '1', [{ ...booking('2026-05-01T10:00:00Z', '1', 'TOPUP', 'x'), entry_reference: 'ffffffff-1' }]));
    expect(entries[0]!.time).toBe('2026-05-01T00:00:00.000Z');
  });

  it('count every currency of a trip as money, not as a coin', async () => {
    const yen: BankAccount = { ...eur, uid: 'u-jpy', identification_hash: 'h-jpy', currency: 'JPY' };
    const out = booking('2026-05-01T10:00:00Z', '-94', 'EXCHANGE', 'Exchanged to JPY');
    const into = booking('2026-05-01T10:00:00Z', '16400', 'EXCHANGE', 'Exchanged', { currency: 'JPY', exchange_rate: { unit_currency: 'CHF' } });
    const entries = [...(await importOf(pocket(chf, '-94', [out]))).entries, ...(await importOf(pocket(yen, '16400', [into]))).entries];
    expect(facts(entries)).toEqual([['trade', 'CHF', '-94', undefined], ['trade', 'JPY', '16400', undefined]]);
    expect(FIAT_CURRENCIES.has('JPY') && FIAT_CURRENCIES.has('AED')).toBe(true);
  });

  it('make a trade of an exchange between two currencies, whichever file comes first', async () => {
    const out = booking('2026-05-01T10:00:00Z', '-94', 'EXCHANGE', 'Exchanged to EUR');
    const into = booking('2026-05-01T10:00:00Z', '100', 'EXCHANGE', 'Exchanged', { currency: 'EUR', exchange_rate: { unit_currency: 'CHF' } });
    const entries = [...(await importOf(pocket(eur, '100', [into]))).entries, ...(await importOf(pocket(chf, '0', [out]))).entries];
    expect(entries.map((entry) => [entry.accountExternalId, entry.kind, entry.asset, entry.amount])).toEqual([
      ['main', 'trade', 'EUR', '100'],
      ['main', 'trade', 'CHF', '-94'],
    ]);
    expect(entries[0]!.groupId).toBe(entries[1]!.groupId);
    expect(entries[0]!.externalId).not.toBe(entries[1]!.externalId);
  });

  it('count half of an account shared with someone, also of money the user pays in', async () => {
    const { entries, accounts, balances } = await importOf(
      pocket(shared, '40', [booking('2026-05-01T10:00:00Z', '50', 'TOPUP', 'Top-up by *5555'), booking('2026-05-02T10:00:00Z', '-10', 'CARD_PAYMENT', 'Laden')]),
    );
    expect(facts(entries)).toEqual([
      ['deposit', 'CHF', '50', ':5555:'],
      ['adjustment', 'CHF', '-25', undefined],
      ['withdrawal', 'CHF', '-5', undefined],
    ]);
    expect(balances![0]!.amount).toBe('20');
    expect(accounts[0]).toMatchObject({ externalId: 'shared:h-both', name: 'Revolut shared, your half' });
  });

  it('refuse an amount no account can have', async () => {
    await expect(importOf(pocket(chf, '10', [booking('2026-05-04T10:00:00Z', '1e500', 'TRANSFER', 'x')]))).rejects.toThrow('unreadable amount');
    await expect(importOf(pocket(chf, '1e500', []))).rejects.toThrow('unreadable balance');
  });

  it('refuse other files', async () => {
    await expect(importOf('no json')).rejects.toThrow(/not a Revolut file/);
    await expect(importOf({ hello: 1 })).rejects.toThrow(/not a Revolut file/);
  });
});

describe('permission and calls', () => {
  const secrets = { session: JSON.stringify(SESSION) };
  const page = { transactions: [booking('2026-06-01T10:00:00Z', '10', 'TOPUP', 'Top-up by *5555')] };

  it('asks the bank for the longest time and stores what it gives', async () => {
    const { http, calls } = fakeHttp((url) => jsonResponse(url.pathname === '/auth' ? { url: 'https://bank.example/allow' } : SESSION));
    const ctx = context(http);
    expect(await revolutConnector.consent!.start(ctx, 'https://wealth.example/api/bank/callback', 'state-1')).toBe('https://bank.example/allow');
    expect(await revolutConnector.consent!.finish(ctx, 'code-1')).toEqual(secrets);
    expect(revolutConnector.consent!.validUntil(secrets)).toBe(SESSION.access.valid_until);
    expect(revolutConnector.consent!.validUntil({})).toBeNull();
    // Signed with the user's key, for ten minutes.
    const [head, body, signature] = calls[0]!.headers.Authorization!.replace('Bearer ', '').split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'RS256', kid: 'app-1' });
    const { iat, exp } = JSON.parse(Buffer.from(body, 'base64url').toString()) as { iat: number; exp: number };
    expect(exp - iat).toBe(600);
    expect(verify('sha256', Buffer.from(`${head}.${body}`), createPublicKey(PEM), Buffer.from(signature, 'base64url'))).toBe(true);
  });

  it('reads every account over all pages, later only the last days', async () => {
    const { http, calls } = fakeHttp((url) => {
      if (url.pathname.endsWith('/balances')) return jsonResponse({ balances: [{ balance_amount: { currency: 'CHF', amount: '10' } }] });
      return jsonResponse(url.searchParams.has('continuation_key') || !url.pathname.includes('u-chf') ? { transactions: [] } : { ...page, continuation_key: 'next' });
    });
    const ctx = context(http, secrets);
    expect(await revolutConnector.listAccounts(ctx)).toHaveLength(2);
    const start = { checkpoint: { day: '2026-06-09' }, window: null, cursor: null };
    expect(await revolutConnector.fetchBalances!(ctx, start)).toHaveLength(3);
    const pages = [];
    for await (const next of revolutConnector.fetchEntries!(ctx, start)) pages.push(next);
    expect(pages).toHaveLength(1);
    expect(pages[0]!.entries).toHaveLength(1);
    // Balances and bookings of one sync are read once.
    expect(calls).toHaveLength(7);
    expect(calls.filter((call) => call.url.searchParams.get('date_from') === '2026-05-26')).toHaveLength(4);
  });

  it('ends when the bank sends the same page again and again', async () => {
    let asked = 0;
    const { http } = fakeHttp((url) => {
      if (++asked > 50) return jsonResponse({}, 400);
      return jsonResponse(url.pathname.endsWith('/balances') ? { balances: [] } : { transactions: [], continuation_key: 'same' });
    });
    await expect(revolutConnector.fetchBalances!(context(http, secrets), { checkpoint: null, window: null, cursor: null })).rejects.toThrow('same page');
    expect(asked).toBeLessThan(5);
  });

  it('sends the user only to a page with https', async () => {
    for (const url of ['javascript:alert(1)', 'http://bank.example/allow', '/sources', undefined]) {
      await expect(revolutConnector.consent!.start(context(fakeHttp(() => jsonResponse({ url })).http, secrets), 'https://wealth.example/api/bank/callback', 'state')).rejects.toThrow('unexpected answer');
    }
  });

  it('says when it has to be allowed again, and rests when the bank has had enough', async () => {
    const start = { checkpoint: null, window: null, cursor: null };
    // Nothing is allowed yet: nothing to read.
    expect(await revolutConnector.fetchBalances!(context(noHttp), start)).toEqual([]);
    const ended = { session: JSON.stringify({ ...SESSION, access: { valid_until: '2026-06-01T00:00:00Z' } }) };
    await expect(revolutConnector.fetchBalances!(context(noHttp, ended), start)).rejects.toThrow(/Renew it/);
    const refusing = (status: number) => revolutConnector.fetchBalances!(context(fakeHttp(() => jsonResponse({}, status)).http, secrets), start);
    await expect(refusing(401)).rejects.toThrow(/Renew it/);
    await expect(refusing(429)).rejects.toMatchObject({ retryAt: new Date('2026-06-10T18:00:00.000Z') });
  });

  it('refuses a key that is none', async () => {
    await expect(revolutConnector.checkSettings!(context(noHttp, { privateKey: 'nonsense nonsense' }))).rejects.toThrow(/cannot be read/);
    await expect(revolutConnector.checkSettings!(context(noHttp))).resolves.toBeUndefined();
  });
});
