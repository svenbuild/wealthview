// What one operation was, in words and one amount: its rows (a purchase with its payment and fees, both sides of a
// transfer, the rewards of a day) become one line of the list.
import { BANK_KINDS, isFuturesPosition, operationNote, type DisplayCurrency, type Operation, type PartyWay, type TransactionRow } from '@wealthview/shared';
import type { IconName } from '../../components/layout/icons';
import { isFiat } from '../../components/coins';
import { kindLabel } from './kinds';

interface Amount {
  amount: number;
  symbol: string;
}

export interface OperationLine {
  /** The row its sheet opens with. */
  main: TransactionRow;
  title: string;
  /** What the user wrote about it. */
  note: string | null;
  /** A sign for how money moved; else the logo of `main`'s asset. */
  icon: IconName | null;
  /** Where: the accounts, and how a bank did it. */
  place: string;
  fee: Amount | null;
  amount: Amount;
  /** The sign says which way it went; a move between own accounts has none. */
  signed: boolean;
  /** What was paid or received for it, else its value in the shown currency. */
  second: Amount | null;
}

const WAYS: Record<PartyWay, { icon: IconName; label: string }> = {
  card: { icon: 'Card', label: 'card' },
  twint: { icon: 'Phone', label: 'TWINT' },
  standing: { icon: 'Sync', label: 'standing order' },
  bill: { icon: 'Taxes', label: 'bill' },
  cash: { icon: 'Cash', label: 'cash' },
  salary: { icon: 'Broker', label: 'salary' },
  transfer: { icon: 'Activity', label: 'bank transfer' },
  interest: { icon: 'Savings', label: 'interest' },
  fee: { icon: 'Taxes', label: 'fee' },
};

const isOut = (row: TransactionRow) => row.amount.startsWith('-');
const isMoney = (row: TransactionRow) => isFiat(row.symbol);
const isBank = (row: TransactionRow) => row.sourceKind !== null && BANK_KINDS.has(row.sourceKind);
const symbols = (rows: TransactionRow[]) => [...new Set(rows.map((row) => row.symbol))].join(', ');

/** Added up in its own unit; of several units their value. Null for nothing, or without a price. */
function sum(rows: TransactionRow[], currency: DisplayCurrency): Amount | null {
  if (rows.length === 0) return null;
  const bySymbol = new Map<string, number>();
  for (const row of rows) bySymbol.set(row.symbol, (bySymbol.get(row.symbol) ?? 0) + Number(row.amount));
  const left = [...bySymbol].filter(([, amount]) => Math.abs(amount) > 1e-9);
  if (left.length === 0) return null;
  if (left.length === 1) return { symbol: left[0]![0], amount: left[0]![1] };
  if (rows.some((row) => row.value === null)) return null;
  return { symbol: currency, amount: rows.reduce((total, row) => total + row.value!, 0) };
}

const positive = (amount: Amount | null) => amount && { ...amount, amount: Math.abs(amount.amount) };

export function describe({ rows }: Pick<Operation, 'rows'>, currency: DisplayCurrency): OperationLine {
  // What is left out of every number says nothing about the rest.
  const counted = rows.some((row) => !row.override?.ignored) ? rows.filter((row) => !row.override?.ignored) : rows;
  const fees = counted.filter((row) => row.kind === 'fee' && isOut(row));
  // What a transfer lost on its way is a fee nobody booked: the fee of a card, or of the network.
  const lost = counted.flatMap((row) => (row.transfer?.fee ? [{ ...row, amount: `-${row.transfer.fee}`, value: row.value === null ? null : (row.value * Number(row.transfer.fee)) / Math.abs(Number(row.amount)) }] : []));
  const fee = fees.length < counted.length ? positive(sum([...fees, ...lost], currency)) : null;
  const valueOf = (row: TransactionRow): Amount | null => (row.symbol === currency || row.value === null ? null : { symbol: currency, amount: row.value });
  const line = (main: TransactionRow, rest: Partial<OperationLine> & { title: string }): OperationLine => ({
    main,
    note: operationNote(rows.map((row) => row.userNote)) || null,
    icon: null,
    place: main.accountName,
    fee,
    amount: { symbol: main.symbol, amount: Number(main.amount) },
    signed: true,
    second: valueOf(main),
    ...rest,
  });

  const trades = counted.filter((row) => row.kind === 'trade');
  const goods = trades.filter((row) => !isMoney(row));
  const small = counted.every((row) => row.kind === 'adjustment' || row.kind === 'fee' || row.kind === 'income' || row.kind === 'trade');
  if (small && counted.some((row) => row.note?.startsWith('Futures')) && !counted.some((row) => isFuturesPosition(row.assetId))) {
    const total = sum(counted, currency);
    return line(counted[0]!, { title: 'Futures, costs and gains', icon: 'Futures', fee: null, amount: total ?? { symbol: currency, amount: 0 }, second: null });
  }
  // A view can leave the other side of a trade out: a fund bought at a bank is in "Invest" without its money.
  if (goods.length > 0 || (trades.some(isOut) && trades.some((row) => !isOut(row)))) {
    const bought = goods.filter((row) => !isOut(row));
    const sold = goods.filter(isOut);
    // What money went in or came out in the end: what only passed through adds up to nothing.
    const money = counted.filter((row) => isMoney(row) && row.kind !== 'deposit' && row.kind !== 'withdrawal');
    const from = counted.filter((row) => row.kind === 'transfer_out').map((row) => row.accountName);
    const place = from.length > 0 && from[0] !== trades[0]!.accountName ? `${from[0]!} to ${trades[0]!.accountName}` : trades[0]!.accountName;
    if (bought.length > 0 && sold.length > 0) return line(bought[0]!, { title: `Swapped ${symbols(sold)} for ${symbols(bought)}`, place, second: sum(sold, currency) });
    if (bought.length > 0) return line(bought[0]!, { title: `Bought ${symbols(bought)}`, place, amount: sum(bought, currency) ?? { symbol: bought[0]!.symbol, amount: 0 }, second: positive(sum(money, currency) ?? valueOf(bought[0]!)) });
    if (sold.length > 0) return line(sold[0]!, { title: `Sold ${symbols(sold)}`, place, amount: sum(sold, currency) ?? { symbol: sold[0]!.symbol, amount: 0 }, second: positive(sum(money, currency) ?? valueOf(sold[0]!)) });
    const into = trades.find((row) => !isOut(row))!;
    const given = trades.find(isOut)!;
    return line(into, { title: `Changed ${given.symbol} to ${into.symbol}`, icon: 'Activity', second: { symbol: given.symbol, amount: Number(given.amount) } });
  }

  const sent = counted.find((row) => row.kind === 'transfer_out');
  const arrived = counted.find((row) => row.kind === 'transfer_in');
  if (sent && arrived) {
    const amount = { symbol: arrived.symbol, amount: Math.abs(Number(sent.amount)) };
    return line(sent, { title: `${sent.accountName} to ${arrived.accountName}`, icon: isMoney(sent) ? 'Activity' : null, place: 'Own transfer', amount, signed: false, second: positive(valueOf(sent)) });
  }

  const rewards = counted.filter((row) => row.kind === 'income');
  if (rewards.length > 0) {
    const [first] = rewards as [TransactionRow];
    const several = new Set(rewards.map((row) => row.symbol)).size > 1;
    const title = first.ofSymbol ? `Dividend ${first.ofSymbol}` : isMoney(first) ? 'Interest' : several ? 'Rewards' : `Reward ${first.symbol}`;
    const worth: Amount = { symbol: currency, amount: rewards.reduce((total, row) => total + (row.value ?? 0), 0) };
    const total = several ? worth : (sum(rewards, currency) ?? { symbol: first.symbol, amount: 0 });
    return line(first, { title, icon: first.ofSymbol || !isMoney(first) ? null : 'Savings', place: several ? `${first.accountName}, ${symbols(rewards)}` : first.accountName, amount: total, second: several || first.symbol === currency || rewards.some((row) => row.value === null) ? null : worth });
  }

  const main = counted.find((row) => row.kind !== 'fee' && row.kind !== 'adjustment') ?? counted.find((row) => row.kind !== 'fee') ?? counted[0]!;
  if (counted.every((row) => row.kind === 'internal') && counted.length > 1) {
    return line(main, { title: `${main.symbol} moved within ${main.sourceName}`, amount: { symbol: main.symbol, amount: Math.abs(Number(main.amount)) }, signed: false, second: positive(valueOf(main)) });
  }
  if (isFuturesPosition(main.assetId)) return line(main, { title: `${main.symbol} ${main.note?.endsWith('closed') ? 'closed' : 'position changed'}`, second: null });
  if (isBank(main) && isMoney(main)) {
    // Half of a shared booking belongs to somebody else: a row of its own, against the booking.
    const own = sum(counted.filter((row) => row.symbol === main.symbol), currency) ?? { symbol: main.symbol, amount: 0 };
    const shared = counted.some((row) => row.kind === 'adjustment') && main.kind !== 'adjustment';
    const party = main.kind === 'fee' ? ({ name: 'Bank fee', by: 'fee' } as const) : main.party;
    const way = party ? WAYS[party.by] : null;
    return line(main, {
      title: party?.name ?? kindLabel(main),
      icon: way?.icon ?? 'Activity',
      place: [main.accountName, way && !['fee', 'interest'].includes(way.label) ? way.label : null, shared ? 'your half' : null].filter(Boolean).join(', '),
      amount: own,
      second: own.symbol === currency || main.value === null || Number(main.amount) === 0 ? null : { symbol: currency, amount: (main.value * own.amount) / Number(main.amount) },
    });
  }
  return line(main, { title: `${kindLabel(main)} ${main.symbol}`, fee: main.kind === 'fee' ? null : fee });
}
