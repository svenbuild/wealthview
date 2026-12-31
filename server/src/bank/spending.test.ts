import { HELD_BEFORE_NOTE, pairHint, type Entry } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { categoryOf } from './categories';
import { partyOf } from './party';
import { useOf } from './spending';

const entry = (note: string, amount: string, changes: Partial<Entry> = {}): Entry => ({
  id: 'x', accountId: 'a', externalId: 'x', time: '2026-03-01T00:00:00.000Z', groupId: 'x', kind: amount.startsWith('-') ? 'withdrawal' : 'deposit', assetId: 'CHF', amount, txHash: null, quoteChf: null, note, ...changes,
});
const use = (item: Entry, otherSide: 'bank' | 'invested' | null = null, chosen = new Map<string, string>()) => useOf(item, { party: partyOf('raiffeisen', item.note), otherSide, chosen });

describe('what a booking of a bank was', () => {
  it.each([
    ['Einkauf TWINT COOP-1234 MUSTERDORF CHF 8.40', 'food'],
    ['Einkauf Bäckerei Muster 01.02.2026, 10:00, Visa', 'food'],
    ['Einkauf TWINT SBB EASYRIDE CHF 4.00', 'transport'],
    ['Online Einkauf Digitec Galaxus 01.02.2026, 10:00', 'shopping'],
    ['Online Einkauf NETFLIX.COM 01.02.2026, 10:00', 'subscriptions'],
    ['Einkauf Uber Eats 01.02.2026, 10:00', 'food'],
    ['Einkauf Uber 01.02.2026, 10:00', 'transport'],
    ['Einkauf Hotel Muster 01.02.2026, 10:00', 'leisure'],
    ['Zahlung Sunrise GmbH Postfach 1 CHF 60.00', 'fixed'],
    ['Dauerauftrag Anna Muster CHF 500.00', 'fixed'],
    ['Zahlung TWINT MUSTER, ANNA CHF 20.00', 'people'],
    ['Bancomat Bezug RB Musterdorf 01.02.2026, 10:00', 'cash'],
    ['Einkauf Musterladen Xy 01.02.2026, 10:00', 'other'],
  ])('%s', (note, category) => {
    expect(categoryOf(partyOf('raiffeisen', note), note)).toBe(category);
  });

  it('is money in, spent, invested or only moved', () => {
    expect(use(entry('Gutschrift MUSTER AG Musterstrasse 1 Lohn/Gehalt CHF 2000', '2000'))).toEqual({ kind: 'in' });
    // A shop that gives something back.
    expect(use(entry('Rückerstattung Einkauf Digitec 01.02.2026, 10:00', '30'))).toEqual({ kind: 'spent', category: 'shopping' });
    expect(use(entry('Belastung, KRAKEN 01.02.2026, 10:00', '-40'))).toEqual({ kind: 'invested' });
    expect(use(entry('Einkauf Xy 01.02.2026, 10:00', '-40', { pair: pairHint('kraken') }))).toEqual({ kind: 'invested' });
    expect(use(entry('Zeichnung 1, Fonds', '-100', { kind: 'trade' }))).toEqual({ kind: 'invested' });
    expect(use(entry('Bardividende 5, Fonds', '5', { kind: 'income', ofAsset: 'ISIN:X' }))).toEqual({ kind: 'invested' });
    expect(use(entry('Zahlung Anna Muster', '-5'), 'invested')).toEqual({ kind: 'invested' });
    expect(use(entry('Zahlung Anna Muster', '-5'), 'bank')).toEqual({ kind: 'own' });
    expect(use(entry('Übertrag auf Sparkonto CH00 0000 0000 0000 0000 0', '-400'))).toEqual({ kind: 'own' });
    expect(use(entry('Einkauf Revolut**1234* 01.02.2026, 10:00', '-50'))).toEqual({ kind: 'own' });
    expect(use(entry(HELD_BEFORE_NOTE, '900'))).toEqual({ kind: 'own' });
  });

  it('counts what Revolut sends to a person, and not what the user calls an own transfer', () => {
    const facts = (note: string, chosen = new Map<string, string>()) => ({ party: partyOf('revolut', note), otherSide: null, chosen });
    const pair = pairHint('revolut');
    expect(useOf(entry('To Anna M', '-55', { pair }), facts('To Anna M'))).toEqual({ kind: 'spent', category: 'people' });
    expect(useOf(entry('From Beat M', '25', { pair }), facts('From Beat M'))).toEqual({ kind: 'in' });
    expect(useOf(entry('To Anna M', '-55', { pair }), facts('To Anna M', new Map([['anna m', 'own']])))).toEqual({ kind: 'own' });
    expect(useOf(entry('To Anna M', '-55', { pair }), facts('To Anna M', new Map([['anna m', 'fixed']])))).toEqual({ kind: 'spent', category: 'fixed' });
  });

  it('takes the category the user gave the shop, whatever number its branch has', () => {
    const chosen = new Map([['coop musterdorf', 'leisure']]);
    for (const branch of ['1234', '5678']) expect(use(entry(`Einkauf TWINT COOP-${branch} MUSTERDORF CHF 8.40`, '-8.4'), null, chosen)).toEqual({ kind: 'spent', category: 'leisure' });
  });
});
