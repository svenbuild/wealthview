// Raiffeisen: CSV files the user picks (the history, and to close a gap) and the mails of the bank (every new booking).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { swissToUtc, type Connector, type RawAccount, type RawAsset, type RawBalance, type RawEntry, type SyncContext } from '@wealthview/shared';
import { errorMessage } from '../../errorMessage';
import { balanceOf, BOOKING_IDS, dayOfId, entriesOf, fundStarts, gapsIn, idsOf, isinOf, startOf, START_ID, wholeId, type FundStart } from './bookings';
import { readCsv, readMail, type MailBooking } from './files';
import { bankMail, countBankMails, mailboxOf, readBankMails, type MailboxDeployment, type MailboxSettings } from './mailbox';
import { accountsOfMails, asMailBooking, assign, assignedOf, keyOf, LOOK_BACK_DAYS, NO_MAILS, statusOf, withMail, withoutOld, type MailState } from './mails';

interface OwnAccount {
  iban: string;
  name: string;
  /** The files of the bank do not name it. */
  currency: string;
}
/** The currencies the bank offers accounts in. */
const CURRENCIES = ['CHF', 'EUR', 'USD', 'GBP'];

const plain = (text: unknown) => String(text ?? '').replace(/\s/g, '').toUpperCase();
const listOf = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);
const ownAccounts = (config: Record<string, unknown>): OwnAccount[] => listOf<OwnAccount>(config.accounts).map(({ iban, name, currency }) => ({ iban: plain(iban), name: String(name).trim(), currency: currency || 'CHF' }));
const accountsOf = (config: Record<string, unknown>): RawAccount[] =>
  ownAccounts(config).map(({ iban, name, currency }) => ({ externalId: iban, name, type: 'bank', chain: null, historyComplete: true, currency }));

async function readMails(folder: string): Promise<{ mails: MailBooking[]; problems: string[] }> {
  const mails: MailBooking[] = [];
  const problems: string[] = [];
  for (const file of await mailsIn(folder)) {
    try {
      const { subject, text } = JSON.parse(await readFile(join(folder, file), 'utf8')) as { subject: string; text: string };
      const mail = readMail(subject, text);
      if (mail) mails.push(mail);
    } catch (error) {
      problems.push(errorMessage(error));
    }
  }
  return { mails: mails.sort((a, b) => a.localTime.localeCompare(b.localTime)), problems };
}

/** The newest of the mails (oldest first). Of several in one minute it is the one no other goes on from. */
function lastOf(mails: MailBooking[]): MailBooking {
  const newest = mails.filter((mail) => mail.localTime === mails.at(-1)!.localTime);
  return newest.find(({ booking }) => !newest.some((next) => next.booking !== booking && next.booking.balance.minus(next.booking.amount).eq(booking.balance))) ?? newest.at(-1)!;
}

async function mailsIn(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => name.endsWith('.json')).sort();
}

export const raiffeisenConnector: Connector = {
  kind: 'raiffeisen',
  displayName: 'Raiffeisen',
  configFields: [
    {
      key: 'accounts',
      label: 'Accounts',
      type: 'list',
      help: 'They come from the files by themselves. Where another service brings the mails of the bank, the name must be the one in the E-Banking.',
      itemFields: [
        { key: 'name', label: 'Name in the E-Banking', type: 'text', required: true },
        { key: 'iban', label: 'IBAN', type: 'text', required: true, pattern: '^\\s*CH\\d{2}(\\s*[0-9A-Z]){17}\\s*$' },
        { key: 'currency', label: 'Currency', type: 'select', required: true, options: CURRENCIES.map((value) => ({ value, label: value })) },
      ],
    },
    {
      key: 'funds',
      label: 'Funds',
      type: 'list',
      help: 'What was held before the first booking. Later purchases are read from the bookings of the account that pays for them.',
      itemFields: [
        { key: 'iban', label: 'IBAN of the account that pays for them', type: 'text', required: true },
        { key: 'name', label: 'Name', type: 'text', required: true },
        { key: 'valor', label: 'Security number (Valor)', type: 'text', required: true, pattern: '^\\d{5,9}$' },
        { key: 'quantity', label: 'Shares', type: 'text', required: true, pattern: "^[\\d']+(\\.\\d+)?$" },
        { key: 'cost', label: 'Paid in CHF', type: 'text', required: true, pattern: "^[\\d']+(\\.\\d+)?$" },
      ],
    },
    { key: 'mailAddress', label: 'Mailbox', type: 'text' },
    { key: 'mailServer', label: 'Mail server (IMAP)', type: 'text' },
    { key: 'mailPort', label: 'Port', type: 'number' },
    { key: 'mailPassword', label: 'Mailbox password for WealthView', type: 'text', secret: true, noPrivateKey: true, removableAs: 'Mailbox' },
  ],

  checkConfig(config) {
    const accounts = ownAccounts(config);
    if (new Set(accounts.map((account) => account.iban)).size < accounts.length) throw new Error('An IBAN is there twice');
    const other = accounts.find((account) => !CURRENCIES.includes(account.currency));
    if (other) throw new Error(`${other.name}: pick one of the currencies ${CURRENCIES.join(', ')}`);
    mailboxOf(config, {});
    if (new Set(accounts.map((account) => account.name)).size < accounts.length) throw new Error('Two accounts have the same name');
    for (const fund of listOf<FundStart & { iban: string }>(config.funds)) {
      if (!accounts.some((account) => account.iban === plain(fund.iban))) throw new Error(`${fund.name}: this IBAN is none of the accounts`);
      isinOf(fund.valor);
    }
  },

  accountIdentity: (externalId) => externalId,

  async checkSettings(ctx, stored) {
    const mailbox = mailboxOf(ctx.config, ctx.secrets);
    if (!mailbox) return;
    // A fund or a name can be changed while the mailbox does not answer.
    if (stored && ['mailAddress', 'mailServer', 'mailPort'].every((key) => stored[key] === ctx.config[key])) return;
    if (mailbox.password === '') throw new Error('Enter the password of the mailbox');
    // A stored one goes only where it was entered for: else an open session is enough to send it to a server of one's own.
    if (stored) throw new Error('Enter the password of the mailbox again');
    await countBankMails(mailbox, deploymentOf(ctx), ctx.signal);
  },

  async test(ctx) {
    const mailbox = mailboxOf(ctx.config, ctx.secrets);
    if (mailbox) {
      const count = await countBankMails(mailbox, deploymentOf(ctx), ctx.signal);
      return { ok: true, message: count === 0 ? 'The mailbox can be read. No mail of the bank is in it yet.' : `The mailbox can be read. It holds ${count} ${count === 1 ? 'mail' : 'mails'} of the bank.` };
    }
    const folder = ctx.deployment.bankMailDir;
    if (!folder) return { ok: true, message: 'Reads the files you pick. Connect a mailbox to get new bookings by themselves.' };
    try {
      return { ok: true, message: `Reads the files you pick and the mails of the bank (${(await mailsIn(folder)).length} so far)` };
    } catch (error) {
      return { ok: false, message: `The folder with the mails cannot be read: ${errorMessage(error)}` };
    }
  },

  async listAccounts(ctx) {
    return accountsOf(ctx.config);
  },

  async *fetchEntries(ctx, start) {
    const folder = ctx.deployment.bankMailDir;
    const accounts = ownAccounts(ctx.config);
    const ibans = accounts.map((account) => account.iban);
    // Every mail each time, so one that could not be read is read again after an update; there are not many.
    const { mails: inFolder, problems } = folder ? await readMails(folder) : { mails: [], problems: [] };
    for (const name of new Set(inFolder.map((mail) => mail.account))) {
      if (!accounts.some((account) => account.name === name)) problems.push(`A mail is about the account "${name}", which is not in this source`);
    }
    const day = ctx.now().toISOString().slice(0, 10);
    const { state, config, error } = await readMailbox(ctx, accounts, mailStateOf(start.checkpoint), day);
    const assigned = assignedOf(config);
    const ibanOf = accountsOfMails(ctx, accounts, assigned, state.mails);
    const entries: RawEntry[] = [];
    const assets: RawAsset[] = [];
    const balances: RawBalance[] = [];
    const add = (found: { entries: RawEntry[]; assets: RawAsset[] }) => {
      entries.push(...found.entries);
      assets.push(...found.assets);
    };
    for (const { iban, name, currency } of accounts) {
      // Before the first file there is no balance to go on from.
      const firstDay = firstDayOf(ctx, iban);
      if (firstDay === null) continue;
      // The settings may have changed since the file was read.
      add(fundStarts(iban, firstDay, fundsOf(ctx.config, iban)));
      // What is older is part of the balance the account starts with.
      const own = together(
        inFolder.filter((mail) => mail.account === name),
        state.mails.filter((mail) => ibanOf.get(mail) === iban).map(asMailBooking),
      ).filter((mail) => mail.booking.day >= firstDay);
      if (own.length === 0) continue;
      const ids = idsOf(own.map((mail) => mail.booking), (prefix) => ctx.knownIds(iban, prefix), true);
      const found = own.map((mail, index) => entriesOf(iban, mail.booking, ids[index]!, ibans, currency));
      // What is stored stays: a file says more about a booking than its mail.
      found.filter((_item, index) => !ctx.isKnown(iban, ids[index]!)).forEach(add);
      const last = lastOf(own);
      const index = own.indexOf(last);
      // One that no file had is newer than a file of the same day.
      const until = ctx.isKnown(iban, ids[index]!) ? [] : [untilNow(ctx, last.booking.day)];
      balances.push(balanceOf(iban, last.booking, latest([swissToUtc(last.localTime) ?? '', ...until, ...found[index]!.entries.map((entry) => entry.time)]), currency));
    }
    yield { window: { from: day, to: day }, entries, assets, balances, cursor: null, windowDone: true, checkpoint: { day, ...(ctx.config.mailAddress ? { mail: withoutOld(state, assigned, day) } : {}) }, ...(config === ctx.config ? {} : { config }) };
    // The others are stored: only what is missing is said.
    if (problems.length > 0) throw new Error(`${problems.length === 1 ? 'A booking is' : 'Bookings are'} missing. ${[...new Set(problems)].join('. ')}. The CSV file of the account brings them in too.`);
    if (error) throw new Error(error);
  },

  mailbox(ctx, checkpoint) {
    return { ...statusOf(ctx, ctx.config, ownAccounts(ctx.config), mailStateOf(checkpoint)), folder: Boolean(ctx.deployment.bankMailDir) };
  },

  fileAccounts(data) {
    const text = Buffer.from(data).toString('latin1');
    if (!/^[^\w]{0,3}"?IBAN"?[;,\t]"?Booked At/.test(text)) return null;
    return [...new Set(text.match(/\bCH\d{2}[0-9A-Z]{17}\b/g) ?? [])];
  },

  /** With a mailbox its own answer says it. */
  notes(ctx) {
    if (ctx.config.mailAddress) return [];
    return ownAccounts(ctx.config).flatMap(({ iban, name }) =>
      gapsIn(ctx.knownIds(iban, BOOKING_IDS)).map(({ from, to }) => `Bookings of ${name} are missing between ${swissDay(from)} and ${swissDay(to)}. Export these days as a CSV file and add it.`),
    );
  },

  async importFile(ctx, file) {
    const files = readCsv(file.data);
    // An account is known by its file: it needs no typing.
    const listed = ownAccounts(ctx.config);
    const added = [...files.keys()].filter((iban) => !listed.some((account) => account.iban === iban)).map((iban) => ({ iban, name: newName(iban) }));
    const config = added.length === 0 ? ctx.config : { ...ctx.config, accounts: [...listOf(ctx.config.accounts), ...added] };
    const own = accountsOf(config);
    const ibans = own.map((account) => account.externalId);
    const currencies = new Map(own.map((account) => [account.externalId, account.currency!]));
    const entries: RawEntry[] = [];
    const assets: RawAsset[] = [];
    const balances: RawBalance[] = [];
    for (const [iban, bookings] of files) {
      const currency = currencies.get(iban)!;
      const ids = idsOf(bookings, (prefix) => ctx.knownIds(iban, prefix));
      const [first, last] = [bookings[0]!, bookings.at(-1)!];
      const known = firstDayOf(ctx, iban);
      // The account starts with the first booking of the first file, or of one that reaches further back.
      const reachesBack = known === null || first.day < known;
      if (reachesBack) entries.push(startOf(iban, first, currency));
      const found = [fundStarts(iban, reachesBack ? first.day : known, fundsOf(ctx.config, iban)), ...bookings.map((booking, index) => entriesOf(iban, booking, ids[index]!, ibans, currency))];
      // One by one: a call takes no more arguments than about 100,000.
      for (const item of found) {
        entries.push(...item.entries);
        assets.push(...item.assets);
      }
      // With every booking known of its last day it says more than a mail of that day; else a mail is newer.
      const newest = ctx.knownIds(iban, last.day).every((id) => ids.includes(wholeId(id)));
      const start = `${last.day}T00:00:00.000Z`;
      balances.push(balanceOf(iban, last, newest ? latest([start, untilNow(ctx, last.day)]) : start, currency));
    }
    return { accounts: own, entries, assets, balances, ...(config === ctx.config ? {} : { config }) };
  },
};

const swissDay = (day: string) => day.split('-').reverse().join('.');

/** Until a mail tells how the account is called in the E-Banking. */
const newName = (iban: string) => `Account ${iban.slice(-4)}`;

const deploymentOf = (ctx: SyncContext): MailboxDeployment => ({ allowPrivate: ctx.deployment.allowPrivateServers === true, ...ctx.deployment.mailTest });
const mailStateOf = (checkpoint: unknown): MailState => ({ ...NO_MAILS, ...(checkpoint as { mail?: MailState } | null)?.mail });

/** Mails from two places: what is in both is one booking, what one of them has twice stays twice. */
function together(a: MailBooking[], b: MailBooking[]): MailBooking[] {
  const same = ({ booking }: MailBooking) => `${booking.day}|${booking.amount.toFixed(2)}|${booking.balance.toFixed(2)}`;
  const left = new Map<string, number>();
  for (const mail of a) left.set(same(mail), (left.get(same(mail)) ?? 0) + 1);
  const more = b.filter((mail) => {
    const count = left.get(same(mail)) ?? 0;
    left.set(same(mail), count - 1);
    return count <= 0;
  });
  return more.length === 0 ? a : [...a, ...more].sort((x, y) => x.localTime.localeCompare(y.localTime));
}

/** The new mails of the bank in the user's mailbox, and the accounts they are about. What was read before a problem stays. */
async function readMailbox(ctx: SyncContext, accounts: OwnAccount[], before: MailState, today: string): Promise<{ state: MailState; config: Record<string, unknown>; error: string | null }> {
  let state = before;
  let error: string | null = null;
  const mailbox: MailboxSettings | null = mailboxOf(ctx.config, ctx.secrets);
  if (!mailbox) return { state: NO_MAILS, config: ctx.config, error };
  // Older than the files are the mails nobody needs.
  const lastDays = accounts.flatMap(({ iban }) => ctx.knownIds(iban, BOOKING_IDS).slice(-1).map(dayOfId)).sort();
  const since = new Date(Date.parse(`${lastDays[0] ?? today}T00:00:00Z`) - LOOK_BACK_DAYS * 86_400_000);
  const deployment = deploymentOf(ctx);
  const read = await readBankMails(mailbox, deployment, { cursor: state.cursor, since }, ctx.signal, async (raw) => {
    const mail = await bankMail(raw, deployment);
    state = mail ? withMail(state, mail, today) : { ...state, refused: [...state.refused, today] };
  });
  state = { ...state, cursor: read.cursor, problem: read.error?.problem ?? null };
  if (read.error) error = read.error.problem === 'password' ? 'The mailbox no longer accepts the password. Enter a new one: Edit, step 2' : read.error.message;
  const known = assignedOf(ctx.config);
  const assigned = assign(ctx, accounts, known, state.mails);
  if (Object.keys(assigned).length === Object.keys(known).length) return { state, config: ctx.config, error };
  return { state, config: withAssigned(ctx.config, assigned, state), error };
}

/** With the accounts known now; one that has no name of its own yet gets the one of the E-Banking. */
export function withAssigned(config: Record<string, unknown>, assigned: Record<string, string>, state: MailState): Record<string, unknown> {
  const names = new Map(state.mails.map((mail) => [assigned[keyOf(mail)], mail.account]));
  const accounts = listOf<OwnAccount>(config.accounts).map((account) => {
    const iban = plain(account.iban);
    return account.name === newName(iban) && names.has(iban) ? { ...account, name: names.get(iban)! } : account;
  });
  // Two accounts never have the same name.
  const isUnique = new Set(accounts.map((account) => account.name)).size === accounts.length;
  return { ...config, mailAccounts: assigned, ...(isUnique ? { accounts } : {}) };
}
export { mailStateOf };

/** Day of the first stored booking of an account; null before its first file. */
const firstDayOf = (ctx: SyncContext, iban: string): string | null => {
  const [first] = ctx.isKnown(iban, START_ID) ? ctx.knownIds(iban, BOOKING_IDS) : [];
  return first ? dayOfId(first) : null;
};
/** The end of a day, or now when it is not over. */
const untilNow = (ctx: SyncContext, day: string) => [`${day}T23:59:59.000Z`, ctx.now().toISOString()].sort()[0]!;
const fundsOf = (config: Record<string, unknown>, iban: string) => listOf<FundStart & { iban: string }>(config.funds).filter((fund) => plain(fund.iban) === iban);
const latest = (times: string[]) => [...times].sort().at(-1)!;
