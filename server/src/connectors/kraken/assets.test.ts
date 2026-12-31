import { describe, expect, it } from 'vitest';
import { assetInfo, mapAsset } from './assets';

describe('Kraken asset mapping', () => {
  it.each([
    ['XXBT', 'BTC'],
    ['XBT', 'BTC'],
    ['XBT.M', 'BTC'],
    ['XETH', 'ETH'],
    ['ETH', 'ETH'],
    ['ETH.S', 'ETH'],
    ['ETH2', 'ETH'],
    ['ETH2.S', 'ETH'],
    ['XXDG', 'DOGE'],
    ['XDG', 'DOGE'],
    ['ZCHF', 'CHF'],
    ['ZEUR', 'EUR'],
    ['ZUSD', 'USD'],
    ['USDT.F', 'USDT'],
    ['USDC.B', 'USDC'],
    ['DOT28.S', 'DOT'],
    ['SOL03.S', 'SOL'],
    ['KSM07.S', 'KSM'],
    ['XXBT.B', 'BTC'],
    ['XETH.F', 'ETH'],
    ['DOT.P', 'DOT'],
    ['CHF.HOLD', 'CHF'],
    ['ZPLN', 'PLN'],
    ['ZSEK.HOLD', 'SEK'],
    ['ZETA', 'ZETA'],
    ['ZRX', 'ZRX'],
    ['ETH.INK', 'ETH'],
    ['XNMC', 'NMC'],
    ['1INCH', '1INCH'],
    ['ADA', 'ADA'],
  ])('maps %s to %s', (code, id) => {
    expect(mapAsset(code)).toBe(id);
  });

  it('keeps shares as tokens apart from coins and ignores fee credits', () => {
    expect([mapAsset('AAPLx.T'), mapAsset('AAPLx'), mapAsset('AVAX')]).toEqual(['AAPLx', 'AAPLx', 'AVAX']);
    expect(mapAsset('KFEE')).toBeNull();
  });

  it('describes fiat, crypto and tokenized assets for the runner', () => {
    expect(assetInfo('CHF')).toMatchObject({ id: 'CHF', kind: 'fiat' });
    expect(assetInfo('PLN')).toMatchObject({ kind: 'fiat' });
    expect(assetInfo('RON')).toMatchObject({ kind: 'crypto' });
    expect(assetInfo('BTC')).toMatchObject({ id: 'BTC', symbol: 'BTC', kind: 'crypto' });
    // Kraken's RON is the coin Ronin, not the Romanian leu.
    expect(assetInfo('RON')).toMatchObject({ id: 'RON', kind: 'crypto' });
    expect(assetInfo('AAPLx')).toMatchObject({ name: 'AAPL (tokenized share)', kind: 'crypto' });
  });
});
