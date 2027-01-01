// The user's own mailbox: what is read of it, what is believed, and what is booked. Against a mail server on this machine.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SourceResponse, SourcesResponse, TransactionsResponse } from '@wealthview/shared';
import { mailProviderOf } from '@wealthview/shared';
import { setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';
import { raiffeisenConnector } from './index';
import { isPublicAddress } from '../../http/publicAddress';
import { bankMail, mailboxOf } from './mailbox';
import { bankLetter, fakeMailServer, letter, MAILBOX, PASSWORD, resolveTxt, signed } from './mailTesting';
import { csvOf, IBANS, mailOf, type Line, type MailSpec } from './testing';

let server: Awaited<ReturnType<typeof fakeMailServer>>;
beforeAll(async () => {
  server = await fakeMailServer();
});
afterAll(() => server.close());
beforeEach(() => Object.assign(server.state, { mails: [], commands: [], password: PASSWORD, uidValidity: 7, breakAfter: Infinity, bad: null }));

const NOW = '2026-05-12T12:00:00.000Z';
const FILE: Line[] = [{ day: '2026-05-04', text: 'Gutschrift Muster AG', amount: 3000 }, { day: '2026-05-08', text: 'Einkauf TWINT BÄCKEREI', amount: -100 }];
/** 3'000 are on the account after the file. */
const PAID: MailSpec = { account: 'Alltag', day: '10.05.2026', time: '18:05', amount: '200.00', balance: "2'800.00", text: 'Zahlung Vermieter', out: true };
const CAME: MailSpec = { account: 'Alltag', day: '11.05.2026', time: '07:00', amount: '50.00', balance: "2'850.00", text: 'Gutschrift TWINT MUSTER, ANNA' };
const deliver = (raw: string, from = 'no-reply@raiffeisen.ch') => server.state.mails.push({ uid: (server.state.mails.at(-1)?.uid ?? 10) + 1, raw, from });

const deployment = () => ({ allowPrivate: true, ca: server.ca, resolveTxt });
const believed = async (raw: string) => (await bankMail(Buffer.from(raw), deployment())) !== null;

async function wealthview() {
  const parts = setup({ now: NOW, connectors: { raiffeisen: raiffeisenConnector } });
  Object.assign(parts.config, { allowPrivateServers: true, mailTest: { ca: server.ca, resolveTxt } });
  const app = await createTestServer(parts);
  const file = (iban: string, start: number, lines: Line[]) => ({ name: 'konto.csv', data: Buffer.from(csvOf(iban, start, lines)).toString('base64') });
  const create = async (lines = FILE) => ((await app.inject({ method: 'POST', url: '/api/sources', payload: { kind: 'raiffeisen', name: 'Raiffeisen', config: {}, secrets: {}, file: file(IBANS.private, 100, lines) } })).json() as SourceResponse).source;
  const source = async () => ((await app.inject({ url: '/api/sources' })).json() as SourcesResponse).sources[0]!;
  const connect = async (id: string, more = {}, mailPassword = PASSWORD) => {
    const answer = await app.inject({ method: 'PUT', url: `/api/sources/${id}`, payload: { config: { ...(await source()).config, mailAddress: MAILBOX, mailServer: 'localhost', mailPort: server.port, ...more }, secrets: { mailPassword } } });
    return { status: answer.statusCode, message: answer.statusCode === 200 ? null : (answer.json() as { message: string }).message };
  };
  const sync = async (id: string) => {
    await parts.sync.syncNow(id);
    await parts.sync.idle();
    return source();
  };
  const upload = async (id: string, iban: string, start: number, lines: Line[]) => {
    const answer = await app.inject({ method: 'POST', url: `/api/sources/${id}/import`, payload: file(iban, start, lines) });
    await parts.sync.idle();
    return answer;
  };
  const amounts = async () => ((await app.inject({ url: '/api/transactions?limit=100' })).json() as TransactionsResponse).rows.filter((row) => row.time >= '2026-05-09').map((row) => row.amount).reverse();
  const ready = async () => {
    const { id } = await create();
    await parts.sync.idle();
    await connect(id);
    return id;
  };
  return { ...parts, ...app, settings: parts.config, create, source, connect, sync, upload, amounts, ready };
}

describe('a mail of the bank', () => {
  it('counts with the signature of the bank, also of a part of its domain', async () => {
    expect(await bankMail(Buffer.from(await bankLetter(PAID)), deployment())).toEqual({ to: MAILBOX, subject: mailOf(PAID).subject, text: expect.stringContaining('Zahlung Vermieter') });
    expect(await believed(await signed(letter({ ...mailOf(PAID), from: 'info@mail.raiffeisen.ch' }), { domain: 'mail.raiffeisen.ch' }))).toBe(true);
  });

  it.each([
    ['none', () => Promise.resolve(letter(mailOf(PAID)))],
    ['what a provider wrote about it', () => Promise.resolve(letter({ ...mailOf(PAID), head: ['Authentication-Results: mx.example.org; dkim=pass header.d=raiffeisen.ch; dmarc=pass'] }))],
    ['of somebody else', () => signed(letter(mailOf(PAID)), { domain: 'example.com' })],
    ['of a domain that only looks like it', () => signed(letter({ ...mailOf(PAID), from: 'a@raiffeisen.ch.example.com' }), { domain: 'raiffeisen.ch.example.com' })],
    ['of the bank, under another sender', () => signed(letter({ ...mailOf(PAID), from: 'a@example.com' }))],
    ['with another amount since', async () => (await bankLetter(PAID)).replace('200.00 CHF', '900.00 CHF')],
    ['with another subject since', async () => (await bankLetter(PAID)).replace(/Subject: .*/, 'Subject: Gutschrift ist eingetroffen')],
    ['with a second subject before it', async () => `Subject: Gutschrift ist eingetroffen\r\n${await bankLetter(PAID)}`],
    ['that leaves out the subject', () => signed(letter(mailOf(PAID)), { headers: 'From:Date:To' })],
    ['that leaves out who it was sent to', () => signed(letter(mailOf(PAID)), { headers: 'From:Date:Subject' })],
    ['of only the first part of the text', async () => `${await signed(letter(mailOf(PAID)), { maxBodyLength: 20 })}More\r\n`],
    ['with two senders', () => signed(letter({ ...mailOf(PAID), from: 'a@raiffeisen.ch, b@raiffeisen.ch' }))],
  ])('does not count with a signature: %s', async (_name, raw) => {
    expect(await believed(await raw())).toBe(false);
  });

  it('is asked about again when the key of the bank cannot be read now', async () => {
    const down = { ...deployment(), resolveTxt: () => Promise.reject(Object.assign(new Error('x'), { code: 'ETIMEOUT' })) };
    await expect(bankMail(Buffer.from(await bankLetter(PAID)), down)).rejects.toThrow('could not be checked right now');
  });
});

describe('the mailbox', () => {
  it('needs only an address and a password at the usual providers', () => {
    expect(mailboxOf({ mailAddress: 'Anna@gmail.com' }, { mailPassword: 'abcd efgh ijkl mnop' })).toEqual({ address: 'Anna@gmail.com', password: 'abcdefghijklmnop', host: 'imap.gmail.com', port: 993 });
    for (const [address, host] of [['a@gmx.ch', 'imap.gmx.net'], ['a@bluewin.ch', 'imaps.bluewin.ch'], ['a@icloud.com', 'imap.mail.me.com'], ['a@yahoo.com', 'imap.mail.yahoo.com']]) expect(mailboxOf({ mailAddress: address }, {})!.host).toBe(host);
    // Whatever else is entered, a known address goes to its provider.
    expect(mailboxOf({ mailAddress: 'a@gmail.com', mailServer: 'evil.example.com', mailPort: 1 }, {})).toMatchObject({ host: 'imap.gmail.com', port: 993 });
    expect(mailboxOf({}, {})).toBeNull();
    for (const address of ['a@outlook.com', 'a@hotmail.ch', 'a@live.com']) expect(() => mailboxOf({ mailAddress: address }, {})).toThrow('Microsoft');
    expect(() => mailboxOf({ mailAddress: 'anna' }, {})).toThrow('not a valid email address');
    expect(() => mailboxOf({ mailAddress: 'a@example.org' }, {})).toThrow('mail server');
    expect(() => mailboxOf({ mailAddress: 'a@example.org', mailServer: 'http://x/' }, {})).toThrow('mail server');
    expect(mailProviderOf('a@example.org')).toEqual({ known: null, refused: false });
  });

  it('is in the internet, unless the server allows its own network', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::']) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ['8.8.8.8', '2001:4860:4860::8888', '172.32.0.1']) expect(isPublicAddress(ip), ip).toBe(true);
    const app = await wealthview();
    Object.assign(app.settings, { allowPrivateServers: false });
    const { id } = await app.create();
    for (const mailServer of ['localhost', '127.0.0.1']) expect((await app.connect(id, { mailServer })).message).toContain('not on the internet');
    expect(server.state.commands).toEqual([]);
    await app.app.close();
  });

  it('is only read: nothing is marked, moved or deleted, and only mails of the bank are asked for', async () => {
    const app = await wealthview();
    deliver(letter({ from: 'a@example.com', subject: 'private', text: 'private' }), 'a@example.com');
    deliver(await bankLetter(PAID));
    await app.sync(await app.ready());
    expect(await app.amounts()).toEqual(['-200']);
    const said = server.state.commands;
    expect(said.filter((command) => /^(SELECT|STORE|UID STORE|EXPUNGE|UID MOVE|UID COPY|APPEND|DELETE|CLOSE)/i.test(command))).toEqual([]);
    expect(said.some((command) => /^EXAMINE/i.test(command))).toBe(true);
    expect(said.filter((command) => /SEARCH/i.test(command)).every((command) => command.includes('raiffeisen.ch'))).toBe(true);
    expect(said.filter((command) => /FETCH/i.test(command)).every((command) => /UID FETCH 12 /i.test(command))).toBe(true);
    expect(said.filter((command) => /BODY/i.test(command)).every((command) => command.includes('BODY.PEEK'))).toBe(true);
    await app.app.close();
  });

  it('refuses a wrong password in plain words, and never shows or stores it readable', async () => {
    const app = await wealthview();
    const { id } = await app.create();
    const refused = await app.connect(id, {}, 'wrong-password-1');
    expect(refused).toEqual({ status: 400, message: 'The new settings were not saved: The mail server rejected the email address or password' });
    expect((await app.source()).config.mailAddress).toBeUndefined();
    expect((await app.connect(id)).status).toBe(200);
    // Later the provider ends it: the message says what to do, and what was known stays.
    deliver(await bankLetter(PAID));
    await app.sync(id);
    server.state.password = 'another';
    const ended = await app.sync(id);
    expect(ended).toMatchObject({ status: 'error', lastError: 'The mailbox no longer accepts the password. Enter a new one: Edit, step 2', mailbox: { problem: 'password', address: MAILBOX } });
    expect(await app.amounts()).toEqual(['-200']);
    const all = JSON.stringify([ended, app.db.prepare('SELECT * FROM source').all(), app.db.prepare('SELECT * FROM sync_state').all()]);
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(Buffer.from(PASSWORD).toString('base64'));
    await app.app.close();
  });
});

describe('from nothing to the first mail', () => {
  it('needs a file, the mailbox, and no typing of accounts', async () => {
    const app = await wealthview();
    const made = await app.create();
    expect(made.accounts.map((account) => account.name)).toEqual([`Account ${IBANS.private.slice(-4)}`]);
    expect(made.mailbox).toMatchObject({ address: null, lastMail: null, waiting: [], gaps: [] });
    await app.upload(made.id, IBANS.savings, 500, [{ day: '2026-05-01', text: 'Gutschrift', amount: 40 }]);
    expect((await app.source()).accounts).toHaveLength(2);
    await app.connect(made.id);
    expect((await app.sync(made.id)).mailbox).toMatchObject({ address: MAILBOX, lastMail: null });
    deliver(await bankLetter(PAID));
    // The balance before it is the one of the first account: nobody is asked, and it has its name now.
    const first = await app.sync(made.id);
    expect(first.mailbox).toMatchObject({ lastMail: '2026-05-10T18:05', waiting: [], gaps: [], refused: 0, problem: null });
    await app.sync(made.id);
    expect((await app.source()).accounts.map((account) => account.name)).toEqual(['Alltag', `Account ${IBANS.savings.slice(-4)}`]);
    deliver(await bankLetter(CAME));
    await app.sync(made.id);
    expect(await app.amounts()).toEqual(['-200', '50']);
    await app.app.close();
  });

  it('stores nothing when the first file is none of the bank', async () => {
    const app = await wealthview();
    const answer = await app.inject({ method: 'POST', url: '/api/sources', payload: { kind: 'raiffeisen', name: 'R', config: {}, secrets: {}, file: { name: 'x.csv', data: Buffer.from('a;b').toString('base64') } } });
    expect(answer.statusCode).toBe(400);
    expect((answer.json() as { message: string }).message).toContain('not a Raiffeisen account file');
    expect(await app.source()).toBeUndefined();
    await app.app.close();
  });

  it('asks which account it is when the balance does not say it, and remembers the answer', async () => {
    const app = await wealthview();
    const id = await app.ready();
    // Two bookings nobody told about are missing before it.
    deliver(await bankLetter({ ...PAID, balance: "1'111.00" }));
    const asked = await app.sync(id);
    expect(asked.mailbox!.waiting).toEqual([{ key: `Alltag|${MAILBOX}`, name: 'Alltag', balance: '1111', day: '2026-05-10' }]);
    expect(await app.amounts()).toEqual([]);
    const tell = (key: string, iban: string) => app.inject({ method: 'PUT', url: `/api/sources/${id}/mail-account`, payload: { key, iban } });
    expect((await tell('Other|x', IBANS.private)).statusCode).toBe(400);
    expect((await tell(`Alltag|${MAILBOX}`, IBANS.funds)).statusCode).toBe(400);
    expect((await tell(`Alltag|${MAILBOX}`, IBANS.private)).statusCode).toBe(200);
    await app.sync(id);
    // Booked, and the page says between which days something is missing.
    expect(await app.amounts()).toEqual(['-200']);
    expect((await app.source()).mailbox).toMatchObject({ waiting: [], gaps: [{ iban: IBANS.private, from: '2026-05-08', to: '2026-05-10' }] });
    // The file brings them, and all is well.
    await app.upload(id, IBANS.private, 100, [...FILE, { day: '2026-05-09', text: 'Einkauf Muster', amount: -1689 }, { day: '2026-05-10', text: 'Zahlung Vermieter', amount: -200 }]);
    expect((await app.source()).mailbox!.gaps).toEqual([]);
    expect(await app.amounts()).toEqual(['-1689', '-200']);
    await app.app.close();
  });
});

describe('which account a mail is about', () => {
  it('is not told by a balance in the middle of a day', async () => {
    const app = await wealthview();
    // The first account ends at 3'000. The second one held as much only between two bookings of its last day.
    const { id } = await app.create([{ day: '2026-05-08', text: 'Gutschrift', amount: 2900 }, { day: '2026-05-08', text: 'Einkauf Muster', amount: -500 }]);
    await app.upload(id, IBANS.savings, 1000, [{ day: '2026-05-08', text: 'Gutschrift', amount: 40 }]);
    await app.connect(id);
    deliver(await bankLetter(PAID));
    expect((await app.sync(id)).mailbox!.waiting).toHaveLength(1);
    expect(await app.amounts()).toEqual([]);
    await app.app.close();
  });

  it('can be answered late: an old mail is booked too', async () => {
    const app = await wealthview();
    const id = await app.ready();
    deliver(await bankLetter({ ...PAID, balance: "1'111.00" }));
    await app.sync(id);
    app.settings.now = () => new Date('2026-08-01T12:00:00.000Z');
    await app.inject({ method: 'PUT', url: `/api/sources/${id}/mail-account`, payload: { key: `Alltag|${MAILBOX}`, iban: IBANS.private } });
    await app.sync(id);
    expect(await app.amounts()).toEqual(['-200']);
    await app.app.close();
  });

  it('is asked again when that account is no longer in the source', async () => {
    const app = await wealthview();
    const id = await app.ready();
    deliver(await bankLetter({ ...PAID, balance: "1'111.00" }));
    await app.sync(id);
    await app.upload(id, IBANS.savings, 500, [{ day: '2026-05-01', text: 'Gutschrift', amount: 40 }]);
    await app.inject({ method: 'PUT', url: `/api/sources/${id}/mail-account`, payload: { key: `Alltag|${MAILBOX}`, iban: IBANS.savings } });
    await app.sync(id);
    const { config } = await app.source();
    await app.connect(id, { accounts: (config.accounts as { iban: string }[]).filter((account) => account.iban !== IBANS.savings) });
    expect((await app.sync(id)).mailbox!.waiting).toHaveLength(1);
    await app.app.close();
  });
});

describe('two accounts with the same name in the E-Banking', () => {
  it('get each their own bookings', async () => {
    const app = await wealthview();
    const id = await app.ready();
    await app.upload(id, IBANS.savings, 500, [{ day: '2026-05-01', text: 'Gutschrift', amount: 40 }]);
    deliver(await bankLetter(PAID));
    await app.sync(id);
    // Same name, but it goes on from the 540 of the other account; so does the next one.
    deliver(await bankLetter({ ...CAME, amount: '40.00', balance: '500.00', out: true, text: 'Zahlung Muster' }));
    deliver(await bankLetter({ ...CAME, time: '09:00', amount: '1.00', balance: '501.00' }));
    deliver(await bankLetter({ ...CAME, time: '10:00' }));
    for (let i = 0; i < 2; i++) await app.sync(id);
    const accounts = (await app.source()).accounts;
    const rows = ((await app.inject({ url: '/api/transactions?limit=100' })).json() as TransactionsResponse).rows.filter((row) => row.time >= '2026-05-09');
    const of = (iban: string) => rows.filter((row) => row.accountId === accounts.find((account) => account.externalId === iban)!.id).map((row) => row.amount).sort();
    expect([of(IBANS.private), of(IBANS.savings)]).toEqual([['-200', '50'], ['-40', '1']]);
    expect((await app.source()).mailbox).toMatchObject({ gaps: [], waiting: [] });
    await app.app.close();
  });
});

describe('a bad mail server', () => {
  it.each(['endless', 'huge'] as const)('that is %s ends with a plain message', async (bad) => {
    const app = await wealthview();
    const id = await app.ready();
    app.settings.mailTest!.timeoutMs = 1500;
    deliver(await bankLetter(PAID));
    server.state.bad = bad;
    const began = Date.now();
    await app.sync(id);
    expect(Date.now() - began).toBeLessThan(4000);
    expect((await app.source()).mailbox!.problem).toBe('server');
    server.state.bad = null;
    await app.sync(id);
    expect(await app.amounts()).toEqual(['-200']);
    await app.app.close();
  });

  it('that floods the server with numbers is left at once', async () => {
    const app = await wealthview();
    const { id } = await app.create();
    server.state.bad = 'flood';
    expect((await app.connect(id)).message).toContain('did not respond');
    await app.app.close();
  });

  it('that hangs up has no bad certificate', async () => {
    const app = await wealthview();
    const { id } = await app.create();
    server.state.bad = 'hangUp';
    expect((await app.connect(id)).message).toContain('did not respond');
    await app.app.close();
  });

  it('that refuses the search is no empty mailbox', async () => {
    const app = await wealthview();
    const { id } = await app.create();
    server.state.bad = 'noSearch';
    expect((await app.connect(id)).message).toContain('did not respond');
    await app.app.close();
  });

  it('keeps nobody from changing something else', async () => {
    const app = await wealthview();
    const id = await app.ready();
    server.state.password = 'another one now';
    const config = { ...(await app.source()).config, funds: [{ iban: IBANS.private, name: 'Muster Fonds', valor: '1234567', quantity: '10', cost: '1000' }] };
    expect((await app.inject({ method: 'PUT', url: `/api/sources/${id}`, payload: { config } })).statusCode).toBe(200);
    expect((await app.connect(id)).message).toContain('rejected the email address or password');
    await app.app.close();
  });

  it('gives its stored password to no other server or address', async () => {
    const app = await wealthview();
    const id = await app.ready();
    const other = await fakeMailServer();
    app.settings.mailTest = { ca: other.ca, resolveTxt };
    const { config } = await app.source();
    for (const change of [{ mailPort: other.port }, { mailServer: '127.0.0.1', mailPort: other.port }, { mailAddress: 'other@example.org' }]) {
      const answer = await app.inject({ method: 'PUT', url: `/api/sources/${id}`, payload: { config: { ...config, ...change } } });
      expect(answer.statusCode).toBe(400);
      expect((answer.json() as { message: string }).message).toContain('Enter the mailbox password again');
    }
    expect(other.state.commands).toEqual([]);
    expect((await app.source()).config).toEqual(config);
    await other.close();
    await app.app.close();
  });
});

describe('what goes wrong', () => {
  it('does not book a forged one, says so, and books the real ones around it', async () => {
    const app = await wealthview();
    deliver(await bankLetter(PAID));
    deliver(letter(mailOf({ ...CAME, amount: '9000.00', balance: "11'800.00" })));
    deliver((await bankLetter(CAME)).replace('50.00 CHF', '5000.00 CHF'));
    deliver(await bankLetter(CAME));
    const after = await app.sync(await app.ready());
    expect(await app.amounts()).toEqual(['-200', '50']);
    expect(after.mailbox!.refused).toBe(2);
    await app.app.close();
  });

  it('books the same mail once, two of one minute both, and one that is in the folder too once', async () => {
    const app = await wealthview();
    const twin: MailSpec = { ...PAID, amount: '20.00', balance: "2'780.00", text: 'Zahlung Strom' };
    for (const spec of [PAID, PAID, twin]) deliver(await bankLetter(spec));
    const id = await app.ready();
    await app.sync(id);
    expect((await app.amounts()).sort()).toEqual(['-20', '-200']);
    // The server numbers its mails anew: all of them are read again, nothing is booked again.
    server.state.uidValidity = 8;
    await app.sync(id);
    expect(await app.amounts()).toHaveLength(2);
    // Another service of the server brings the same ones as files, and one more.
    const folder = mkdtempSync(join(tmpdir(), 'wv-both-'));
    [PAID, twin, { ...CAME, balance: "2'830.00" }].forEach((spec, index) => writeFileSync(join(folder, `${index}.json`), JSON.stringify(mailOf(spec))));
    Object.assign(app.settings, { bankMailDir: folder });
    await app.sync(id);
    await app.sync(id);
    rmSync(folder, { recursive: true, force: true });
    expect((await app.amounts()).sort()).toEqual(['-20', '-200', '50']);
    await app.app.close();
  });

  it('goes on where the connection broke off', async () => {
    const app = await wealthview();
    deliver(await bankLetter(PAID));
    deliver(await bankLetter(CAME));
    const id = await app.ready();
    server.state.commands.length = 0;
    server.state.breakAfter = 1;
    const broken = await app.sync(id);
    if (broken.status !== 'error') throw new Error(JSON.stringify(broken));
    expect(broken.lastError).toContain('did not respond');
    server.state.breakAfter = Infinity;
    expect((await app.sync(id)).status).toBe('ok');
    expect(await app.amounts()).toEqual(['-200', '50']);
    await app.app.close();
  });

  it('stops telling about a forged one after two weeks', async () => {
    const app = await wealthview();
    const id = await app.ready();
    deliver(letter(mailOf(PAID)));
    expect((await app.sync(id)).mailbox!.refused).toBe(1);
    app.settings.now = () => new Date('2026-05-30T12:00:00.000Z');
    expect((await app.sync(id)).mailbox!.refused).toBe(0);
    await app.app.close();
  });

  it('says that only German is understood', async () => {
    const app = await wealthview();
    deliver(await signed(letter({ subject: 'Raiffeisen e-banking - Débit effectué', text: 'Bonjour\n\n  Compte: "Privé"\n  Montant: 12.00 CHF' })));
    deliver(await signed(letter({ subject: 'Ihr Hypothekarzins', text: 'Guten Tag\nab 1.20 % pro CHF 100' })));
    expect((await app.sync(await app.ready())).mailbox).toMatchObject({ unread: 1, refused: 0, waiting: [] });
    await app.app.close();
  });
});
