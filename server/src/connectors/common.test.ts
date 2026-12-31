import { expect, it } from 'vitest';
import { memoryDb } from '../db/testing';
import { getAsset, insertMissingAssets } from '../db/repo/assets';
import { nameStoredAssets } from '../prices/names';
import { assetInfo, decimalOf } from './common';

it('gives a new coin the decimals of its chain and leaves a stored one as it is', () => {
  expect(['XRP', 'AVAX', 'SUI', 'ETH', 'BTC', 'NEWCOIN', 'CHF'].map((id) => assetInfo(id).decimals)).toEqual([6, 18, 9, 18, 8, 8, 2]);
  const db = memoryDb();
  insertMissingAssets(db, [{ ...assetInfo('XRP'), decimals: 8 }]);
  insertMissingAssets(db, [assetInfo('XRP')]);
  expect(getAsset(db, 'XRP')!.decimals).toBe(8);
});

it('names coins and currencies, also stored ones that only had their code, and keeps every other name', () => {
  expect(['BTC', 'GRT', 'CHF', 'NEWCOIN'].map((id) => assetInfo(id).name)).toEqual(['Bitcoin', 'The Graph', 'Swiss Franc', 'NEWCOIN']);
  const db = memoryDb();
  const stored = (id: string, name: string, kind: 'crypto' | 'fiat') => ({ id, symbol: id, name, kind, decimals: 8 });
  insertMissingAssets(db, [stored('BTC', 'BTC', 'crypto'), stored('ETH', 'My coins', 'crypto'), stored('RON', 'RON', 'crypto'), stored('EUR', 'EUR', 'fiat'), stored('CHF.HOLD', 'CHF.HOLD', 'fiat')]);
  nameStoredAssets(db);
  expect(['BTC', 'ETH', 'RON', 'EUR', 'CHF.HOLD'].map((id) => getAsset(db, id)!.name)).toEqual(['Bitcoin', 'My coins', 'Ronin', 'Euro', 'CHF.HOLD']);
});

it('refuses a number so large that writing it out would fill the memory', () => {
  // Written out, 1e300000000 has 300 million digits.
  for (const odd of ['1e300000000', '-1e500', '1e-500', 'abc', '', null, {}]) expect(() => decimalOf('Kraken', odd, 'amount')).toThrow('Kraken sent an unreadable amount');
  // The largest a token can have, and the smallest.
  for (const real of [`${2n ** 256n}`, '1e-255', '0', 0, '-0.5']) expect(decimalOf('Kraken', real, 'amount').toFixed()).toMatch(/^-?[\d.]+$/);
});
