import { describe, expect, it } from 'vitest';
import { latestInCurrency, pricesInCurrency } from './index';

const row = (assetId: string, day: string, chf: number) => ({ assetId, day, chf, provider: 'p' });

const prices = [
  row('USD', '2026-01-02', 0.8),
  row('BTC', '2026-01-02', 80_000),
  // Weekend: no USD rate, the Friday rate is carried forward.
  row('BTC', '2026-01-03', 84_000),
  row('EUR', '2026-01-02', 0.94),
  // Monday: new USD rate, but no BTC observation.
  row('USD', '2026-01-05', 1.0),
  // Before the first USD rate: no USD price.
  row('ETH', '2026-01-01', 3000),
];

function finder(result: { assetId: string; day: string; price: number }[]) {
  return (assetId: string, day: string) => result.find((price) => price.assetId === assetId && price.day === day)?.price;
}

describe('pricesInCurrency', () => {
  it('passes CHF prices through and leaves CHF itself implicit', () => {
    const chf = pricesInCurrency([...prices, row('CHF', '2026-01-02', 1)], 'CHF', '2026-01-05');
    expect(finder(chf)('BTC', '2026-01-02')).toBe(80_000);
    expect(chf.some((price) => price.assetId === 'CHF')).toBe(false);
  });

  it('divides by the USD rate of the same day and adds CHF rows', () => {
    const find = finder(pricesInCurrency(prices, 'USD', '2026-01-05'));
    expect(find('BTC', '2026-01-02')).toBeCloseTo(100_000, 6);
    expect(find('BTC', '2026-01-03')).toBeCloseTo(105_000, 6);
    expect(find('EUR', '2026-01-02')).toBeCloseTo(1.175, 6);
    expect(find('CHF', '2026-01-02')).toBeCloseTo(1.25, 6);
    expect(find('ETH', '2026-01-01')).toBeUndefined();
    expect(find('USD', '2026-01-02')).toBeUndefined();
  });

  it('values a carried CHF price at the FX rate of the valuation day', () => {
    const find = finder(pricesInCurrency(prices, 'USD', '2026-01-05'));
    // BTC last seen Saturday at CHF 84,000; Monday USD costs CHF 1.00, so BTC is USD 84,000 (not 105,000).
    expect(find('BTC', '2026-01-05')).toBeCloseTo(84_000, 6);
    expect(find('BTC', '2026-01-04')).toBeCloseTo(105_000, 6);
    expect(find('EUR', '2026-01-05')).toBeCloseTo(0.94, 6);
    expect(find('CHF', '2026-01-05')).toBeCloseTo(1, 6);
    // ETH is filled from the first USD rate on.
    expect(find('ETH', '2026-01-05')).toBeCloseTo(3000, 6);
  });
});

const NOW = '2026-01-06T10:00:00.000Z';

describe('latestInCurrency', () => {
  const latest = [
    { assetId: 'USD', chf: 0.8, time: NOW, provider: 'p' },
    { assetId: 'BTC', chf: 80_000, time: NOW, provider: 'p' },
  ];

  it('converts latest prices with the latest USD rate', () => {
    const usd = latestInCurrency(latest, [], 'USD');
    expect(usd).toEqual([
      { assetId: 'BTC', price: 100_000, time: NOW },
      { assetId: 'CHF', price: 1.25, time: NOW },
    ]);
    expect(latestInCurrency(latest, [], 'CHF')).toEqual([
      { assetId: 'USD', price: 0.8, time: NOW },
      { assetId: 'BTC', price: 80_000, time: NOW },
    ]);
  });

  it('uses the last daily price for assets without a latest quote, at the same current USD rate', () => {
    const daily = [row('EUR', '2026-01-02', 0.94), row('USD', '2026-01-02', 1.0)];
    const usd = latestInCurrency(latest, daily, 'USD');
    // EUR has no latest quote: last daily CHF 0.94 at today's rate 0.8, not at the daily rate 1.0.
    const eur = usd.find((price) => price.assetId === 'EUR')!;
    expect(eur.price).toBeCloseTo(1.175, 9);
    expect(eur.time).toBe('2026-01-02T23:59:59.999Z');
  });

  it('falls back to the last daily USD rate when there is no latest one', () => {
    const btcOnly = [{ assetId: 'BTC', chf: 90_000, time: NOW, provider: 'p' }];
    expect(latestInCurrency(btcOnly, prices, 'USD').find((price) => price.assetId === 'BTC')).toEqual({ assetId: 'BTC', price: 90_000, time: NOW });
  });

  it('prefers a newer daily close over a stale latest quote', () => {
    const stale = [{ assetId: 'BTC', chf: 70_000, time: '2026-01-01T10:00:00.000Z', provider: 'p' }];
    const chf = latestInCurrency(stale, [row('BTC', '2026-01-03', 84_000)], 'CHF');
    expect(chf).toEqual([{ assetId: 'BTC', price: 84_000, time: '2026-01-03T23:59:59.999Z' }]);
  });
});
