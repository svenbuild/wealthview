// What a booking of a bank was: money earned, spent (and on what), put into investments, or only moved between own
// accounts. Every booking is exactly one of them, so spending and investments together are all that went out.
import { HELD_BEFORE_NOTE, type BankParty, type Entry } from '@wealthview/shared';
import { categoryOf, isInvesting, isOwnBank } from './categories';

export type MoneyUse = { kind: 'in' | 'invested' | 'own' } | { kind: 'spent'; category: string };

/** Shops are known by their name, however it is written. */
export const partyKey = (party: BankParty) => (party.key ?? party.name).toLowerCase();

interface Facts {
  party: BankParty | null;
  /** The other side of a matched transfer: an account of a bank, or one with investments. */
  otherSide: 'bank' | 'invested' | null;
  /** The category the user gave a shop. */
  chosen: ReadonlyMap<string, string>;
}

/** Picked by the user for somebody who is themselves: a move, no spending. */
export const NO_SPENDING = 'own';

const OWN_MOVE = /^(Übertrag (von|auf) |E-Banking Auftrag \(Kontoübertrag\) )/;

export function useOf(entry: Entry, { party, otherSide, chosen }: Facts): MoneyUse {
  if (entry.note === HELD_BEFORE_NOTE) return { kind: 'own' };
  if (otherSide) return { kind: otherSide === 'bank' ? 'own' : 'invested' };
  // A fund bought at the bank, its dividend and its fees.
  if (entry.kind === 'trade' || entry.ofAsset) return { kind: 'invested' };
  const own = party ? chosen.get(partyKey(party)) : undefined;
  if (own === NO_SPENDING) return { kind: 'own' };
  // The bank names the source it went to, or came from, but no booking there fits. What Revolut sends to somebody at
  // Revolut can be for a person as well as for an own account there: without the other side it was a person.
  const hint = own ? undefined : entry.pair?.split(':')[0];
  const toPerson = hint === 'revolut' && /(^|, )(To|From) /.test(entry.note ?? '');
  if (hint !== undefined && !toPerson) return { kind: hint === '' || hint === 'raiffeisen' || hint === 'revolut' ? 'own' : 'invested' };
  if (!own && OWN_MOVE.test(entry.note ?? '')) return { kind: 'own' };
  if (!own && party && isInvesting(party)) return { kind: 'invested' };
  if (!own && party && isOwnBank(party)) return { kind: 'own' };
  // What a shop gives back was never spent.
  if (!entry.amount.startsWith('-') && party?.by !== 'card') return { kind: 'in' };
  return { kind: 'spent', category: own ?? categoryOf(party, entry.note) };
}
