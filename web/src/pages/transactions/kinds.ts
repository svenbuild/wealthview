// Readable names of entry kinds, and the kinds a user may set as an override.
import { BANK_KINDS, ENTRY_KINDS, RAW_ENTRY_KINDS, type EntryKind, type TransactionRow } from '@wealthview/shared';

export const KIND_LABELS: Record<EntryKind, string> = {
  trade: 'Trade',
  fee: 'Fee',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  transfer_in: 'Transfer in',
  transfer_out: 'Transfer out',
  income: 'Income',
  internal: 'Internal',
  adjustment: 'Adjustment',
};

/** The same for bookings of a bank. */
export const BANK_KIND_LABELS: Record<EntryKind, string> = { ...KIND_LABELS, deposit: 'In', withdrawal: 'Out', income: 'Interest and dividends' };

export const kindLabel = (row: Pick<TransactionRow, 'kind' | 'sourceKind'>) => (row.sourceKind && BANK_KINDS.has(row.sourceKind) ? BANK_KIND_LABELS : KIND_LABELS)[row.kind];

/** transfer_in/out are decided by the transfer matcher (or a confirmed pair), never set by hand. */
export const OVERRIDE_KINDS = RAW_ENTRY_KINDS;

export function isEntryKind(value: string | null): value is EntryKind {
  return (ENTRY_KINDS as readonly (string | null)[]).includes(value);
}
