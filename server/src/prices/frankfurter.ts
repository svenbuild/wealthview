// Fiat rates in CHF from Frankfurter (ECB reference rates), no key, no quota (DESIGN.md 2.4).
import { addDays, ECB_CURRENCIES, type Asset, type RateLimitedHttp } from '@wealthview/shared';
import { resolvePriceRef } from './assets';
import type { PriceProvider } from './index';
import { dayOf, isUnknownAssetError } from './util';

const BASE_URL = 'https://api.frankfurter.dev/v2';
/** The ECB for the currencies it has; for the others the average of the central banks that publish them. */
const from = (code: string) => (ECB_CURRENCIES.has(code) ? '&providers=ecb' : '');

interface FrankfurterRate {
  date: string;
  rate: number;
}

function fiatCode(asset: Asset): string | null {
  const code = resolvePriceRef(asset)?.fiat;
  return asset.kind === 'fiat' && code && code !== 'CHF' ? code : null;
}

/** A latest rate older than this is not the current one (weekend, a holiday, or a lagging answer). */
const MAX_LATEST_AGE_DAYS = 4;

export function createFrankfurterProvider(http: RateLimitedHttp, now: () => Date = () => new Date()): PriceProvider {
  http.configure('api.frankfurter.dev', { capacity: 1, refillPerSec: 1 });
  // 422 (invalid currency) or 404: the ECB does not have this currency.
  const unknown = (error: unknown) => isUnknownAssetError(error, [404, 422]);
  return {
    name: 'ecb',
    supports: (asset) => fiatCode(asset) !== null,
    /** One call for the whole range. Weekends and holidays have no rate; the readers carry the last one forward. */
    async daily(asset, first, last) {
      const code = fiatCode(asset);
      if (!code) return [];
      try {
        const rates = await http.json<FrankfurterRate[]>(`${BASE_URL}/rates?from=${first}&to=${last}&base=${code}&quotes=CHF${from(code)}`);
        return rates.map(({ date, rate }) => ({ day: date, chf: rate }));
      } catch (error) {
        if (unknown(error)) return [];
        throw error;
      }
    },
    async latest(assets) {
      const result = new Map<string, number>();
      let failure: unknown = null;
      for (const asset of assets) {
        const code = fiatCode(asset);
        if (!code) continue;
        try {
          const { date, rate } = await http.json<FrankfurterRate>(`${BASE_URL}/rate/${code}/CHF${from(code).replace('&', '?')}`);
          if (date >= addDays(dayOf(now()), -MAX_LATEST_AGE_DAYS)) result.set(asset.id, rate);
        } catch (error) {
          if (!unknown(error)) failure = error;
        }
      }
      // One failing currency does not hide the others; it only fails the call if nothing was quoted.
      if (failure && result.size === 0) throw failure;
      return result;
    },
  };
}
