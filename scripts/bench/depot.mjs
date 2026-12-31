// Made-up portfolios for the benchmarks and the old-against-new comparison: random, but the same for the same seed.
// Nothing here is real data; prices are random walks. `writeDepot` fills a freshly migrated WealthView database.

// By path, so both compared versions use the ones of this tree.
import { mulberry32 as randomFrom } from '../../server/src/demo/random';
import { newId } from '../../shared/src/ids';

export { randomFrom };

const DAY_MS = 86_400_000;

const COINS = [
  ['BTC', 'Bitcoin', 30_000, 0.028],
  ['ETH', 'Ethereum', 1_900, 0.033],
  ['SOL', 'Solana', 60, 0.045],
  ['DOT', 'Polkadot', 6, 0.04],
  ['ADA', 'Cardano', 0.4, 0.04],
  ['LINK', 'Chainlink', 12, 0.042],
  ['XRP', 'XRP', 0.6, 0.04],
  ['ARB', 'Arbitrum', 1, 0.05],
  ['OP', 'Optimism', 1.5, 0.05],
  ['AVAX', 'Avalanche', 25, 0.045],
  ['ATOM', 'Cosmos', 9, 0.04],
  ['LTC', 'Litecoin', 80, 0.035],
  ['BNB', 'BNB', 280, 0.03],
  ['DOGE', 'Dogecoin', 0.1, 0.055],
  ['UNI', 'Uniswap', 6, 0.045],
  ['AAVE', 'Aave', 90, 0.045],
  ['NEAR', 'NEAR', 3, 0.05],
  ['FIL', 'Filecoin', 5, 0.05],
  ['ALGO', 'Algorand', 0.2, 0.045],
  ['XLM', 'Stellar', 0.11, 0.04],
  ['TRX', 'TRON', 0.08, 0.03],
  ['SUI', 'Sui', 1.2, 0.055],
  ['APT', 'Aptos', 8, 0.05],
  ['INJ', 'Injective', 14, 0.055],
];

/** The benchmark's portfolio: five years on three exchanges and two hardware wallets, with an active trader's volume. */
const LARGE = { seed: 7, days: 1826, coins: 24, tradesPerDay: 2.4, rewardCoins: 5, history: true };
/** An ordinary one: two years, a few coins, about a thousand entries. */
const SMALL = { seed: 7, days: 730, coins: 6, tradesPerDay: 0.1, rewardCoins: 1, history: true };
export const DEPOTS = { large: LARGE, small: SMALL };

/**
 * `days` of history ending the day before the demo clock's today, `coins` traded, `tradesPerDay` on average,
 * `rewardCoins` with a staking reward every day, `history` with market prices since 2017. `odd` adds what is rare:
 * overrides, ignored entries, hidden assets and sources, tokens without a price, sales beyond the holdings, confirmed
 * and rejected links, gaps in the prices.
 */
export function makeDepot({ seed, days, coins, tradesPerDay, rewardCoins, history = false, odd = false }) {
  const random = randomFrom(seed);
  const between = (low, high) => low + (high - low) * random();
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (share) => random() < share;
  const lastDay = Date.parse('2026-11-20T00:00:00Z');
  const firstDay = lastDay - (days - 1) * DAY_MS;
  const dayText = (index) => new Date(firstDay + index * DAY_MS).toISOString().slice(0, 10);
  const timeOf = (index, ms) => new Date(firstDay + index * DAY_MS + Math.floor(ms)).toISOString();

  const coinList = COINS.slice(0, coins);
  const assets = [
    ...coinList.map(([id, name]) => ({ id, symbol: id, name, kind: 'crypto', decimals: 8, hidden: 0 })),
    { id: 'EUR', symbol: 'EUR', name: 'Euro', kind: 'fiat', decimals: 2, hidden: 0 },
    { id: 'USDC', symbol: 'USDC', name: 'USD Coin', kind: 'crypto', decimals: 6, hidden: 0 },
    ...Array.from({ length: odd ? 3 : 6 }, (_, index) => ({ id: `EVM:42161:0x${String(index + 1).padStart(40, '0')}`, symbol: `TKN${index + 1}`, name: `Token ${index + 1}`, kind: 'crypto', decimals: 18, hidden: odd ? Number(chance(0.3)) : 1 })),
  ];

  // Prices: random walks, no fiat rate on weekends, the last days of the walk the newest.
  const daily = [];
  const priceOf = new Map();
  const walk = (id, start, volatility, digits, fiat) => {
    let price = start;
    const list = [];
    const from = odd && !fiat && chance(0.15) ? Math.floor(between(0, days / 2)) : 0;
    for (let index = 0; index < days; index++) {
      price *= Math.exp((random() + random() + random() + random() - 2) * Math.sqrt(3) * volatility);
      const value = Number(price.toPrecision(digits));
      list.push(value);
      const weekday = new Date(firstDay + index * DAY_MS).getUTCDay();
      if (index < from || (fiat && (weekday === 0 || weekday === 6) && index > 0) || (odd && index > 0 && chance(0.01))) continue;
      daily.push({ assetId: id, day: dayText(index), chf: value, provider: fiat ? 'ecb' : 'binance-usd' });
    }
    priceOf.set(id, list);
  };
  walk('USD', 0.9, 0.003, 6, true);
  walk('EUR', 0.97, 0.002, 6, true);
  walk('USDC', 0.9, 0.0005, 8, false);
  for (const [id, , start, volatility] of coinList) walk(id, start, volatility, 9, false);
  // The market history from July 2017 up to the first day, as the server fetches it for the price charts of coins.
  const before = randomFrom(seed + 99);
  const historyDays = Math.round((firstDay - Date.parse('2017-07-01T00:00:00Z')) / DAY_MS);
  for (const [id, list] of history ? priceOf : []) {
    if (id === 'EUR' || id === 'USDC' || (odd && before() < 0.3)) continue;
    let price = list[0];
    for (let index = 1; index <= historyDays; index++) {
      price *= Math.exp((before() - 0.5) * (id === 'USD' ? 0.004 : 0.07));
      const time = firstDay - index * DAY_MS;
      if (id === 'USD' && [0, 6].includes(new Date(time).getUTCDay())) continue;
      daily.push({ assetId: id, day: new Date(time).toISOString().slice(0, 10), chf: Number(price.toPrecision(8)), provider: id === 'USD' ? 'ecb:history' : 'binance-usd:history' });
    }
  }
  const latest = [...priceOf].map(([assetId, list]) => ({ assetId, chf: Number((list.at(-1) * between(0.98, 1.02)).toPrecision(9)), time: '2026-11-21T05:45:00.000Z', provider: 'test' }));

  const sources = [
    { id: 'S-KRAKEN', kind: 'kraken', name: 'Kraken' },
    { id: 'S-REVOLUT-2', kind: 'revolutx', name: 'Revolut X 2' },
    { id: 'S-REVOLUT', kind: 'revolutx', name: 'Revolut X' },
    { id: 'S-ONEKEY', kind: 'onekey', name: 'OneKey' },
    { id: 'S-ONEKEY-2', kind: 'onekey', name: 'OneKey 2' },
  ].map((source, index) => ({ ...source, createdAt: `2021-01-0${index + 1}T00:00:00.000Z`, hidden: odd && index > 0 && chance(0.12) ? 1 : 0 }));
  const exchange = (id, sourceId, name) => ({ id, sourceId, externalId: id, name, type: 'exchange', chain: null, complete: odd && chance(0.1) ? 0 : 1 });
  const wallet = (id, sourceId, name, chain) => ({ id, sourceId, externalId: id, name, type: 'wallet', chain, complete: 1 });
  const accounts = [
    exchange('A-KRAKEN', 'S-KRAKEN', 'Kraken'),
    exchange('A-REVOLUT-2', 'S-REVOLUT-2', 'Revolut X 2'),
    exchange('A-REVOLUT', 'S-REVOLUT', 'Revolut X'),
    wallet('W-BTC', 'S-ONEKEY', 'OneKey Bitcoin', 'btc'),
    wallet('W-ETH', 'S-ONEKEY', 'OneKey Ethereum', 'evm:1'),
    wallet('W-ARB', 'S-ONEKEY', 'OneKey Arbitrum', 'evm:42161'),
    wallet('W-DOT', 'S-ONEKEY-2', 'OneKey Polkadot', 'dot'),
    wallet('W-SOL', 'S-ONEKEY-2', 'OneKey Solana', 'sol'),
  ];
  const exchanges = accounts.slice(0, 3);
  const walletOf = (coin) => ({ BTC: 'W-BTC', DOT: 'W-DOT', SOL: 'W-SOL', ARB: 'W-ARB' })[coin] ?? 'W-ETH';

  // Entries. Every amount is a decimal string of at most 8 digits; `held` keeps sales within the holdings.
  const entries = [];
  const overrides = [];
  const links = [];
  const held = new Map();
  const digitsOf = (asset) => (asset === 'CHF' || asset === 'EUR' || asset === 'USD' ? 2 : asset === 'USDC' ? 6 : 8);
  const have = (account, asset) => held.get(`${account}|${asset}`) ?? 0;
  let serial = 0;
  const book = (account, time, legs) => {
    const groupId = `g${++serial}`;
    return legs.map((leg, index) => {
      const digits = digitsOf(leg.asset);
      const amount = leg.amount.toFixed(digits).replace(/\.?0+$/, '') || '0';
      const key = `${account}|${leg.asset}`;
      held.set(key, (held.get(key) ?? 0) + Number(amount));
      const id = newId(Date.parse(time), () => Uint8Array.from({ length: 10 }, () => Math.floor(random() * 256)));
      entries.push({ id, accountId: account, externalId: `${groupId}:${index}`, time, groupId, kind: leg.kind, assetId: leg.asset, amount: amount === '-0' ? '0' : amount, txHash: leg.txHash ?? null, quoteChf: leg.quoteChf ?? null, note: null, rawJson: JSON.stringify({ made: 'up', groupId, kind: leg.kind, asset: leg.asset }) });
      return id;
    });
  };
  const price = (asset, index) => (asset === 'CHF' ? 1 : priceOf.get(asset)[index]);

  for (let index = 0; index < days; index++) {
    // Money in on each exchange once a month, the coins to a wallet every other week.
    exchanges.forEach((account, at) => {
      if (index % 30 !== at * 3) return;
      const asset = at === 2 ? 'EUR' : 'CHF';
      book(account.id, timeOf(index, 9 * 3_600_000), [{ kind: 'deposit', asset, amount: Math.round(between(500, 4000)) }]);
    });
    for (let count = Math.floor(tradesPerDay + random()); count > 0; count--) {
      const account = pick(exchanges).id;
      const cash = account === 'A-REVOLUT' ? 'EUR' : account === 'A-REVOLUT-2' && chance(0.5) ? 'USDC' : 'CHF';
      const [coin] = pick(coinList);
      const time = timeOf(index, between(0, DAY_MS - 1));
      const rate = price(coin, index) / price(cash, index);
      const holding = have(account, coin);
      const money = have(account, cash);
      const sell = holding * rate > 50 && (money < 50 || chance(0.45));
      if (sell) {
        const quantity = holding * (odd && chance(0.03) ? 1.05 : between(0.1, 0.9));
        const proceeds = quantity * rate * between(0.995, 1.002);
        book(account, time, [
          { kind: 'trade', asset: coin, amount: -quantity },
          { kind: 'trade', asset: cash, amount: proceeds, quoteChf: cash === 'CHF' && chance(0.3) ? Number(proceeds.toFixed(2)) : undefined },
          { kind: 'fee', asset: cash, amount: -proceeds * 0.0026 },
        ]);
      } else if (money > 20) {
        const spend = money * between(0.05, 0.4);
        book(account, time, [
          { kind: 'trade', asset: cash, amount: -spend },
          { kind: 'trade', asset: coin, amount: (spend / rate) * between(0.997, 1) },
          { kind: 'fee', asset: chance(0.2) ? coin : cash, amount: -(chance(0.2) ? 0 : 1) * Math.min(spend * 0.001, 5) },
        ].map((leg) => (leg.kind === 'fee' && leg.asset === coin ? { ...leg, amount: leg.amount / rate } : leg)));
      } else if (account === 'A-REVOLUT-2') book(account, time, [{ kind: 'deposit', asset: 'USDC', amount: between(200, 1500) }]);
    }
    if (index % 14 === 5) {
      const account = pick(exchanges).id;
      const [coin] = pick(coinList.slice(0, Math.min(8, coins)));
      const quantity = have(account, coin) * between(0.3, 0.8);
      if (quantity * price(coin, index) > 20) {
        const hash = chance(0.6) ? `tx:${coin}:${++serial}` : null;
        const out = book(account, timeOf(index, 14 * 3_600_000), [
          { kind: 'withdrawal', asset: coin, amount: -quantity, txHash: hash ?? undefined },
          { kind: 'fee', asset: coin, amount: -quantity * 0.0004 },
        ]);
        const arrived = book(walletOf(coin), timeOf(index, 14 * 3_600_000 + between(60_000, 7_200_000)), [{ kind: 'deposit', asset: coin, amount: quantity * (chance(0.2) ? 0.998 : 1), txHash: hash ?? `tx:${coin}:${++serial}` }]);
        if (odd && chance(0.2)) links.push({ out: out[0], into: arrived[0], state: chance(0.5) ? 'confirmed' : 'rejected' });
      }
    }
    // Staking rewards, one a day and coin.
    for (const [coin] of coinList.slice(1, 1 + rewardCoins)) {
      const account = chance(0.5) ? walletOf(coin) : 'A-KRAKEN';
      const quantity = have(account, coin) * 0.0002;
      if (quantity > 1e-7) book(account, timeOf(index, between(0, DAY_MS - 1)), [{ kind: 'income', asset: coin, amount: quantity }]);
    }
    if (chance(odd ? 0.02 : 0.004)) book('W-ARB', timeOf(index, between(0, DAY_MS - 1)), [{ kind: chance(0.5) ? 'income' : 'deposit', asset: pick(assets.slice(-3)).id, amount: between(1, 5000) }]);
    if (odd && chance(0.02)) {
      const token = pick(assets.slice(-3)).id;
      const quantity = have('W-ARB', token);
      if (quantity > 0) book('W-ARB', timeOf(index, between(0, DAY_MS - 1)), [{ kind: 'trade', asset: token, amount: -quantity * between(0.2, 1) }, { kind: 'trade', asset: 'ETH', amount: between(0.001, 0.1) }, { kind: 'fee', asset: 'ETH', amount: -0.00004 }]);
    }
    if (odd && chance(0.02)) {
      const account = pick(accounts).id;
      const [coin] = pick(coinList);
      const amount = have(account, coin) * between(0.01, 0.3);
      if (amount > 1e-6) book(account, timeOf(index, between(0, DAY_MS - 1)), [{ kind: 'internal', asset: coin, amount: -amount }, { kind: 'internal', asset: coin, amount: chance(0.7) ? amount : amount * 0.99 }]);
    }
    if (odd && chance(0.02)) {
      const account = pick(accounts).id;
      const [coin] = pick(coinList);
      const amount = have(account, coin) * between(0.01, 1.02);
      if (amount > 1e-6) book(account, timeOf(index, between(0, DAY_MS - 1)), [{ kind: pick(['withdrawal', 'adjustment']), asset: coin, amount: -amount }]);
    }
  }
  if (odd) {
    for (const entry of entries) {
      if (!chance(0.01)) continue;
      overrides.push({ entryId: entry.id, kind: chance(0.4) ? pick(['deposit', 'withdrawal', 'income', 'adjustment']) : null, chf: chance(0.4) ? Number(between(1, 900).toFixed(2)) : null, ignored: Number(chance(0.3)) });
    }
  }
  const snapshots = [...held].filter(([, quantity]) => Math.abs(quantity) > 1e-6).map(([key, quantity]) => {
    const [accountId, assetId] = key.split('|');
    return { accountId, assetId, time: '2026-11-21T05:00:00.000Z', amount: Math.max(quantity * (odd && chance(0.1) ? 1.02 : 1), 0).toFixed(8).replace(/\.?0+$/, '') };
  });
  return { assets, sources, accounts, entries, overrides, links, daily, latest, snapshots };
}

/** Fills a migrated database with a made-up portfolio. The engine tables stay empty until a recompute. */
export function writeDepot(db, depot) {
  db.transaction(() => {
    const asset = db.prepare('INSERT INTO asset (id, symbol, name, kind, decimals, hidden) VALUES (@id, @symbol, @name, @kind, @decimals, @hidden) ON CONFLICT (id) DO NOTHING');
    for (const row of depot.assets) asset.run(row);
    const source = db.prepare("INSERT INTO source (id, kind, name, config_json, enabled, sync_interval_min, created_at, hidden) VALUES (@id, @kind, @name, '{}', 1, 60, @createdAt, @hidden)");
    for (const row of depot.sources) source.run(row);
    const account = db.prepare('INSERT INTO account (id, source_id, external_id, name, type, chain, backfill_complete) VALUES (@id, @sourceId, @externalId, @name, @type, @chain, @complete)');
    for (const row of depot.accounts) account.run(row);
    const entry = db.prepare(`INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, tx_hash, quote_chf, note, raw_json)
      VALUES (@id, @accountId, @externalId, @time, @groupId, @kind, @assetId, @amount, @txHash, @quoteChf, @note, @rawJson)`);
    for (const row of depot.entries) entry.run(row);
    const override = db.prepare('INSERT INTO entry_override (entry_id, kind_override, chf_value_override, ignored) VALUES (@entryId, @kind, @chf, @ignored)');
    for (const row of depot.overrides) override.run(row);
    const link = db.prepare('INSERT INTO transfer_link (out_entry_id, in_entry_id, state) VALUES (@out, @into, @state)');
    for (const row of depot.links) link.run(row);
    const daily = db.prepare('INSERT INTO price_daily (asset_id, day, chf, provider) VALUES (@assetId, @day, @chf, @provider)');
    for (const row of depot.daily) daily.run(row);
    const latest = db.prepare('INSERT INTO price_latest (asset_id, chf, time, provider) VALUES (@assetId, @chf, @time, @provider)');
    for (const row of depot.latest) latest.run(row);
    const snapshot = db.prepare('INSERT INTO balance_snapshot (account_id, asset_id, time, amount, aligned) VALUES (@accountId, @assetId, @time, @amount, 1)');
    for (const row of depot.snapshots) snapshot.run(row);
  })();
}
