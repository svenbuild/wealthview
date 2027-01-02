import { describe, expect, it } from 'vitest';
import { API_ROUTES, buildPath, buildQuery } from './api';
import { currenciesOf, DISPLAY_MODES, isDisplayMode } from './model';

describe('route table', () => {
  it('has unique method and path pairs under /api', () => {
    const keys = Object.values(API_ROUTES).map((route) => `${route.method} ${route.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const route of Object.values(API_ROUTES)) expect(route.path.startsWith('/api/')).toBe(true);
  });

  it('keeps only health, the login, the first-run setup and what has its own key or state public', () => {
    const publicRoutes = Object.entries(API_ROUTES)
      .filter(([, route]) => route.public)
      .map(([name]) => name);
    expect(publicRoutes.sort()).toEqual(['accountFeed', 'bankCallback', 'health', 'login', 'loginCode', 'passkeyLogin', 'passkeyLoginStart', 'planFeed', 'setup']);
  });
});

describe('buildPath and buildQuery', () => {
  it('fills and encodes path parameters', () => {
    expect(buildPath(API_ROUTES.assetDetail.path, { assetId: 'EVM:1:0xabc' })).toBe('/api/assets/EVM%3A1%3A0xabc');
    expect(() => buildPath(API_ROUTES.assetDetail.path)).toThrow(/assetId/);
  });

  it('skips empty query values', () => {
    expect(buildQuery({ range: '1Y', currency: 'USD', q: '', from: undefined })).toBe('?range=1Y&currency=USD');
    expect(buildQuery({})).toBe('');
  });
});

describe('display modes', () => {
  it('give amounts and prices one currency, or CHF amounts with USD prices in the mixed mode', () => {
    expect(DISPLAY_MODES.map(currenciesOf)).toEqual([
      { currency: 'CHF', priceCurrency: 'CHF' },
      { currency: 'USD', priceCurrency: 'USD' },
      { currency: 'CHF', priceCurrency: 'USD' },
    ]);
    expect(['CHF', 'MIXED'].map(isDisplayMode)).toEqual([true, true]);
    expect(['mixed', 'EUR', null].map(isDisplayMode)).toEqual([false, false, false]);
  });
});
