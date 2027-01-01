// Who a bank booking was with and how it was paid, read from the bank's text. Raiffeisen writes what it was in front
// ("Einkauf TWINT ...") and card, address and account numbers behind the name; Revolut gives the name alone.
import type { BankParty, PartyWay, SourceKind } from '@wealthview/shared';

const STARTS: [RegExp, PartyWay][] = [
  [/^(Online )?Einkauf TWINT,? /, 'twint'],
  [/^(Gutschrift|Zahlung|Überweisung) TWINT (von |an )?/, 'twint'],
  [/^Gutschrift Wechselkurs-Korrektur - neuer Kurs [\d.]+ (Online )?Einkauf /, 'card'],
  // Here the day stands in front of the name.
  [/^Rückerstattung (Online )?Einkauf,? (\d\d\.\d\d\.\d{4}, \d\d:\d\d )?/, 'card'],
  [/^(Online )?Einkauf /, 'card'],
  [/^Belastung, /, 'card'],
  [/^Bancomat Bezug /, 'cash'],
  [/^(E-Banking )?Dauerauftrag (an )?/, 'standing'],
  [/^SEPA LSV /, 'bill'],
  [/^E-Banking Auftrag \(eBill\) /, 'bill'],
  [/^E-Banking Auftrag (\(Kontoübertrag\) )?/, 'transfer'],
  [/^Übertrag (von|auf) /, 'transfer'],
  [/^(Gutschrift|Instant-Zahlung|Zahlung Ausland|Zahlung) /, 'transfer'],
  [/^Abschlussbetreffnis /, 'interest'],
  [/^Gebührenbelastung /, 'fee'],
];

/** Bookings of Revolut that name nobody; the text can hold the end of a card number. */
const REVOLUT_OWN: [RegExp, string][] = [
  [/^(Auto )?Top-up /i, 'Top-up'],
  [/^Exchanged to \w+$/, '$&'],
];

const REVOLUT_STARTS: [RegExp, PartyWay][] = [
  [/^(To|From) /, 'transfer'],
  // Money between own accounts, or between two people: no shop.
  [/^(?!Exchanged to |Half belongs |Balance migration)(Refund from )?/, 'card'],
];

/** Where the name ends: a day, an address, the number of an account, the amount. */
const NAME_END = [
  /\s*\d\d\.\d\d\.\d{4}\b.*$/,
  /,? Visa Debit-Nr.*$/,
  / SIX PAYMENT SERVICES AG.*$/,
  /\s(\S*(strasse|str\.|weg|gasse|platz|allee|quai)|Postfach|Bezahlt für:)(\s.*)?$/i,
  /(^| )[A-Z]{2}\d\d[\dA-Z ]{11,}.*$/,
  / (CHF|EUR|USD) [\d'.]+.*$/,
];

/** The number of a phone or a customer, between or behind the names. */
const LONG_NUMBER = /[\s,;]*(\+|\b)\d[\d ]{7,}\b[\s,;]*/g;

/** Services that take the payment for a shop and write themselves in front of its name. */
const PAID_THROUGH = /^(sumup|nyx|wal|sq|pp|paypal|zettle)\s*\*\s*/i;

/** "BÄCKEREI MUSTER AG" as "Bäckerei Muster AG"; what is not all capitals stays, but starts with one. */
function readable(name: string): string {
  if (/[a-zäöü]/.test(name)) return /^\S*\./.test(name) ? name : name.charAt(0).toUpperCase() + name.slice(1);
  return name.replace(/[\p{L}']{4,}/gu, (word) => word[0] + word.slice(1).toLowerCase());
}

function nameOf(text: string, isPerson: boolean): string {
  let name = text;
  for (const end of NAME_END) name = name.replace(end, '');
  name = name.replace(LONG_NUMBER, ' ').replace(PAID_THROUGH, '').trim();
  // "MUSTER, ANNA" is a person, last name first.
  const person = isPerson ? /^([^,]*), ([^,]+)$/.exec(name) : null;
  if (person) name = `${person[2]} ${person[1]}`;
  // An amount in front, numbers of branches, the letter of an invoice after a star.
  const short = name.replace(/^\d+\.\d\d\s+/, '').replace(/[-\s*]+\d{3,}\b/g, '').replace(/\*+\w?$/, '').replace(/[\s*]+/g, ' ').replace(/^[\s,]+|[\s,+-]+$/g, '');
  return readable(short);
}

/** Paid in a shop by card or TWINT. TWINT writes "Einkauf" for one; anything else went to a person. */
export const isShop = (party: BankParty, note: string | null) => party.by === 'card' || (party.by === 'twint' && /^(Online )?Einkauf TWINT/.test(note ?? ''));

/** What a text says never changes, and every page reads thousands of them. */
const known = { raiffeisen: new Map<string, BankParty | null>(), revolut: new Map<string, BankParty | null>() };
const MOST_KNOWN = 20_000;

/** Who a booking was with. Shared by every caller: never change it. */
export function partyOf(kind: SourceKind | null, note: string | null): BankParty | null {
  if (!note || (kind !== 'raiffeisen' && kind !== 'revolut')) return null;
  const parties = known[kind];
  let party = parties.get(note);
  if (party === undefined) {
    if (parties.size >= MOST_KNOWN) parties.clear();
    parties.set(note, (party = readParty(kind, note)));
  }
  return party;
}

function readParty(kind: keyof typeof known, note: string): BankParty | null {
  // "For dinner, From Anna": what it was for stands in front of the person.
  if (kind === 'revolut') note = note.replace(/^.*, (?=(To|From) )/, '');
  const own = kind === 'revolut' && REVOLUT_OWN.find(([text]) => text.test(note));
  if (own) return { name: own[1] === '$&' ? note : own[1], by: 'transfer' };
  const start = (kind === 'raiffeisen' ? STARTS : REVOLUT_STARTS).find(([text]) => text.test(note));
  if (!start) return null;
  const by = /\b(Lohn|Gehalt)\b/.test(note) ? 'salary' : /Bezahlt für:/.test(note) ? 'bill' : start[1];
  if (by === 'interest' || by === 'fee') return { name: by === 'interest' ? 'Interest' : 'Bank fee', by };
  const key = nameOf(note.replace(start[0], ''), by === 'twint');
  // The bank writes "??" for a sign it does not know (an emoji).
  const name = key.replace(/(^|\s)\?{2,}(?=\s|$)/g, '').trim() || key;
  return key ? { name, ...(name === key ? {} : { key }), by } : null;
}
