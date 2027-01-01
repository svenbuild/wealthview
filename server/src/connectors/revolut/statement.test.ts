// The statements of the Revolut app. Invented data in Revolut's format.
import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import type { ImportResult } from '@wealthview/shared';
import { fakeHttp, jsonResponse } from '../../prices/testSupport';
import { silentLog } from '../../testServer';
import { revolutConnector } from './index';
import { isStatementFile, replacedBy } from './statement';

const HEAD = 'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance';
const file = (...lines: string[]) => Buffer.from([HEAD, ...lines].join('\n'));
const CHF = [
  'Topup,Current,2026-05-01 10:00:00,2026-05-01 10:00:02,Top-up by *5555,200.00,0.00,CHF,COMPLETED,250.00',
  'Card Payment,Current,2026-05-02 09:00:00,2026-05-04 03:00:00,Beispiel Laden,-20.00,0.00,CHF,COMPLETED,130.00',
  'Exchange,Current,2026-05-03 08:00:00,2026-05-03 08:00:00,Exchanged to EUR,-99.00,1.00,CHF,COMPLETED,150.00',
  'Card Payment,Current,2026-05-09 09:00:00,,Not settled,-7.00,0.00,CHF,PENDING,',
  'Card Payment,Current,2026-05-05 09:00:00,2026-05-05 09:00:01,Taken back,-5.00,0.00,CHF,REVERTED,',
];
const EUR = ['Exchange,Current,2026-05-03 08:00:00,2026-05-03 08:00:00,Exchanged to EUR,100.00,0.00,EUR,COMPLETED,100.00'];

/** Reads files one after the other, like the server: what was stored is known to the next. */
async function read(...files: Buffer[]) {
  const stored = new Map<string, { account: string; amount: string; asset: string; kind: string; note?: string; pair?: string; groupId: string }>();
  let config: Record<string, unknown> = {};
  let last!: ImportResult;
  for (const data of files) {
    last = await revolutConnector.importFile!(
      {
        config, deployment: { esploraUrl: null }, secrets: {}, http: fakeHttp(() => jsonResponse({}, 500)).http, now: () => new Date('2026-06-10T12:00:00.000Z'), log: silentLog, signal: new AbortController().signal,
        isKnown: (account, id) => stored.has(`${account} ${id}`),
        knownIds: (account, prefix) => [...stored.keys()].filter((key) => key.startsWith(`${account} ${prefix}`)).map((key) => key.slice(account.length + 1)),
        bookingsWith: () => [],
      },
      { name: 'account-statement.csv', data },
    );
    config = last.config!;
    for (const entry of last.entries) stored.set(`${entry.accountExternalId} ${entry.externalId}`, { ...entry, account: entry.accountExternalId });
  }
  const sum = (asset: string, account = 'main') => [...stored.values()].filter((entry) => entry.asset === asset && entry.account === account).reduce((total, entry) => total.plus(entry.amount), new Big(0)).toFixed(2);
  return { stored, sum, last, config };
}

describe('statements', () => {
  it('become entries, with what was there before, the fee taken off and nothing that is not booked', async () => {
    const { stored, sum, last } = await read(file(...CHF));
    expect([...stored.values()].map((entry) => [entry.kind, entry.amount, entry.note, entry.pair])).toEqual([
      ['deposit', '50', 'Held before the first booking', undefined],
      ['deposit', '200', 'Top-up by *5555', ':5555:'],
      ['trade', '-100', 'Exchanged to EUR', undefined],
      ['withdrawal', '-20', 'Beispiel Laden', undefined],
    ]);
    expect(sum('CHF')).toBe('130.00');
    expect(last.balances).toMatchObject([{ asset: 'CHF', amount: '130', accountExternalId: 'main' }]);
  });

  it('count nothing twice when a file comes again, overlaps or reaches further back', async () => {
    const earlier = 'Topup,Current,2026-04-01 10:00:00,2026-04-01 10:00:00,Top-up by *5555,30.00,0.00,CHF,COMPLETED,50.00';
    for (const order of [[file(...CHF), file(...CHF)], [file(...CHF), file(earlier, ...CHF)], [file(earlier, ...CHF), file(...CHF.slice(1))], [file(...CHF.slice(1)), file(earlier, CHF[0]!)]]) {
      expect((await read(...order)).sum('CHF')).toBe('130.00');
    }
  });

  it('make one trade of an exchange whose sides come in two files', async () => {
    const { stored, sum } = await read(file(...CHF), file(...EUR));
    const sides = [...stored.values()].filter((entry) => entry.kind === 'trade');
    expect(sides.map((entry) => [entry.asset, entry.amount])).toEqual([['CHF', '-100'], ['EUR', '100']]);
    expect(new Set(sides.map((entry) => entry.groupId)).size).toBe(1);
    expect(sum('EUR')).toBe('100.00');
  });

  it('send money that went into a coin to Revolut X, and keep savings apart', async () => {
    const { stored, last } = await read(file(
      'Exchange,Current,2026-05-01 10:00:00,2026-05-01 10:00:00,Exchanged to BTC,-10.00,0.00,CHF,COMPLETED,90.00',
      'Transfer,Current,2026-05-02 10:00:00,2026-05-02 10:00:00,To CHF Savings,-40.00,0.00,CHF,COMPLETED,50.00',
      'Transfer,Savings,2026-05-02 10:00:00,2026-05-02 10:00:00,To CHF Savings,40.00,0.00,CHF,COMPLETED,40.00',
      'Interest,Savings,2026-05-03 10:00:00,2026-05-03 10:00:00,Interest earned,0.10,0.00,CHF,COMPLETED,40.10',
    ));
    expect([...stored.values()].filter((entry) => !entry.note?.startsWith('Held')).map((entry) => [entry.account, entry.kind, entry.pair])).toEqual([
      ['main', 'withdrawal', 'revolutx::'],
      ['main', 'withdrawal', '::'],
      ['statement:savings', 'deposit', '::'],
      ['statement:savings', 'income', undefined],
    ]);
    expect(last.accounts.map((account) => account.name)).toEqual(['Revolut', 'Revolut Savings']);
  });

  it('are known in another language too, by what their columns hold', async () => {
    const german = Buffer.from('Art,Produkt,Datum des Beginns,Datum des Abschlusses,Beschreibung,Betrag,Gebühr,Währung,State,Kontostand\nKartenzahlung,Aktuell,2026-05-02 09:00:00,2026-05-04 03:00:00,Bäckerei,-20.00,0.00,CHF,ABGESCHLOSSEN,130.00');
    expect((await read(german)).sum('CHF')).toBe('130.00');
  });

  it('say what to do when Excel changed them or they are something else', async () => {
    await expect(read(file(CHF[0]!.replace('2026-05-01 10:00:00', '01.05.2026 10:00')))).rejects.toThrow(/exactly as downloaded/);
    await expect(read(file())).rejects.toThrow(/no transactions/);
    await expect(read(Buffer.from('IBAN;Booked At;Text\n'))).rejects.toThrow(/not a Revolut file/);
    expect(isStatementFile(Buffer.from('a,b\n1,2'))).toBe(false);
  });
});

it('gives way to the bookings of the bank itself, but keeps what is older', () => {
  const ids = ['csv:2026-01-01T00:00:00.000Z:CHF:0', 'csv:2026-05-01T10:00:00.000Z:CHF:0', 'csv:start:CHF'];
  expect(replacedBy('2025-01-01T00:00:00.000Z', ids)).toEqual(ids);
  expect(replacedBy('2026-05-01T10:00:00.000Z', ids)).toEqual([ids[1]]);
});
