import { describe, expect, it } from 'vitest';
import { partyOf } from './party';
import { partyKey } from './spending';

// Invented people, shops and numbers in the shapes the banks write.
describe('who a bank booking was with', () => {
  it.each([
    ['Einkauf TWINT BÄCKEREI MUSTER 1234 CHF 8.40', 'Bäckerei Muster', 'twint'],
    ['Einkauf TWINT, KIOSK 12345 CHF 5.00', 'Kiosk', 'twint'],
    ['Zahlung TWINT MUSTER, ANNA CHF 20.00', 'Anna Muster', 'twint'],
    ['Zahlung TWINT Anna;+41790000000 Muster CHF 20.00', 'Anna Muster', 'twint'],
    ['Überweisung TWINT an , ANNA CHF 9.00', 'Anna', 'twint'],
    ['Gutschrift TWINT von MUSTER, ANNA SIX PAYMENT SERVICES AG CHF 12.00', 'Anna Muster', 'twint'],
    ['Einkauf SUMUP *MUSTERBAR 01.02.2026, 19:57, Visa Debit-Nr. 123456xxxxxx1234', 'Musterbar', 'card'],
    ['Einkauf 214.07 avec 01.02.2026, 19:57, Visa Debit-Nr. 123456xxxxxx1234', 'Avec', 'card'],
    ['Online Einkauf MUSTER SHOP 01.02.2026, 19:57, Visa Debit-Nr. 123456xxxxxx1234 EUR 9.00, Wechselkurs 0.95', 'Muster Shop', 'card'],
    ['Gutschrift Wechselkurs-Korrektur - neuer Kurs 0.8123 Online Einkauf MUSTER SHOP 01.02.2026, 10:00', 'Muster Shop', 'card'],
    ['Rückerstattung Einkauf, 01.02.2026, 10:00 Muster Shop, Visa Debit-Nr. 1 EUR 9.00', 'Muster Shop', 'card'],
    ['Bancomat Bezug RB Musterdorf 1 01.02.2026, 10:00, Visa Debit-Nr. 1', 'RB Musterdorf 1', 'cash'],
    ['Dauerauftrag Anna Muster CHF 50.00', 'Anna Muster', 'standing'],
    ['Zahlung Muster Telecom Postfach 1234 Zurich Bezahlt für: Anna Muster CHF 60.00', 'Muster Telecom', 'bill'],
    ['Gutschrift MUSTER AG Musterstrasse 12 1234 Musterdorf CH Lohn/Gehalt 12345678/123456 CHF 2000.00', 'Muster AG', 'salary'],
    ['E-Banking Auftrag (Kontoübertrag) Anna Muster CH00 0000 0000 0000 0000 0 CHF 5.00', 'Anna Muster', 'transfer'],
    ['Abschlussbetreffnis von 01.01.2026 bis 31.12.2026 Habenzins', 'Interest', 'interest'],
    ['Gebührenbelastung Versand', 'Bank fee', 'fee'],
  ])('%s', (note, name, by) => {
    expect(partyOf('raiffeisen', note)).toEqual({ name, by });
  });

  it('leaves out what stands for a sign the bank does not know, and keeps what it was filed under', () => {
    expect(partyOf('raiffeisen', 'Zahlung TWINT ??, ANNA,+41790000000 CHF 45.00')).toEqual({ name: 'Anna', key: 'Anna ??', by: 'twint' });
    expect(partyKey(partyOf('raiffeisen', 'Zahlung TWINT ??, ANNA,+41790000000 CHF 45.00')!)).toBe('anna ??');
    expect(partyOf('raiffeisen', 'Einkauf ?? MUSTER ???? LADEN CHF 9.00')).toMatchObject({ name: 'Muster Laden' });
    // A name with a question mark of its own, or with nothing else.
    expect(partyOf('revolut', 'Was? Muster')).toEqual({ name: 'Was? Muster', by: 'card' });
    expect(partyOf('raiffeisen', 'Zahlung TWINT ?? CHF 5.00')).toEqual({ name: '??', by: 'twint' });
  });

  it('takes the name Revolut gives', () => {
    expect(partyOf('revolut', 'Shop*muster Bar')).toEqual({ name: 'Shop muster Bar', by: 'card' });
    expect(partyOf('revolut', 'Refund from Muster Shop')).toEqual({ name: 'Muster Shop', by: 'card' });
    expect(partyOf('revolut', 'To Anna M')).toEqual({ name: 'Anna M', by: 'transfer' });
    expect(partyOf('revolut', 'For dinner, wine, From Anna M')).toEqual({ name: 'Anna M', by: 'transfer' });
    expect(partyOf('revolut', 'muster.example/eu')).toEqual({ name: 'muster.example/eu', by: 'card' });
  });

  it('names nobody for a fund, money of the own, or another source', () => {
    for (const note of ['Zeichnung 0.5, Muster Fonds Valoren-Nr. 1', 'Bardividende 5, Muster Fonds']) expect(partyOf('raiffeisen', note)).toBeNull();
    for (const note of ['Half belongs to the other person']) expect(partyOf('revolut', note)).toBeNull();
    expect(partyOf('revolut', 'Auto Top-Up by *1234')).toEqual({ name: 'Top-up', by: 'transfer' });
    expect(partyOf('revolut', 'Exchanged to BTC')).toEqual({ name: 'Exchanged to BTC', by: 'transfer' });
    // An account number and nothing else is no name.
    expect(partyOf('raiffeisen', 'Übertrag auf CH0000000000000000000')).toBeNull();
    expect(partyOf('raiffeisen', 'Übertrag auf Sparkonto CH0000000000000000000 CHF 5.00')).toEqual({ name: 'Sparkonto', by: 'transfer' });
    expect(partyOf('kraken', 'Einkauf TWINT Kiosk')).toBeNull();
    expect(partyOf('revolut', null)).toBeNull();
  });
});
