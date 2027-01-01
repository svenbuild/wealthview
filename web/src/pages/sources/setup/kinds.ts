// What the setup says of each kind of source.
import type { SourceDto, SourceKind } from '@wealthview/shared';
import { apiRequest } from '../../../api/client';

/** Entries by hand are no source of the server, but one of the answers to "What do you have?". */
export type SetupKind = SourceKind | 'manual';

export const WHAT: Record<SetupKind, string> = {
  kraken: 'Crypto exchange',
  revolutx: 'Revolut\'s crypto exchange',
  onekey: 'Ledger, Trezor, OneKey',
  revolut: 'Bank account',
  raiffeisen: 'Bank account in Switzerland',
  finanzeninvest: 'Brokerage account, formerly finanzen.net zero',
  manual: 'Cash, another bank, other coins',
};

/** How long the first sync takes (from the rate limits of the providers). */
const FIRST_SYNC: Partial<Record<SourceKind, string>> = {
  kraken: 'about 5 minutes for 1\u2019000 entries',
  revolutx: 'a few minutes',
  onekey: 'a few minutes',
};

export const addedText = (name: string, kind: SourceKind): string => `${name} added. Its first sync runs now${FIRST_SYNC[kind] ? `, ${FIRST_SYNC[kind]}` : ''}.`;

/** After a change of a source: its data comes now, not with the next round. */
export const syncSoon = (sourceId: string): void => void apiRequest('syncSource', { params: { sourceId }, body: {} }).catch(() => {});

export interface SetupProps {
  /** Null: not made yet. */
  source: SourceDto | null;
  /** Where the bank sends the browser back to; null: the server does not know its address. */
  returnUrl: string | null;
  /** A source was made and its setup goes on: the sheet stays and shows it. */
  onCreated(source: SourceDto): void;
  /** Something is stored: the page loads the source again. */
  onChanged(): void;
  /** All that is needed is there: the sheet closes with this message. */
  onDone(message: string): void;
}
