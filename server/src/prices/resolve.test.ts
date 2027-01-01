// Automatic price sources (DESIGN.md 2.4): listings from recorded public answers (trimmed to a few pairs, 2026-11-22),
// the matching rules, the listing cache and the service flow.
import { describe, expect, it } from 'vitest';
import { getAsset, setAssetSettings, setAutoPrice } from '../db/repo/assets';
import { getPriceMapping, listDailyPrices, listLatestPrices, setPriceMapping, upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { priceSourceKey, resolvePriceRef } from './assets';
import { createPriceService } from './index';
import { loadListings, type Listings } from './listings';
import { candidateMarkets, coingeckoCandidates, resolvePrice, type Candidate } from './resolve';
import { addEntry, coin, fakeHttp, fixture, jsonResponse, memoryDb, silentLog, testConfig } from './testSupport';
import { DAY_MS, dayRange } from '@wealthview/shared';

const NOW = '2026-11-22T09:00:00Z';

/** The public listing endpoints, answering with the recorded fixtures. */
function listingAnswer(url: URL): Response | null {
  if (url.pathname === '/api/v3/exchangeInfo') return jsonResponse(fixture('binance-exchangeinfo.json'));
  if (url.pathname === '/0/public/AssetPairs') return jsonResponse(fixture('kraken-assetpairs.json'));
  if (url.pathname === '/api/1.0/public/configuration/pairs') return jsonResponse(fixture('revolutx-pairs.json'));
  if (url.pathname === '/api/v3/coins/list') return jsonResponse(fixture('coingecko-coins-list.json'));
  return null;
}

async function recordedListings(coingeckoKey: string | null = null): Promise<Listings> {
  const { http } = fakeHttp((url) => listingAnswer(url) ?? jsonResponse({}, 500));
  return loadListings({ db: memoryDb(), http, now: () => new Date(NOW), log: silentLog, coingeckoKey });
}

describe('listings', () => {
  it('read every exchange, map Kraken codes like the connector, and mark delisted pairs', async () => {
    const listings = await recordedListings();
    expect(listings.markets.kraken).toContainEqual({ symbol: 'XXBTZUSD', base: 'BTC', quote: 'USD', active: true });
    expect(listings.markets.kraken).toContainEqual({ symbol: 'XDGUSD', base: 'DOGE', quote: 'USD', active: true });
    expect(listings.markets.binance).toContainEqual({ symbol: 'TAOBTC', base: 'TAO', quote: 'BTC', active: false });
    expect(listings.markets.revolutx).toContainEqual({ symbol: 'SUI-USD', base: 'SUI', quote: 'USD', active: true });
    expect(listings.coingecko).toBeNull(); // no key
  });

  it('have the shares as tokens of Kraken, apart from a coin of nearly the same name', async () => {
    const pair = (base: string) => ({ [`${base}USD`]: { base, quote: 'ZUSD', status: 'online' } });
    const { http } = fakeHttp((url) => (url.pathname === '/0/public/AssetPairs' ? jsonResponse({ error: [], result: url.searchParams.get('aclass_base') === 'tokenized_asset' ? pair('SPYx') : pair('SPYX') }) : (listingAnswer(url) ?? jsonResponse({}, 500))));
    const listings = await loadListings({ db: memoryDb(), http, now: () => new Date(NOW), log: silentLog, coingeckoKey: null });
    expect(candidateMarkets('SPYx', listings).map((candidate) => candidate.market.symbol)).toEqual(['SPYxUSD']);
    expect(candidateMarkets('SPYX', listings).map((candidate) => candidate.market.symbol)).toEqual(['SPYXUSD']);
  });

  it('pick per exchange the trading pair with the best quote', async () => {
    const listings = await recordedListings();
    expect(candidateMarkets('TAO', listings)).toEqual([
      { market: { venue: 'binance', symbol: 'TAOUSDT', quote: 'USDT' }, active: true }, // not the delisted TAOBTC
      { market: { venue: 'kraken', symbol: 'TAOUSD', quote: 'USD' }, active: true },
    ]);
    expect(candidateMarkets('SUI', listings).map((candidate) => candidate.market.symbol)).toEqual(['SUIUSDT', 'SUIUSD', 'SUI-USD']);
    expect(candidateMarkets('XMR', listings)).toEqual([{ market: { venue: 'binance', symbol: 'XMRUSDT', quote: 'USDT' }, active: false }]);
    expect(candidateMarkets('MOON', listings)).toEqual([]);
  });

  it('prefer USD, then USDC, then USDT on Kraken', () => {
    const listings: Listings = {
      markets: {
        binance: [],
        kraken: [
          { symbol: 'ABCUSDT', base: 'ABC', quote: 'USDT', active: true },
          { symbol: 'ABCUSDC', base: 'ABC', quote: 'USDC', active: true },
        ],
        revolutx: [],
      },
      coingecko: null,
      missing: [],
      stale: [],
      complete: true,
    };
    expect(candidateMarkets('ABC', listings).map((candidate) => candidate.market.symbol)).toEqual(['ABCUSDC']);
  });

  it('are cached for a day, read again after it, and the old cache is used while a new read fails', async () => {
    const db = memoryDb();
    let now = new Date(NOW);
    let down = false;
    const { http, calls } = fakeHttp((url) => (down ? jsonResponse({}, 503) : (listingAnswer(url) ?? jsonResponse({}, 500))));
    const warnings: string[] = [];
    const deps = { db, http, now: () => now, log: { ...silentLog, warn: (message: string) => void warnings.push(message) }, coingeckoKey: null };
    await loadListings(deps);
    expect(calls).toHaveLength(4);
    now = new Date(Date.parse(NOW) + DAY_MS - 1);
    await loadListings(deps);
    expect(calls).toHaveLength(4);
    now = new Date(Date.parse(NOW) + DAY_MS);
    down = true;
    const stale = await loadListings(deps);
    expect(stale.markets.binance.length).toBeGreaterThan(0);
    // Usable, but older than a day: a search on it is not settled.
    expect(stale).toMatchObject({ missing: [], complete: false });
    expect(warnings).toContain('Reading a price listing failed');
    // Without any cache a failed listing is missing, so the service resolves nothing held there.
    expect(await loadListings({ ...deps, db: memoryDb() })).toMatchObject({ missing: ['binance', 'kraken', 'revolutx'], complete: false });
  });

  it('ignore a cache that cannot be read', async () => {
    const db = memoryDb();
    db.prepare("INSERT INTO setting (key, value) VALUES ('price_listing:binance', '{broken')").run();
    const { http } = fakeHttp((url) => listingAnswer(url) ?? jsonResponse({}, 500));
    const listings = await loadListings({ db, http, now: () => new Date(NOW), log: silentLog, coingeckoKey: null });
    expect(listings.complete).toBe(true);
    expect(listings.markets.binance.length).toBeGreaterThan(0);
  });
});

describe('matching rules', () => {
  const now = new Date(NOW);
  const market = (venue: Candidate['market']['venue'], symbol: string, usd?: number, active = true): Candidate => ({
    market: { venue, symbol, quote: venue === 'binance' ? 'USDT' : 'USD' },
    active,
    usd,
  });

  it('uses every pair that agrees with the exchange the asset is held on', () => {
    const auto = resolvePrice({
      symbol: 'SUI',
      heldOn: ['kraken'],
      candidates: [market('binance', 'SUIUSDT', 0.649), market('kraken', 'SUIUSD', 0.6483), market('revolutx', 'SUI-USD', 0.6504)],
      coingecko: null,
      withCoingecko: false,
      complete: true,
      now,
    });
    expect(auto).toEqual({
      ref: { markets: [market('binance', 'SUIUSDT').market, market('kraken', 'SUIUSD').market, market('revolutx', 'SUI-USD').market] },
      note: null,
      resolvedAt: NOW.replace('Z', '.000Z'),
      withCoingecko: false,
      heldOn: ['kraken'],
      settled: true,
    });
  });

  it('leaves out a pair whose price is not the same coin, and a delisted one it cannot compare', () => {
    const auto = resolvePrice({
      symbol: 'ABC',
      heldOn: ['kraken'],
      candidates: [market('binance', 'ABCUSDT', 3.2), market('kraken', 'ABCUSD', 0.5), market('revolutx', 'ABC-USD', undefined, false)],
      coingecko: null,
      withCoingecko: false,
      complete: true,
      now,
    });
    expect(auto.ref).toEqual({ markets: [market('kraken', 'ABCUSD').market] });
    expect(auto.note).toBe(
      'Binance ABCUSDT left out: its price is more than 10 % away from Kraken ABCUSD. Revolut X ABC-USD left out: it does not trade, so it cannot be compared with Kraken ABCUSD.',
    );
  });

  it('keeps a thin pair within 10 % (7 % above Binance)', () => {
    const auto = resolvePrice({ symbol: 'WOO', heldOn: ['kraken'], candidates: [market('binance', 'WOOUSDT', 0.00869), market('kraken', 'WOOUSD', 0.00933)], coingecko: null, withCoingecko: false, complete: true, now });
    expect(auto.ref?.markets).toHaveLength(2);
  });

  it('leaves an asset unpriced when two exchanges it is held on quote very different prices', () => {
    const auto = resolvePrice({
      symbol: 'TWIN',
      heldOn: ['kraken', 'revolutx'],
      candidates: [market('kraken', 'TWINUSD', 1), market('revolutx', 'TWIN-USD', 100)],
      coingecko: null,
      withCoingecko: false,
      complete: true,
      now,
    });
    expect(auto.ref).toBeNull();
    expect(auto.note).toBe('Kraken TWINUSD and Revolut X TWIN-USD, where TWIN is held, quote prices more than 10 % apart: two coins under one ticker. Map it in Settings.');
    // Two fresh prices decide it, also when something else (here CoinGecko) was missing.
    const partial = resolvePrice({
      symbol: 'TWIN',
      heldOn: ['kraken', 'revolutx'],
      candidates: [market('kraken', 'TWINUSD', 1), market('revolutx', 'TWIN-USD', 100)],
      coingecko: null,
      withCoingecko: true,
      complete: false,
      now,
    });
    expect(partial).toMatchObject({ ref: null, settled: true });
    // Not with a listing older than a day: the pair's trading state may be out of date.
    const stale = resolvePrice({
      symbol: 'TWIN',
      heldOn: ['kraken', 'revolutx'],
      candidates: [market('kraken', 'TWINUSD', 1), market('revolutx', 'TWIN-USD', 100)],
      coingecko: null,
      withCoingecko: false,
      complete: false,
      stale: ['kraken'],
      now,
    });
    expect(stale).toMatchObject({ ref: null, settled: false });
  });

  it('keeps a held pair that has a last price but does not trade, unsettled and without comparing (no crash)', () => {
    const auto = resolvePrice({ symbol: 'ABC', heldOn: ['kraken'], candidates: [market('kraken', 'ABCUSD', 1, false), market('binance', 'ABCUSDT', 1)], coingecko: null, withCoingecko: false, complete: true, now });
    expect(auto).toMatchObject({ ref: { markets: [{ ...market('kraken', 'ABCUSD').market, delisted: true }] }, settled: false });
    expect(auto.note).toBe('Kraken ABCUSD does not trade, so no other source is compared.');
  });

  it('never lets a delisted pair decide what a ticker means', () => {
    const auto = resolvePrice({
      symbol: 'ABC',
      heldOn: [],
      candidates: [market('binance', 'ABCUSDT', 50, false), market('kraken', 'ABCUSD', 1)],
      coingecko: null,
      withCoingecko: false,
      complete: true,
      now,
    });
    expect(auto.ref).toEqual({ markets: [market('kraken', 'ABCUSD').market] });
  });

  it('needs every exchange the asset is held on to list it', () => {
    const auto = resolvePrice({ symbol: 'ABC', heldOn: ['kraken', 'revolutx'], candidates: [market('kraken', 'ABCUSD', 1)], coingecko: null, withCoingecko: false, complete: true, now });
    expect(auto.ref).toBeNull();
    expect(auto.note).toBe('Revolut X, where ABC is held, does not list it, so no other source can be matched safely. Map it in Settings.');
  });

  it('keeps the fixed CoinGecko id of a registry coin a held exchange does not list any more, and waits for a missing price', () => {
    const delisted = resolvePrice({ symbol: 'MATIC', heldOn: ['kraken'], candidates: [], coingecko: null, withCoingecko: false, complete: true, registryCoingeckoId: 'matic-network', now });
    expect(delisted.ref).toEqual({ coingeckoId: 'matic-network' });
    const quiet = resolvePrice({
      symbol: 'ABC',
      heldOn: ['kraken', 'revolutx'],
      candidates: [market('kraken', 'ABCUSD', 1), market('revolutx', 'ABC-USD')],
      coingecko: null,
      withCoingecko: false,
      complete: true,
      now,
    });
    expect(quiet).toMatchObject({ ref: { markets: [market('kraken', 'ABCUSD').market] }, settled: false });
  });

  it('adds the registry CoinGecko id, but not to a ticker it left unpriced', () => {
    const base = { symbol: 'SUI', coingecko: null, withCoingecko: true, complete: true, registryCoingeckoId: 'sui', now };
    expect(resolvePrice({ ...base, heldOn: ['kraken'], candidates: [market('kraken', 'SUIUSD', 0.65)] }).ref).toEqual({
      coingeckoId: 'sui',
      markets: [market('kraken', 'SUIUSD').market],
    });
    expect(resolvePrice({ ...base, heldOn: [], candidates: [] }).ref).toEqual({ coingeckoId: 'sui' });
    const clash = resolvePrice({ ...base, heldOn: ['kraken', 'revolutx'], candidates: [market('kraken', 'SUIUSD', 0.65), market('revolutx', 'SUI-USD', 9)] });
    expect(clash.ref).toBeNull();
    expect(resolvePriceRef(coin('SUI', null, []))).toEqual(null);
  });

  it('marks a result unsettled when the held exchange had no price or a listing was missing', () => {
    const noPrice = resolvePrice({ symbol: 'ABC', heldOn: ['kraken'], candidates: [market('kraken', 'ABCUSD')], coingecko: null, withCoingecko: false, complete: true, now });
    expect(noPrice).toMatchObject({ ref: { markets: [market('kraken', 'ABCUSD').market] }, settled: false });
    const partial = resolvePrice({ symbol: 'ABC', heldOn: ['kraken'], candidates: [market('kraken', 'ABCUSD', 1)], coingecko: null, withCoingecko: false, complete: false, now });
    expect(partial).toMatchObject({ settled: false, heldOn: ['kraken'] });
  });

  it('leaves an asset unpriced when the exchange it is held on does not list it, even if another one does', () => {
    const auto = resolvePrice({ symbol: 'OLD', heldOn: ['kraken'], candidates: [market('binance', 'OLDUSDT', 1)], coingecko: null, withCoingecko: false, complete: true, now });
    expect(auto.ref).toBeNull();
    expect(auto.note).toBe('Kraken, where OLD is held, does not list it, so no other source can be matched safely. Map it in Settings.');
  });

  it('uses the first exchange with a price as the anchor for a wallet asset, and a single delisted pair alone', () => {
    const wallet = resolvePrice({ symbol: 'SUI', heldOn: [], candidates: [market('binance', 'SUIUSDT', 0.649), market('kraken', 'SUIUSD', 0.6483)], coingecko: null, withCoingecko: false, complete: true, now });
    expect(wallet.ref?.markets).toHaveLength(2);
    const delisted = resolvePrice({ symbol: 'XMR', heldOn: [], candidates: [market('binance', 'XMRUSDT', undefined, false)], coingecko: null, withCoingecko: false, complete: true, now });
    // History only: its last trade is no current price.
    expect(delisted.ref).toEqual({ markets: [{ ...market('binance', 'XMRUSDT').market, delisted: true }] });
    const two = resolvePrice({ symbol: 'XYZ', heldOn: [], candidates: [market('binance', 'XYZUSDT', undefined, false), market('kraken', 'XYZUSD', undefined, false)], coingecko: null, withCoingecko: false, complete: true, now });
    expect(two.ref).toBeNull();
    expect(two.note).toBe('Binance XYZUSDT, Kraken XYZUSD list XYZ, but none trades with a current price to compare.');
  });

  describe('CoinGecko (recorded: "baby" is the symbol of ten coins, two of them ranked)', () => {
    // From /coins/markets?vs_currency=usd on 2026-11-22.
    const ids = coingeckoCandidates('BABY', fixture('coingecko-coins-list.json'));
    const coins = new Map([
      ['babylon', { rank: 445, usd: 0.00773886 }],
      ['babyswap', { rank: 5064, usd: 0.00016442 }],
      ['baby-2', { rank: null, usd: 0.0077 }],
    ]);

    it('finds every coin with the symbol', () => {
      expect(ids).toHaveLength(10);
      expect(ids).toEqual(expect.arrayContaining(['babylon', 'babyswap']));
    });

    it('takes the one ranked coin whose price agrees with the exchange the asset is held on', () => {
      const auto = resolvePrice({ symbol: 'BABY', heldOn: ['kraken'], candidates: [market('kraken', 'BABYUSD', 0.00775)], coingecko: coins, withCoingecko: true, complete: true, now });
      expect(auto.ref).toEqual({ coingeckoId: 'babylon', markets: [market('kraken', 'BABYUSD').market] });
      expect(auto.withCoingecko).toBe(true);
    });

    it('takes none when two ranked coins could be meant and no exchange price decides', () => {
      const auto = resolvePrice({ symbol: 'BABY', heldOn: [], candidates: [], coingecko: coins, withCoingecko: true, complete: true, now });
      expect(auto.ref).toBeNull();
      expect(auto.note).toBe('CoinGecko has 2 coins named BABY (babylon, babyswap); none is used.');
    });

    it('takes a single ranked coin when no exchange lists the asset', () => {
      const auto = resolvePrice({ symbol: 'SUI', heldOn: [], candidates: [], coingecko: new Map([['sui', { rank: 32, usd: 0.6496 }]]), withCoingecko: true, complete: true, now });
      expect(auto.ref).toEqual({ coingeckoId: 'sui' });
    });
  });
});

describe('price service with automatic sources', () => {
  /** Listings, tickers and daily data of the exchanges; ABC trades at 2 USD, the ECB rate is 0.8. */
  function exchanges(url: URL): Response {
    const listing = listingAnswer(url);
    if (listing) return listing;
    if (url.host === 'api.frankfurter.dev') {
      const days = dayRange(url.searchParams.get('from') ?? '2026-11-01', url.searchParams.get('to') ?? '2026-11-21').map((date) => ({ date, rate: 0.8 }));
      return jsonResponse(url.pathname.startsWith('/v2/rate/') ? { date: '2026-11-21', rate: 0.8 } : days);
    }
    if (url.pathname === '/api/v3/ticker/price') return jsonResponse([{ symbol: 'SUIUSDT', price: '0.649' }]);
    if (url.pathname === '/0/public/Ticker') return jsonResponse(fixture('kraken-ticker.json'));
    if (url.pathname === '/api/1.0/public/tickers') return jsonResponse(fixture('revolutx-tickers.json'));
    if (url.pathname === '/api/v3/klines') {
      const start = Number(url.searchParams.get('startTime'));
      const end = Number(url.searchParams.get('endTime'));
      const klines: unknown[] = [];
      for (let time = start; time <= end; time += DAY_MS) klines.push([time, '1', '1', '1', '0.65', '1', time + DAY_MS - 1]);
      return jsonResponse(klines);
    }
    return jsonResponse({ error: ['EQuery:Unknown asset pair'] });
  }

  /** The same exchanges, with Kraken's SUIUSD paused. */
  function pausedSui() {
    const pairs = fixture<{ error: string[]; result: Record<string, { status: string }> }>('kraken-assetpairs.json');
    pairs.result.SUIUSD!.status = 'cancel_only';
    return fakeHttp((url) => (url.pathname === '/0/public/AssetPairs' ? jsonResponse(pairs) : exchanges(url)));
  }

  function setup() {
    const db = memoryDb();
    const { http, calls } = fakeHttp(exchanges);
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    const listingCalls = () => calls.filter((call) => listingAnswer(call.url) !== null).length;
    return { db, service, calls, listingCalls };
  }

  it('finds the pairs of a coin held on Kraken by itself, stores them and prices it', async () => {
    const { db, service, listingCalls } = setup();
    // Held on Kraken (addEntry's source), no mapping.
    addEntry(db, coin('SUI'), '2026-11-10');
    addEntry(db, coin('OLD'), '2026-11-10');
    await service.refresh('all');
    const sui = getAsset(db, 'SUI')!.autoPrice!;
    expect(sui.ref?.markets?.map((market) => market.symbol)).toEqual(['SUIUSDT', 'SUIUSD', 'SUI-USD']);
    expect(sui.withCoingecko).toBe(false);
    expect(listDailyPrices(db, { assetIds: ['SUI'] }).at(-1)).toMatchObject({ day: '2026-11-21', provider: 'binance-usd', chf: 0.65 * 0.8 });
    // OLD is listed nowhere: unpriced with the reason (asked again after a day).
    expect(getAsset(db, 'OLD')!.autoPrice).toMatchObject({ ref: null, note: 'Kraken, where OLD is held, does not list it, so no other source can be matched safely. Map it in Settings.' });
    // The listings are cached: a second refresh reads none again.
    const read = listingCalls();
    await service.refresh('all');
    expect(listingCalls()).toBe(read);
  });

  it('keeps the user mapping as the source that always wins, and never looks one up for it', async () => {
    const { db, service, listingCalls } = setup();
    addEntry(db, coin('SUI', { coingeckoId: 'sui-network' }), '2026-11-10');
    await service.refresh('all');
    expect(listingCalls()).toBe(0);
    expect(getAsset(db, 'SUI')!.autoPrice).toBeNull();
    // Mapped away again: now the server finds a source by itself.
    setAssetSettings(db, 'SUI', { priceRef: null });
    await service.refresh('all');
    expect(getAsset(db, 'SUI')!.autoPrice?.ref?.markets).toHaveLength(3);
  });

  it('looks again when the asset turns up on another exchange, and waits while a held exchange cannot be listed', async () => {
    const { db, service } = setup();
    // First seen in a wallet only: Binance is the anchor.
    addEntry(db, coin('SUI'), '2026-11-10', 'onekey');
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ heldOn: [] });
    // Now also held on Kraken: resolved again with Kraken as the anchor.
    addEntry(db, coin('SUI'), '2026-11-12');
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ heldOn: ['kraken'], settled: true });
  });

  it('resolves a coin with a non-ASCII ticker that Binance lists (币安人生) like any other ticker', async () => {
    const code = '币安人生';
    const db = memoryDb();
    const exchangeInfo = fixture('binance-exchangeinfo.json') as { symbols: unknown[] };
    const { http } = fakeHttp((url) => {
      if (url.pathname === '/api/v3/exchangeInfo') {
        return jsonResponse({ ...exchangeInfo, symbols: [...exchangeInfo.symbols, { symbol: `${code}USDT`, status: 'TRADING', baseAsset: code, quoteAsset: 'USDT' }] });
      }
      if (url.pathname === '/api/v3/ticker/price') return jsonResponse([{ symbol: `${code}USDT`, price: '0.65' }]);
      return exchanges(url);
    });
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin(code), '2026-11-10', 'onekey');
    await service.refresh('daily');
    expect(getAsset(db, code)!.autoPrice!.ref?.markets?.[0]).toMatchObject({ venue: 'binance', symbol: `${code}USDT` });
    expect(listDailyPrices(db, { assetIds: [code] }).at(-1)).toMatchObject({ day: '2026-11-21', provider: 'binance-usd', chf: 0.65 * 0.8 });
  });

  it('keeps an asset held on Kraken waiting while the Kraken listing cannot be read, and still resolves the others', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/0/public/AssetPairs' ? jsonResponse({}, 503) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    addEntry(db, coin('WOO'), '2026-11-10', 'onekey');
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice).toBeNull();
    // The wallet coin is resolved without Kraken, as unsettled (asked again after a day).
    expect(getAsset(db, 'WOO')!.autoPrice).toMatchObject({ settled: false });
  });

  it('resolves from the exchanges when CoinGecko fails (a refused key)', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.host === 'api.coingecko.com' ? jsonResponse({ error: 'denied' }, 401) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, 'refused-key'), log: silentLog });
    addEntry(db, coin('WOO'), '2026-11-10');
    await service.refresh('daily');
    expect(getAsset(db, 'WOO')!.autoPrice).toMatchObject({ withCoingecko: true, settled: false });
    expect(getAsset(db, 'WOO')!.autoPrice!.ref?.markets?.[0]).toMatchObject({ venue: 'kraken', symbol: 'WOOUSD' });
  });

  it('keeps a found source and its prices when a new search has something missing', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/api/v3/coins/markets' ? jsonResponse({ error: 'denied' }, 401) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, 'some-key'), log: silentLog });
    // Found before while held nowhere with listings; now held on Kraken, so it is searched again, and CoinGecko fails.
    const before = { ref: { markets: [{ venue: 'binance' as const, symbol: 'WOOUSDT', quote: 'USDT' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: true, heldOn: ['kraken' as const], settled: true };
    addEntry(db, coin('WOO', null), '2026-11-10');
    setAutoPrice(db, 'WOO', before);
    await service.refresh('daily');
    const rows = listDailyPrices(db, { assetIds: ['WOO'] }).length;
    expect(rows).toBeGreaterThan(0);
    setAutoPrice(db, 'WOO', { ...before, heldOn: [] });
    await service.refresh('daily');
    const after = getAsset(db, 'WOO')!.autoPrice!;
    expect(after).toMatchObject({ ref: before.ref, heldOn: ['kraken'], settled: false });
    expect(listDailyPrices(db, { assetIds: ['WOO'] })).toHaveLength(rows);
  });

  it('replaces the prices of an old source only after the new one delivered every day', async () => {
    const db = memoryDb();
    let klinesDown = true;
    const { http } = fakeHttp((url) => (klinesDown && url.pathname === '/api/v3/klines' ? jsonResponse({}, 503) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    const old = { assetId: 'SUI', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' };
    upsertDailyPrices(db, [old]);
    setPriceMapping(db, 'SUI', '{"coingeckoId":"sui","binanceSymbol":"SUIUSDT"}');
    await service.refresh('daily');
    // The search settled, but Binance history failed: the old prices stay as they are.
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ settled: true });
    expect(listDailyPrices(db, { assetIds: ['SUI'] })).toEqual([old]);
    klinesDown = false;
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['SUI'] }).every((row) => row.chf === 0.65 * 0.8)).toBe(true);
  });

  it('keeps the prices of a registry coin stored under an older version of the source key', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/0/public/AssetPairs' ? jsonResponse({ error: [], result: {} }) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    // MATIC as stored before automatic sources; now no exchange lists it and there is no key: nothing could fetch it again.
    addEntry(db, coin('MATIC'), '2026-11-10');
    const old = { assetId: 'MATIC', day: '2026-11-10', chf: 0.3, provider: 'binance-usd' };
    upsertDailyPrices(db, [old]);
    setPriceMapping(db, 'MATIC', '{"coingeckoId":"matic-network","binanceSymbol":"MATICUSDT"}');
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['MATIC'] })).toEqual([old]);
    expect(getPriceMapping(db, 'MATIC')).toBe('{"coingeckoId":"matic-network"}');
  });

  it('removes the prices of an older key when the coin became two coins under one ticker', async () => {
    const db = memoryDb();
    // Held on Kraken and Revolut X, whose SUI prices are ten times apart.
    const { http } = fakeHttp((url) =>
      url.pathname === '/api/1.0/public/tickers' ? jsonResponse({ data: [{ symbol: 'SUI/USD', last_price: '6.5', region: 'EEA' }] }) : exchanges(url),
    );
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    addEntry(db, coin('SUI'), '2026-11-11', 'revolutx');
    upsertDailyPrices(db, [{ assetId: 'SUI', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' }]);
    setPriceMapping(db, 'SUI', '{"coingeckoId":"sui","binanceSymbol":"SUIUSDT"}');
    // Already in a latest-only run, although this is its first search (no earlier automatic source).
    await service.refresh('latest');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ ref: null });
    expect(listDailyPrices(db, { assetIds: ['SUI'] })).toEqual([]);
  });

  it('marks a kept pair that does not trade any more, so it gives no current price', async () => {
    const db = memoryDb();
    const { http } = pausedSui();
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    const before = { ref: { markets: [{ venue: 'kraken' as const, symbol: 'SUIUSD', quote: 'USD' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: false, heldOn: [], settled: true };
    setAutoPrice(db, 'SUI', before);
    await service.refresh('all');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ settled: false, ref: { markets: [{ symbol: 'SUIUSD', delisted: true }] } });
    expect(listLatestPrices(db).some((row) => row.assetId === 'SUI')).toBe(false);
  });

  it('takes the trading state of a kept pair from its listing, both ways', async () => {
    const db = memoryDb();
    const pairs = fixture<{ error: string[]; result: Record<string, { status: string }> }>('kraken-assetpairs.json');
    const { http } = fakeHttp((url) => (url.pathname === '/0/public/AssetPairs' ? jsonResponse(pairs) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('TAO'), '2026-11-10');
    // Kept from before: a pair the best-pair choice would not pick, marked paused although it trades again now.
    const before = {
      ref: { markets: [{ venue: 'kraken' as const, symbol: 'TAOUSD', quote: 'USD', delisted: true }, { venue: 'revolutx' as const, symbol: 'TAO-USD', quote: 'USD' }] },
      note: null,
      resolvedAt: '2026-11-01T00:00:00.000Z',
      withCoingecko: false,
      heldOn: [],
      settled: true,
    };
    setAutoPrice(db, 'TAO', before);
    // Kraken's ticker fixture has no TAO price, so the new search is unsettled and keeps the earlier pairs.
    await service.refresh('daily');
    expect(getAsset(db, 'TAO')!.autoPrice).toMatchObject({
      settled: false,
      // TAOUSD trades again (online); TAO-USD is no Revolut X pair at all (not in its listing).
      ref: { markets: [{ venue: 'kraken', symbol: 'TAOUSD', quote: 'USD' }, { venue: 'revolutx', symbol: 'TAO-USD', delisted: true }] },
    });
    expect(getAsset(db, 'TAO')!.autoPrice!.ref!.markets![0]).not.toHaveProperty('delisted');
  });

  it('drops the latest quote when a kept pair stops trading', async () => {
    const db = memoryDb();
    const { http } = pausedSui();
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    setAutoPrice(db, 'SUI', { ref: { markets: [{ venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: false, heldOn: [], settled: true });
    upsertLatestPrices(db, [{ assetId: 'SUI', chf: 0.5, time: '2026-11-22T08:00:00.000Z', provider: 'kraken-usd' }]);
    await service.refresh('daily');
    expect(listLatestPrices(db).some((row) => row.assetId === 'SUI')).toBe(false);
  });

  it('drops the quote of a single pair that stops trading in a settled result of the same source', async () => {
    const db = memoryDb();
    const info = fixture<{ symbols: { symbol: string; status: string }[] }>('binance-exchangeinfo.json');
    info.symbols.find((item) => item.symbol === 'PEPEUSDT')!.status = 'BREAK';
    const { http } = fakeHttp((url) => (url.pathname === '/api/v3/exchangeInfo' ? jsonResponse(info) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    // Held in a wallet, found with a key; its only pair (Binance) traded then and has stopped since.
    addEntry(db, coin('PEPE'), '2026-11-10', 'onekey');
    setAutoPrice(db, 'PEPE', { ref: { markets: [{ venue: 'binance', symbol: 'PEPEUSDT', quote: 'USDT' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: true, heldOn: [], settled: true });
    setPriceMapping(db, 'PEPE', priceSourceKey(getAsset(db, 'PEPE')!));
    upsertLatestPrices(db, [{ assetId: 'PEPE', chf: 0.00001, time: '2026-11-22T08:00:00.000Z', provider: 'binance-usd' }]);
    // The key was removed, so it is searched again: the same source, settled, with the pair now marked.
    await service.refresh('daily');
    expect(getAsset(db, 'PEPE')!.autoPrice).toMatchObject({ settled: true, ref: { markets: [{ symbol: 'PEPEUSDT', delisted: true }] } });
    expect(listLatestPrices(db).some((row) => row.assetId === 'PEPE')).toBe(false);
  });

  it('keeps the stored trading state of a pair while its listing is older than a day', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/0/public/AssetPairs' ? jsonResponse({}, 503) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    // The last Kraken listing that could be read is two days old and shows the pair paused.
    const old = { fetchedAt: '2026-11-20T09:00:00.000Z', items: [{ symbol: 'SUIUSD', base: 'SUI', quote: 'USD', active: false }] };
    db.prepare("INSERT INTO setting (key, value) VALUES ('price_listing:kraken', ?)").run(JSON.stringify(old));
    addEntry(db, coin('SUI'), '2026-11-10');
    setAutoPrice(db, 'SUI', { ref: { markets: [{ venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: false, heldOn: [], settled: true });
    upsertLatestPrices(db, [{ assetId: 'SUI', chf: 0.5, time: '2026-11-22T08:00:00.000Z', provider: 'kraken-usd' }]);
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice!.ref!.markets![0]).not.toHaveProperty('delisted');
    expect(listLatestPrices(db).find((row) => row.assetId === 'SUI')).toMatchObject({ provider: 'kraken-usd' });
  });

  it('drops the quote of a pair a settled result left out because it stopped, while another exchange still trades', async () => {
    const db = memoryDb();
    const { http } = pausedSui();
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    // Held in a wallet: Binance anchors, Kraken's paused pair is left out of the new (settled) result.
    addEntry(db, coin('SUI'), '2026-11-10', 'onekey');
    // Found when it was still held on Kraken (so it is searched again now).
    setAutoPrice(db, 'SUI', { ref: { markets: [{ venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: false, heldOn: ['kraken'], settled: true });
    upsertLatestPrices(db, [{ assetId: 'SUI', chf: 0.5, time: '2026-11-22T08:00:00.000Z', provider: 'kraken-usd' }]);
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ settled: true });
    expect(getAsset(db, 'SUI')!.autoPrice!.ref!.markets!.map((market) => market.symbol)).not.toContain('SUIUSD');
    expect(listLatestPrices(db).some((row) => row.assetId === 'SUI')).toBe(false);
  });

  it('removes the old prices at once when a latest-only run finds two coins under one ticker', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) =>
      url.pathname === '/api/1.0/public/tickers' ? jsonResponse({ data: [{ symbol: 'SUI/USD', last_price: '6.5', region: 'EEA' }] }) : exchanges(url),
    );
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    addEntry(db, coin('SUI'), '2026-11-11', 'revolutx');
    setAutoPrice(db, 'SUI', { ref: { markets: [{ venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' }] }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: false, heldOn: ['kraken'], settled: true });
    upsertDailyPrices(db, [{ assetId: 'SUI', day: '2026-11-10', chf: 0.5, provider: 'kraken-usd' }]);
    upsertLatestPrices(db, [{ assetId: 'SUI', chf: 0.5, time: '2026-11-22T08:00:00.000Z', provider: 'kraken-usd' }]);
    await service.refresh('latest');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ ref: null, settled: true });
    expect(listDailyPrices(db, { assetIds: ['SUI'] })).toEqual([]);
    expect(listLatestPrices(db).some((row) => row.assetId === 'SUI')).toBe(false);
  });

  it('does not use a search result when a mapping was set in Settings while it ran', async () => {
    const db = memoryDb();
    let mapped = false;
    const { http } = fakeHttp((url) => {
      // The user maps the coin while the search reads the tickers.
      if (url.pathname === '/api/v3/ticker/price' && !mapped) {
        mapped = true;
        setAssetSettings(db, 'SUI', { priceRef: { coingeckoId: 'sui' } });
      }
      return exchanges(url);
    });
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    upsertDailyPrices(db, [{ assetId: 'SUI', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' }]);
    await service.refresh('latest');
    expect(mapped).toBe(true);
    expect(getAsset(db, 'SUI')!.autoPrice).toBeNull();
    expect(listDailyPrices(db, { assetIds: ['SUI'] })).toHaveLength(1);
  });

  it('keeps a latest quote of another exchange when a kept pair stops trading', async () => {
    const db = memoryDb();
    const { http } = pausedSui();
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    const markets = [
      { venue: 'kraken' as const, symbol: 'SUIUSD', quote: 'USD' },
      { venue: 'revolutx' as const, symbol: 'SUI-USD', quote: 'USD' },
    ];
    setAutoPrice(db, 'SUI', { ref: { markets }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: false, heldOn: [], settled: true });
    upsertLatestPrices(db, [{ assetId: 'SUI', chf: 0.52, time: '2026-11-22T08:00:00.000Z', provider: 'revolutx-usd' }]);
    await service.refresh('daily');
    expect(listLatestPrices(db).find((row) => row.assetId === 'SUI')).toMatchObject({ provider: 'revolutx-usd' });
  });

  it('keeps the CoinGecko id and history of a coin no exchange lists when the key is removed', async () => {
    const db = memoryDb();
    const { http } = fakeHttp(exchanges);
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    // Found by CoinGecko alone while there was a key; held in a wallet; no exchange lists it.
    addEntry(db, coin('RARE'), '2026-11-10', 'onekey');
    setAutoPrice(db, 'RARE', { ref: { coingeckoId: 'rare-coin' }, note: null, resolvedAt: '2026-11-01T00:00:00.000Z', withCoingecko: true, heldOn: [], settled: true });
    const old = { assetId: 'RARE', day: '2026-11-10', chf: 2, provider: 'coingecko' };
    upsertDailyPrices(db, [old]);
    setPriceMapping(db, 'RARE', priceSourceKey(getAsset(db, 'RARE')!));
    await service.refresh('daily');
    expect(getAsset(db, 'RARE')!.autoPrice).toMatchObject({
      ref: { coingeckoId: 'rare-coin' },
      withCoingecko: false,
      note: 'Only CoinGecko prices RARE, and no CoinGecko key is set. A free key is enough: Settings, Price sources.',
    });
    expect(listDailyPrices(db, { assetIds: ['RARE'] })).toEqual([old]);
  });

  it('lets a new source of an asset first held today take over at once, so it is quoted', async () => {
    const db = memoryDb();
    const { http } = fakeHttp(exchanges);
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), NOW.slice(0, 10));
    setPriceMapping(db, 'SUI', 'null');
    await service.refresh('all');
    expect(getPriceMapping(db, 'SUI')).toBe(priceSourceKey(getAsset(db, 'SUI')!));
    expect(listLatestPrices(db).some((row) => row.assetId === 'SUI')).toBe(true);
  });

  it('replaces the old prices when a user mapping delivers nothing (e.g. a misspelled CoinGecko id)', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.host === 'api.coingecko.com' ? jsonResponse({ error: 'coin not found' }, 404) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, 'some-key'), log: silentLog });
    addEntry(db, coin('WOO', { coingeckoId: 'woo-netwrk' }), '2026-11-10');
    upsertDailyPrices(db, [{ assetId: 'WOO', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' }]);
    setPriceMapping(db, 'WOO', '{"markets":[{"venue":"binance","symbol":"WOOUSDT","quote":"USDT"}]}');
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['WOO'] })).toEqual([]);
  });

  it('keeps the old prices when the new source delivers no day at all', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/api/v3/klines' ? jsonResponse([]) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('WOO'), '2026-11-10');
    const old = { assetId: 'WOO', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' };
    upsertDailyPrices(db, [old]);
    setPriceMapping(db, 'WOO', '{"binanceSymbol":"WOOUSDT"}');
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['WOO'] })).toEqual([old]);
  });

  it('records the source with a first latest quote, and lets a user mapping through an unsettled search', async () => {
    const { db, service } = setup();
    addEntry(db, coin('SUI'), '2026-11-10');
    await service.refresh('latest');
    expect(getPriceMapping(db, 'SUI')).toBe(priceSourceKey(getAsset(db, 'SUI')!));
    // An unsettled search result stays on the asset, but a user mapping does not wait for it.
    setAutoPrice(db, 'SUI', { ...getAsset(db, 'SUI')!.autoPrice!, settled: false });
    setAssetSettings(db, 'SUI', { priceRef: { coingeckoId: 'sui-bridged' } });
    await service.refresh('daily');
    // The asset took part: its source is now the mapping (without a key it prices nothing, Settings says why).
    expect(getPriceMapping(db, 'SUI')).toBe(priceSourceKey(getAsset(db, 'SUI')!));
    expect(listLatestPrices(db).some((row) => row.assetId === 'SUI')).toBe(false);
  });

  it('prices an asset that had no source before as soon as an unsettled one is found (nothing to keep)', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/api/1.0/public/configuration/pairs' ? jsonResponse({}, 503) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    setPriceMapping(db, 'SUI', 'null');
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ settled: false });
    expect(listDailyPrices(db, { assetIds: ['SUI'] }).length).toBeGreaterThan(0);
  });

  it('keeps the stored prices of an earlier source while a new one is not settled', async () => {
    const db = memoryDb();
    const { http } = fakeHttp((url) => (url.pathname === '/api/v3/exchangeInfo' ? jsonResponse({}, 503) : exchanges(url)));
    const service = createPriceService({ db, http, config: testConfig(NOW, null), log: silentLog });
    addEntry(db, coin('SUI'), '2026-11-10');
    // Prices of an older version's source (another key), as after an update.
    upsertDailyPrices(db, [{ assetId: 'SUI', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' }]);
    setPriceMapping(db, 'SUI', '{"coingeckoId":"sui","binanceSymbol":"SUIUSDT"}');
    await service.refresh('daily');
    expect(getAsset(db, 'SUI')!.autoPrice).toMatchObject({ settled: false });
    expect(listDailyPrices(db, { assetIds: ['SUI'] })).toEqual([{ assetId: 'SUI', day: '2026-11-10', chf: 0.5, provider: 'binance-usd' }]);
  });

  it('gives stablecoins the USD peg without any lookup, also for days older than a year', async () => {
    const { db, service, listingCalls } = setup();
    addEntry(db, coin('USDT'), '2024-03-01');
    await service.refresh('daily');
    expect(listingCalls()).toBe(0);
    const rows = listDailyPrices(db, { assetIds: ['USDT'] });
    expect(rows[0]).toMatchObject({ day: '2024-03-01', provider: 'usd-peg', chf: 0.8 });
  });
});
