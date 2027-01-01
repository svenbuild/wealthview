// Revolut bookings (as Enable Banking sends them) to entries. The currencies of one holder are one account, so an
// exchange between them is a trade; an account shared with someone else is its own one and counts half.
import Big from 'big.js';
import { FIAT_CURRENCIES, pairHint, type RawAccount, type RawBalance, type RawEntry, type SourceKind } from '@wealthview/shared';
import { decimalOf } from '../common';

export interface BankAccount {
  uid: string;
  identification_hash: string;
  /** The holder; of a shared account both: "Anna Muster & Beat Beispiel". */
  name: string;
  currency: string;
}

export interface BankTransaction {
  /** Unique; the two sides of an exchange share it. */
  entry_reference: string;
  transaction_amount: { currency: string; amount: string };
  credit_debit_indicator: 'CRDT' | 'DBIT';
  /** BOOK, or PDNG for a payment not settled yet. */
  status: string;
  booking_date: string | null;
  value_date: string | null;
  transaction_date: string | null;
  remittance_information: string[] | null;
  bank_transaction_code: { code: string | null } | null;
  exchange_rate?: { unit_currency: string | null } | null;
}

export interface BankBalances {
  balances: { balance_amount: { currency: string; amount: string } }[];
}

export interface Pocket {
  account: BankAccount;
  balances: BankBalances;
  transactions: BankTransaction[];
}

export const MAIN = 'main';
const isShared = (account: BankAccount) => account.name.includes('&');
const SHARED = 'shared:';
/** The id of an account shared with somebody else. */
export const isSharedId = (externalId: string) => externalId.startsWith(SHARED);
const accountIdOf = (account: BankAccount) => (isShared(account) ? `${SHARED}${account.identification_hash}` : MAIN);

export function accountsOf(accounts: BankAccount[]): RawAccount[] {
  const names = new Map(accounts.map((account) => [accountIdOf(account), isShared(account) ? 'Revolut shared, your half' : 'Revolut']));
  return [...names].map(([externalId, name]) => ({ externalId, name, type: 'bank', chain: null, historyComplete: true }));
}

const signed = (item: BankTransaction) => decimalOf('Revolut', item.transaction_amount.amount, 'amount').times(item.credit_debit_indicator === 'DBIT' ? -1 : 1);
const isBooked = (item: BankTransaction) => item.status === 'BOOK';
const textOf = (item: BankTransaction) => (item.remittance_information ?? []).join(', ');

/**
 * The bank names only the day. Most references start with the time in seconds (hexadecimal): taken when it fits the
 * day, else the start of the day.
 */
export function timeOf(item: BankTransaction): string {
  const day = item.booking_date ?? item.value_date ?? item.transaction_date;
  if (!day) throw new Error('A Revolut transaction has no date');
  const start = Date.parse(`${day}T00:00:00Z`);
  const inside = Number.parseInt(item.entry_reference.slice(0, 8), 16) * 1000;
  return new Date(Math.abs(inside - start) < 2 * 86_400_000 ? inside : start).toISOString();
}

/** Revolut can move an account to another of its companies: its old number paid out what the new one starts with. */
const isOldAccount = (item: BankTransaction) => item.credit_debit_indicator === 'DBIT' && textOf(item).startsWith('Balance migration');

/** An exchange of two currencies held here is a trade; one with a coin goes to Revolut X or comes from there. */
function isTrade(item: BankTransaction): boolean {
  if (item.bank_transaction_code?.code !== 'EXCHANGE') return false;
  const other = item.credit_debit_indicator === 'DBIT' ? /to (\w+)$/.exec(textOf(item))?.[1] : item.exchange_rate?.unit_currency;
  return FIAT_CURRENCIES.has(other ?? '');
}

/** Ends the id of the entry that takes the half of somebody else off a shared booking. */
export const HALF_ID = ':half';

const EXCHANGES: [RegExp, SourceKind][] = [[/kraken|payward/i, 'kraken']];

function pairOf(item: BankTransaction): string | undefined {
  const text = textOf(item);
  const code = item.bank_transaction_code?.code;
  if (code === 'TRANSFER') return pairHint('revolut');
  return exchangePair(code ?? '', text);
}

/** The card a top-up came from, the exchange a payment went to or an exchange into a coin. */
export function exchangePair(code: string, text: string): string | undefined {
  if (code === 'EXCHANGE') return pairHint('revolutx');
  if (code === 'TOPUP') return pairHint(null, /\*(\d{4})\b/.exec(text)?.[1] ?? null);
  const exchange = EXCHANGES.find(([name]) => name.test(text));
  return exchange && pairHint(exchange[1]);
}

const SINGLE_KINDS: Record<string, RawEntry['kind']> = { CHARGE: 'fee', REWARD: 'income' };

export function entriesOf(pockets: Pocket[]): RawEntry[] {
  return pockets
    .flatMap(({ account, transactions }) => transactions.filter((item) => isBooked(item) && !isOldAccount(item)).map((item) => ({ account, item })))
    .flatMap(({ account, item }): RawEntry[] => {
      const amount = signed(item);
      const code = item.bank_transaction_code?.code ?? '';
      const asset = item.transaction_amount.currency;
      const trade = isTrade(item);
      const moved = amount.lt(0) ? 'withdrawal' : 'deposit';
      const pair = trade ? undefined : pairOf(item);
      const entry: RawEntry = {
        accountExternalId: accountIdOf(account),
        externalId: `${item.entry_reference}:${asset}`,
        time: timeOf(item),
        groupId: item.entry_reference,
        kind: trade ? 'trade' : (SINGLE_KINDS[code] ?? moved),
        asset,
        amount: amount.toFixed(),
        note: textOf(item),
        ...(pair ? { pair } : {}),
        raw: item,
      };
      if (!isShared(account)) return [entry];
      const half = amount.div(2);
      if (code !== 'TOPUP' && code !== 'TRANSFER') return [{ ...entry, amount: half.toFixed() }];
      // Money between own accounts arrives in full, then half of it is the other person's (never part of a transfer).
      const other: RawEntry = { ...entry, externalId: `${entry.externalId}${HALF_ID}`, kind: 'adjustment', amount: half.neg().toFixed(), note: 'Half belongs to the other person', raw: null };
      delete other.pair;
      return [entry, other];
    })
    .sort((a, b) => a.time.localeCompare(b.time));
}

/** The booked balance: the bank has taken off payments already that it has not booked yet. */
export function balancesOf(pockets: Pocket[], time: string): RawBalance[] {
  return pockets.flatMap(({ account, balances, transactions }) => {
    const reported = balances.balances[0]?.balance_amount;
    if (!reported) return [];
    const open = transactions.filter((item) => !isBooked(item)).reduce((sum, item) => sum.plus(signed(item)), new Big(0));
    const amount = decimalOf('Revolut', reported.amount, 'balance').minus(open).div(isShared(account) ? 2 : 1);
    return [{ accountExternalId: accountIdOf(account), asset: reported.currency, amount: amount.toFixed(), time, aligned: true }];
  });
}
