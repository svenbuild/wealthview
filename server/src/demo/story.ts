// The demo story (DESIGN.md 7.1): 3 years, three V1 source kinds, ~12 assets, fixed prices. Pure data, no network.
// The seed writes it into demo.db through the fake connector; the engine tests use the exported plain data.
// Everything is deterministic: a seeded random generator, fixed dates, fixed generation order.
import {
  dayRange,
  newId,
  rawToEntry,
  TRANSIT_ACCOUNT_ID,
  TRANSIT_SOURCE_ID,
  type Account,
  type Asset,
  type Entry,
  type PriceDaily,
  type PriceLatest,
  type RawAccount,
  type RawBalance,
  type RawEntry,
  type RawEntryKind,
  type SourceKind,
  type SyncState,
  type TransferLink,
} from '@wealthview/shared';
import { DEMO_NOW } from '../config';
import { KNOWN_COINS } from '../prices/assets';
import { dayOf, isWeekend } from '../prices/util';
import type { FakeSourceData } from '../connectors/fake/index';
import type { KurslisteYear } from '../tax/kursliste';
import { mulberry32 } from './random';

export const DEMO_START_DAY = '2023-11-21';
export const DEMO_END_DAY = '2026-11-20';
/** The demo "now": daily prices cover the completed days up to DEMO_END_DAY, latest prices carry this time. */
export const DEMO_END_TIME = DEMO_NOW;

/** The unpriced demo token (an Arbitrum airdrop, held for three weeks only). */
export const DEMO_UNPRICED_ASSET = 'EVM:42161:0x5d3a1f4b2c8e9a7d6b0c1e2f3a4b5c6d7e8f9a0b';

// ---- Deterministic helpers ----

export function hashSeed(text: string): number {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

const idRandom = mulberry32(42);
function demoId(time: string): string {
  return newId(Date.parse(time), () => Uint8Array.from({ length: 10 }, () => Math.floor(idRandom() * 256)));
}

export const DAYS = dayRange(DEMO_START_DAY, DEMO_END_DAY);
/** First day of the market history before the demo's first entry (BTC, ETH, SOL and the USD rate). */
const DEMO_HISTORY_DAY = '2021-01-01';
const HISTORY_DAYS = dayRange(DEMO_HISTORY_DAY, DAYS[0]!).slice(0, -1);

function at(day: string, hour: number, minute = 0): string {
  return `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
}

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function decimal(value: number, decimals: number): string {
  const text = round(value, decimals).toFixed(decimals);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

// ---- Assets ----

interface AssetSpec {
  asset: Asset;
  /**
   * Start and end price in CHF and daily volatility of the log price walk. `history`: the price on DEMO_HISTORY_DAY,
   * for market history before the first entry (the asset price chart shows it).
   */
  walk?: { start: number; end: number; volatility: number; history?: number };
}

function asset(id: string, symbol: string, name: string, kind: Asset['kind'], decimals: number, priceRef: Asset['priceRef'], binancePair?: string): Asset {
  const autoPrice = binancePair
    ? { ref: { coingeckoId: KNOWN_COINS[id]?.coingeckoId, markets: [{ venue: 'binance' as const, symbol: binancePair, quote: 'USDT' }] }, note: null, resolvedAt: '2023-12-01T00:00:00.000Z', withCoingecko: false, heldOn: [], settled: true }
    : null;
  return { id, symbol, name, kind, decimals, priceRef, autoPrice, hidden: false };
}

const ASSET_SPECS: AssetSpec[] = [
  { asset: asset('CHF', 'CHF', 'Swiss franc', 'fiat', 2, { fiat: 'CHF' }) },
  { asset: asset('USD', 'USD', 'US dollar', 'fiat', 2, { fiat: 'USD' }), walk: { start: 0.885, end: 0.8, volatility: 0.003, history: 0.89 } },
  { asset: asset('EUR', 'EUR', 'Euro', 'fiat', 2, { fiat: 'EUR' }), walk: { start: 0.965, end: 0.935, volatility: 0.002 } },
  { asset: asset('BTC', 'BTC', 'Bitcoin', 'crypto', 8, null, 'BTCUSDT'), walk: { start: 33_000, end: 84_500, volatility: 0.028, history: 26_000 } },
  { asset: asset('ETH', 'ETH', 'Ethereum', 'crypto', 18, null, 'ETHUSDT'), walk: { start: 1_780, end: 2_650, volatility: 0.033, history: 650 } },
  { asset: asset('SOL', 'SOL', 'Solana', 'crypto', 9, null, 'SOLUSDT'), walk: { start: 52, end: 128, volatility: 0.045, history: 1.4 } },
  { asset: asset('DOT', 'DOT', 'Polkadot', 'crypto', 10, null, 'DOTUSDT'), walk: { start: 4.9, end: 3.6, volatility: 0.04 } },
  { asset: asset('ADA', 'ADA', 'Cardano', 'crypto', 6, null, 'ADAUSDT'), walk: { start: 0.33, end: 0.52, volatility: 0.04 } },
  { asset: asset('LINK', 'LINK', 'Chainlink', 'crypto', 18, null, 'LINKUSDT'), walk: { start: 12.8, end: 14.2, volatility: 0.042 } },
  { asset: asset('ARB', 'ARB', 'Arbitrum', 'crypto', 18, null, 'ARBUSDT'), walk: { start: 1.0, end: 0.31, volatility: 0.05 } },
  { asset: asset('USDC', 'USDC', 'USD Coin', 'crypto', 6, null) },
  { asset: asset(DEMO_UNPRICED_ASSET, 'MOON', 'Moon Token', 'crypto', 18, null) },
];

export const demoAssets: Asset[] = ASSET_SPECS.map((spec) => spec.asset);

// ---- Prices (CHF, end of UTC day) ----

/** Log-price random walk over `days` bent to hit the end price exactly (Brownian bridge). */
export function walk(symbol: string, spec: { start: number; end: number; volatility: number }, days = DAYS): number[] {
  const random = mulberry32(hashSeed(symbol));
  const steps = [0];
  for (let i = 1; i < days.length; i++) {
    // Sum of uniforms approximates a normal step.
    const normal = (random() + random() + random() + random() - 2) * Math.sqrt(3);
    steps.push(steps[i - 1]! + normal * spec.volatility);
  }
  const last = steps[steps.length - 1]!;
  const span = Math.log(spec.end / spec.start);
  return steps.map((step, i) => {
    const t = i / (steps.length - 1);
    return spec.start * Math.exp(step - t * last + t * span);
  });
}

function buildPrices(): PriceDaily[] {
  const prices: PriceDaily[] = [];
  const usdSeries = walk('USD', ASSET_SPECS[1]!.walk!);
  for (const spec of ASSET_SPECS) {
    const id = spec.asset.id;
    if (id === 'CHF' || id === DEMO_UNPRICED_ASSET) continue;
    const decimals = spec.asset.kind === 'fiat' || id === 'USDC' ? 6 : 4;
    const series =
      id === 'USDC'
        ? usdSeries.map((usd, i) => usd * (1 + (mulberry32(hashSeed(`USDC${i}`))() - 0.5) * 0.002))
        : walk(id, spec.walk!);
    // The history walk runs from its price to the start price, reached on the first demo day (the main walk's).
    const history = spec.walk?.history;
    const before = history === undefined ? [] : walk(`${id}-history`, { ...spec.walk!, end: spec.walk!.start, start: history }, [...HISTORY_DAYS, DAYS[0]!]).slice(0, -1);
    const values = [...before, ...series];
    (before.length > 0 ? [...HISTORY_DAYS, ...DAYS] : DAYS).forEach((day, i) => {
      // Like ECB reference rates, fiat has no weekend observations (carried forward at read time).
      if (spec.asset.kind === 'fiat' && isWeekend(day)) return;
      prices.push({ assetId: id, day, chf: round(values[i]!, decimals), provider: 'demo' });
    });
  }
  return prices;
}

export const demoPrices: PriceDaily[] = buildPrices();

const priceIndex = new Map<string, number>();
for (const price of demoPrices) priceIndex.set(`${price.assetId}|${price.day}`, price.chf);

/** CHF price of an asset on a day (fiat: last weekday rate). */
export function demoPrice(assetId: string, day: string): number | null {
  if (assetId === 'CHF') return 1;
  for (let time = Date.parse(`${day}T00:00:00Z`), tries = 0; tries < 5; tries++, time -= 86_400_000) {
    const value = priceIndex.get(`${assetId}|${dayOf(new Date(time))}`);
    if (value !== undefined) return value;
  }
  return null;
}

/** Latest quotes: the last close moved a little (crypto up to +-2 %, fiat and USDC up to +-0.1 %), so "today" moves. */
export const demoLatest: PriceLatest[] = demoAssets
  .filter((item) => item.id !== 'CHF' && item.id !== DEMO_UNPRICED_ASSET)
  .map((item) => {
    const steady = item.kind === 'fiat' || item.id === 'USDC';
    const move = (mulberry32(hashSeed(`latest${item.id}`))() - 0.5) * (steady ? 0.002 : 0.04);
    const chf = round(demoPrice(item.id, DEMO_END_DAY)! * (1 + move), steady ? 6 : 4);
    return { assetId: item.id, chf, time: DEMO_END_TIME, provider: 'demo' };
  });

// ---- ESTV Kursliste 2025 (made up) ----

/**
 * A made-up ESTV Kursliste 2025 for the tax export: the demo price of 31.12.2025 moved by up to 1 %. ARB is left out
 * (it is not in the real list either), so the document shows a coin valued with the app's own price.
 */
export const demoKursliste: KurslisteYear = {
  year: 2025,
  source: 'Demo: made-up values, not the real ESTV Kursliste',
  importedAt: '2026-01-12T08:00:00.000Z',
  // Valor numbers made up too (9000001, 9000002, ...), like the test sample's.
  coins: (['BTC', 'ETH', 'SOL', 'DOT', 'ADA', 'LINK', 'USDC'] as const).map((id, index) => ({
    symbol: id,
    name: demoAssets.find((item) => item.id === id)!.name,
    valor: String(9000001 + index),
    chf: round(demoPrice(id, '2025-12-31')! * (1 + (mulberry32(hashSeed(`kursliste${id}`))() - 0.5) * 0.02), 6),
  })),
  currencies: (['EUR', 'USD'] as const).map((code) => ({ code, chf: round(demoPrice(code, '2025-12-31')!, 5) })),
  securities: {},
};

// ---- Sources and accounts ----

/** The source kinds the demo story has a source of; the other kinds can be added, but serve no data in the demo. */
export const DEMO_KINDS = ['kraken', 'revolutx', 'onekey'] as const satisfies readonly SourceKind[];
export type DemoKind = (typeof DEMO_KINDS)[number];

interface DemoSource {
  id: string;
  kind: DemoKind;
  name: string;
  config: Record<string, unknown>;
  syncIntervalMin: number;
  createdAt: string;
}

const EVM_ADDRESS = '0x8ba1f109551bd432803012645ac136ddd64dba72';
const BTC_ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';

const SOURCE_CREATED = '2023-11-21T08:00:00.000Z';
export const demoSources: Record<DemoKind, DemoSource> = {
  kraken: { id: demoId(SOURCE_CREATED), kind: 'kraken', name: 'Kraken', config: {}, syncIntervalMin: 60, createdAt: SOURCE_CREATED },
  revolutx: { id: demoId(SOURCE_CREATED), kind: 'revolutx', name: 'Revolut X', config: {}, syncIntervalMin: 60, createdAt: SOURCE_CREATED },
  onekey: {
    id: demoId(SOURCE_CREATED),
    kind: 'onekey',
    name: 'OneKey',
    config: {
      btcWallets: [{ label: 'Savings', xpub: BTC_ZPUB, scriptType: 'p2wpkh' }],
      evmAddresses: [{ label: 'Main', address: EVM_ADDRESS, chains: ['1', '42161'] }],
    },
    syncIntervalMin: 360,
    createdAt: SOURCE_CREATED,
  },
};

const RAW_ACCOUNTS: Record<DemoKind, RawAccount[]> = {
  kraken: [{ externalId: 'spot', name: 'Kraken', type: 'exchange', chain: null, historyComplete: true }],
  revolutx: [{ externalId: 'main', name: 'Revolut X', type: 'exchange', chain: null, historyComplete: true }],
  onekey: [
    { externalId: 'btc:savings', name: 'OneKey Bitcoin', type: 'wallet', chain: 'btc', historyComplete: true },
    { externalId: `evm:1:${EVM_ADDRESS}`, name: 'OneKey Ethereum', type: 'wallet', chain: 'evm:1', historyComplete: true },
    { externalId: `evm:42161:${EVM_ADDRESS}`, name: 'OneKey Arbitrum', type: 'wallet', chain: 'evm:42161', historyComplete: true },
  ],
};

const KRAKEN = 'spot';
const REVOLUT = 'main';
const BTC_WALLET = 'btc:savings';
const ETH_WALLET = `evm:1:${EVM_ADDRESS}`;
const ARB_WALLET = `evm:42161:${EVM_ADDRESS}`;

function sourceOfAccount(accountExternalId: string): DemoKind {
  if (accountExternalId === KRAKEN) return 'kraken';
  if (accountExternalId === REVOLUT) return 'revolutx';
  return 'onekey';
}

// ---- Entries ----

interface Leg {
  kind: RawEntryKind;
  asset: string;
  amount: number;
  txHash?: string;
}

const rawEntries: Record<DemoKind, RawEntry[]> = { kraken: [], revolutx: [], onekey: [] };
const holdings = new Map<string, number>();

function decimalsOf(assetId: string): number {
  if (assetId === 'CHF' || assetId === 'EUR' || assetId === 'USD') return 2;
  if (assetId === 'USDC') return 6;
  if (assetId === DEMO_UNPRICED_ASSET || assetId === 'ARB') return 4;
  return 8;
}

function held(account: string, assetId: string): number {
  return holdings.get(`${account}|${assetId}`) ?? 0;
}

/** Adds one record (group) to the story. Returns the external ids of its legs. */
function record(account: string, time: string, groupId: string, legs: Leg[]): string[] {
  const principal = legs.filter((leg) => leg.kind !== 'fee');
  return legs.map((leg) => {
    const amount = round(leg.amount, decimalsOf(leg.asset));
    const externalId =
      leg.kind === 'fee' ? `${groupId}:fee` : principal.length === 1 ? groupId : `${groupId}:${principal.indexOf(leg)}`;
    const key = `${account}|${leg.asset}`;
    holdings.set(key, round((holdings.get(key) ?? 0) + amount, 10));
    rawEntries[sourceOfAccount(account)].push({
      accountExternalId: account,
      externalId,
      time,
      groupId,
      kind: leg.kind,
      asset: leg.asset,
      amount: decimal(amount, decimalsOf(leg.asset)),
      txHash: leg.txHash,
      raw: { demo: true, groupId, kind: leg.kind },
    });
    return externalId;
  });
}

function price(assetId: string, day: string): number {
  const value = demoPrice(assetId, day);
  if (value === null) throw new Error(`Demo story has no price for ${assetId} on ${day}`);
  return value;
}

/** Exchange buy paid with fiat: trade legs plus a fee leg in the fiat currency. */
function buy(account: string, time: string, groupId: string, fiat: string, spend: number, assetId: string, feeRate: number): void {
  const day = time.slice(0, 10);
  const quantity = (spend * price(fiat, day)) / price(assetId, day) / 1.001;
  record(account, time, groupId, [
    { kind: 'trade', asset: fiat, amount: -spend },
    { kind: 'trade', asset: assetId, amount: quantity },
    { kind: 'fee', asset: fiat, amount: -spend * feeRate },
  ]);
}

function hash(label: string): string {
  const random = mulberry32(hashSeed(label));
  return Array.from({ length: 64 }, () => Math.floor(random() * 16).toString(16)).join('');
}

/** Intended transfer pairs of the story. The engine must find these itself; tests and mocks may compare. */
interface DemoTransfer {
  out: { account: string; externalId: string };
  in: { account: string; externalId: string }[];
  /** auto: the matcher pairs them; ambiguous: review list; user: only via the stored demo link. */
  expected: 'auto' | 'ambiguous' | 'user';
}
const transfers: DemoTransfer[] = [];

export function months(): string[] {
  const result: string[] = [];
  for (let year = 2023; year <= 2026; year++) {
    for (let month = 1; month <= 12; month++) {
      const key = `${year}-${String(month).padStart(2, '0')}`;
      if (key >= '2023-12' && key <= '2026-11') result.push(key);
    }
  }
  return result;
}

const ALTS = ['SOL', 'DOT', 'ADA', 'LINK'];

function buildStory(): void {
  months().forEach((month, index) => {
    // Kraken: monthly CHF savings plan.
    record(KRAKEN, at(`${month}-03`, 9), `kr-dep-${month}`, [{ kind: 'deposit', asset: 'CHF', amount: 1500 }]);
    buy(KRAKEN, at(`${month}-04`, 10), `kr-buy-${month}-btc`, 'CHF', 700, 'BTC', 0.0026);
    buy(KRAKEN, at(`${month}-04`, 10, 5), `kr-buy-${month}-eth`, 'CHF', 400, 'ETH', 0.0026);
    buy(KRAKEN, at(`${month}-04`, 10, 10), `kr-buy-${month}-alt`, 'CHF', 300, ALTS[index % ALTS.length]!, 0.0026);

    // Kraken ETH staking rewards (after moving ETH into Earn, see below).
    if (month >= '2024-03') {
      const staked = Math.max(held(KRAKEN, 'ETH'), 0);
      record(KRAKEN, at(`${month}-15`, 3), `kr-reward-${month}`, [{ kind: 'income', asset: 'ETH', amount: (staked * 0.03) / 12 }]);
    }

    // Revolut X (launched 2024): monthly EUR deposit and two buys.
    if (month >= '2024-02') {
      record(REVOLUT, at(`${month}-10`, 12), `rx-dep-${month}`, [{ kind: 'deposit', asset: 'EUR', amount: 500 }]);
      buy(REVOLUT, at(`${month}-10`, 12, 30), `rx-buy-${month}-btc`, 'EUR', 300, 'BTC', 0.0009);
      buy(REVOLUT, at(`${month}-10`, 12, 35), `rx-buy-${month}-eth`, 'EUR', 195, 'ETH', 0.0009);
    }

    // Quarterly BTC withdrawal from Kraken to the OneKey wallet (no hash on Kraken: amount match).
    if (['03', '09'].includes(month.slice(5)) && month >= '2024-03' && month <= '2026-03') {
      const quantity = round(Math.min(0.05, held(KRAKEN, 'BTC') * 0.8), 8);
      const day = `${month}-20`;
      const [outId] = record(KRAKEN, at(day, 14), `kr-wd-${month}-btc`, [
        { kind: 'withdrawal', asset: 'BTC', amount: -quantity },
        { kind: 'fee', asset: 'BTC', amount: -0.00002 },
      ]);
      const txid = hash(`btc-${month}`);
      const [inId] = record(BTC_WALLET, at(day, 14, 40), txid, [{ kind: 'deposit', asset: 'BTC', amount: quantity, txHash: `btc:${txid}` }]);
      transfers.push({ out: { account: KRAKEN, externalId: outId! }, in: [{ account: BTC_WALLET, externalId: inId! }], expected: 'auto' });
    }

    // Revolut X rewards (small BTC reward each quarter).
    if (month >= '2024-04' && ['01', '04', '07', '10'].includes(month.slice(5))) {
      record(REVOLUT, at(`${month}-25`, 6), `rx-reward-${month}`, [{ kind: 'income', asset: 'BTC', amount: 4 / price('BTC', `${month}-25`) }]);
    }
  });
}

function buildEvents(): void {
  // One internal move: Kraken spot ETH into Earn (both legs in the same account, sums to zero).
  record(KRAKEN, at('2024-02-15', 8), 'kr-earn-alloc', [
    { kind: 'internal', asset: 'ETH', amount: -0.3 },
    { kind: 'internal', asset: 'ETH', amount: 0.3 },
  ]);

  // USD on Kraken: a USD deposit and a SOL buy paid in USD (fiat leg valued at that day's rate in both currencies).
  record(KRAKEN, at('2024-06-10', 9), 'kr-dep-usd', [{ kind: 'deposit', asset: 'USD', amount: 2000 }]);
  buy(KRAKEN, at('2024-06-10', 9, 30), 'kr-buy-usd-sol', 'USD', 1500, 'SOL', 0.0026);

  // Gift: external BTC deposit to the wallet.
  const giftTx = hash('btc-gift');
  record(BTC_WALLET, at('2024-07-01', 17), giftTx, [{ kind: 'deposit', asset: 'BTC', amount: 0.02, txHash: `btc:${giftTx}` }]);

  // Revolut X buy funded directly from the regular Revolut account: funding deposit (own group), then the trade.
  record(REVOLUT, at('2024-11-08', 14, 59), 'rx-funded:funding', [{ kind: 'deposit', asset: 'EUR', amount: 1001 }]);
  buy(REVOLUT, at('2024-11-08', 15), 'rx-funded', 'EUR', 1000, 'BTC', 0.001);

  // Revolut X sends ETH to the OneKey Ethereum address (same tx hash on both sides: hash match).
  const sendTx = hash('rx-send-eth');
  const [rxOut] = record(REVOLUT, at('2024-12-02', 11), 'rx-send-eth', [
    { kind: 'withdrawal', asset: 'ETH', amount: -0.4, txHash: `evm:1:0x${sendTx}` },
    { kind: 'fee', asset: 'ETH', amount: -0.0015 },
  ]);
  const [rxIn] = record(ETH_WALLET, at('2024-12-02', 11, 3), `evm:1:0x${sendTx}`, [
    { kind: 'deposit', asset: 'ETH', amount: 0.4, txHash: `evm:1:0x${sendTx}` },
  ]);
  transfers.push({ out: { account: REVOLUT, externalId: rxOut! }, in: [{ account: ETH_WALLET, externalId: rxIn! }], expected: 'auto' });

  // Airdrop of ARB on Arbitrum (income), held until the end.
  const arbTx = hash('arb-airdrop');
  record(ARB_WALLET, at('2024-03-23', 13), `evm:42161:0x${arbTx}`, [{ kind: 'income', asset: 'ARB', amount: 250, txHash: `evm:42161:0x${arbTx}` }]);

  // Kraken conversion BTC -> ETH (a crypto swap with a BTC fee).
  const convertDay = '2025-08-05';
  const btcOut = 0.05;
  record(KRAKEN, at(convertDay, 16), 'kr-convert', [
    { kind: 'trade', asset: 'BTC', amount: -btcOut },
    { kind: 'trade', asset: 'ETH', amount: (btcOut * price('BTC', convertDay)) / price('ETH', convertDay) / 1.002 },
    { kind: 'fee', asset: 'BTC', amount: -0.0001 },
  ]);

  // Kraken sells SOL for CHF.
  record(KRAKEN, at('2025-03-12', 10), 'kr-sell-sol', [
    { kind: 'trade', asset: 'SOL', amount: -10 },
    { kind: 'trade', asset: 'CHF', amount: 10 * price('SOL', '2025-03-12') * 0.999 },
    { kind: 'fee', asset: 'CHF', amount: -10 * price('SOL', '2025-03-12') * 0.0026 },
  ]);

  // Ambiguous transfer: Kraken withdraws 0.6 ETH; two equal deposits arrive (Ethereum and Arbitrum). Review list.
  const ambiguousDay = '2025-05-14';
  const [krEthOut] = record(KRAKEN, at(ambiguousDay, 10), 'kr-wd-eth', [
    { kind: 'withdrawal', asset: 'ETH', amount: -0.6 },
    { kind: 'fee', asset: 'ETH', amount: -0.0015 },
  ]);
  const ethTx = hash('ambiguous-eth');
  const arbDepositTx = hash('ambiguous-arb');
  const [ethIn] = record(ETH_WALLET, at(ambiguousDay, 10, 30), `evm:1:0x${ethTx}`, [
    { kind: 'deposit', asset: 'ETH', amount: 0.6, txHash: `evm:1:0x${ethTx}` },
  ]);
  const [arbIn] = record(ARB_WALLET, at(ambiguousDay, 10, 30), `evm:42161:0x${arbDepositTx}`, [
    { kind: 'deposit', asset: 'ETH', amount: 0.6, txHash: `evm:42161:0x${arbDepositTx}` },
  ]);
  transfers.push({
    out: { account: KRAKEN, externalId: krEthOut! },
    in: [
      { account: ETH_WALLET, externalId: ethIn! },
      { account: ARB_WALLET, externalId: arbIn! },
    ],
    expected: 'ambiguous',
  });

  // Bridge Ethereum -> Arbitrum: two different hashes never auto-match; the user confirmed the pair (demoLinks).
  const bridgeOutTx = hash('bridge-out');
  const bridgeInTx = hash('bridge-in');
  const [bridgeOut] = record(ETH_WALLET, at('2025-06-01', 9), `evm:1:0x${bridgeOutTx}`, [
    { kind: 'withdrawal', asset: 'ETH', amount: -0.3, txHash: `evm:1:0x${bridgeOutTx}` },
    { kind: 'fee', asset: 'ETH', amount: -0.0008 },
  ]);
  const [bridgeIn] = record(ARB_WALLET, at('2025-06-01', 9, 12), `evm:42161:0x${bridgeInTx}`, [
    { kind: 'deposit', asset: 'ETH', amount: 0.2995, txHash: `evm:42161:0x${bridgeInTx}` },
  ]);
  transfers.push({ out: { account: ETH_WALLET, externalId: bridgeOut! }, in: [{ account: ARB_WALLET, externalId: bridgeIn! }], expected: 'user' });

  // DEX swap on Arbitrum: ETH -> USDC (the stablecoin), gas paid in ETH.
  const swapDay = '2025-07-10';
  const swapTx = hash('dex-swap');
  record(ARB_WALLET, at(swapDay, 18), `evm:42161:0x${swapTx}`, [
    { kind: 'trade', asset: 'ETH', amount: -0.2, txHash: `evm:42161:0x${swapTx}` },
    { kind: 'trade', asset: 'USDC', amount: (0.2 * price('ETH', swapDay)) / price('USDC', swapDay) * 0.997, txHash: `evm:42161:0x${swapTx}` },
    { kind: 'fee', asset: 'ETH', amount: -0.00004, txHash: `evm:42161:0x${swapTx}` },
  ]);

  // Unpriced token: airdropped, then swapped into ETH three weeks later (valued from the ETH side).
  const moonDropTx = hash('moon-drop');
  record(ARB_WALLET, at('2026-03-01', 7), `evm:42161:0x${moonDropTx}`, [
    { kind: 'income', asset: DEMO_UNPRICED_ASSET, amount: 1000, txHash: `evm:42161:0x${moonDropTx}` },
  ]);
  const moonSwapTx = hash('moon-swap');
  record(ARB_WALLET, at('2026-03-20', 19), `evm:42161:0x${moonSwapTx}`, [
    { kind: 'trade', asset: DEMO_UNPRICED_ASSET, amount: -1000, txHash: `evm:42161:0x${moonSwapTx}` },
    { kind: 'trade', asset: 'ETH', amount: 0.05, txHash: `evm:42161:0x${moonSwapTx}` },
    { kind: 'fee', asset: 'ETH', amount: -0.00003, txHash: `evm:42161:0x${moonSwapTx}` },
  ]);

  // BTC payment from the wallet to someone else (external withdrawal with miner fee).
  const payTx = hash('btc-payment');
  record(BTC_WALLET, at('2025-11-02', 20), payTx, [
    { kind: 'withdrawal', asset: 'BTC', amount: -0.03, txHash: `btc:${payTx}` },
    { kind: 'fee', asset: 'BTC', amount: -0.000012, txHash: `btc:${payTx}` },
  ]);

  // CHF withdrawal from Kraken to the bank.
  record(KRAKEN, at('2025-12-15', 9), 'kr-wd-chf', [{ kind: 'withdrawal', asset: 'CHF', amount: -2000 }]);
}

// Generation order is fixed: monthly plan first, then the one-off events, all sorted by time per source afterwards.
buildStory();
buildEvents();
for (const list of Object.values(rawEntries)) {
  list.sort((a, b) => a.time.localeCompare(b.time) || a.externalId.localeCompare(b.externalId));
  // Guard: no account ever holds a negative quantity (checked per group, legs of a group settle together).
  const running = new Map<string, number>();
  let index = 0;
  while (index < list.length) {
    const group = list[index]!.groupId;
    const touched: string[] = [];
    for (; index < list.length && list[index]!.groupId === group; index++) {
      const entry = list[index]!;
      const key = `${entry.accountExternalId}|${entry.asset}`;
      running.set(key, (running.get(key) ?? 0) + Number(entry.amount));
      touched.push(key);
    }
    for (const key of touched) {
      if (running.get(key)! < -1e-9) throw new Error(`Demo story oversells ${key} in group ${group}`);
    }
  }
}

/** Balances reported by the sources at the demo end. Kraken DOT is 1.2 % higher: the seeded reconciliation drift. */
function balancesOf(kind: DemoKind): RawBalance[] {
  const result: RawBalance[] = [];
  for (const account of RAW_ACCOUNTS[kind]) {
    for (const item of demoAssets) {
      const quantity = held(account.externalId, item.id);
      if (Math.abs(quantity) < 1e-12) continue;
      const reported = kind === 'kraken' && item.id === 'DOT' ? quantity * 1.012 : quantity;
      result.push({
        accountExternalId: account.externalId,
        asset: item.id,
        amount: decimal(reported, decimalsOf(item.id)),
        time: DEMO_END_TIME,
        aligned: true,
      });
    }
  }
  return result;
}

export const demoSourceData: Record<DemoKind, FakeSourceData> = {
  kraken: { accounts: RAW_ACCOUNTS.kraken, balances: balancesOf('kraken'), entries: rawEntries.kraken },
  revolutx: { accounts: RAW_ACCOUNTS.revolutx, balances: balancesOf('revolutx'), entries: rawEntries.revolutx },
  onekey: {
    accounts: RAW_ACCOUNTS.onekey,
    balances: balancesOf('onekey'),
    entries: rawEntries.onekey,
    assets: demoAssets.filter((asset) => asset.id === DEMO_UNPRICED_ASSET),
  },
};

// ---- Plain data with ids (what the seed stores) ----

export const demoAccounts: Account[] = [
  {
    id: TRANSIT_ACCOUNT_ID,
    sourceId: TRANSIT_SOURCE_ID,
    externalId: 'transit',
    name: 'In transit',
    type: 'transit',
    chain: null,
    backfillComplete: true,
  },
  ...Object.values(demoSources).flatMap((source) =>
    RAW_ACCOUNTS[source.kind].map((raw) => ({
      id: demoId(source.createdAt),
      sourceId: source.id,
      externalId: raw.externalId,
      name: raw.name,
      type: raw.type,
      chain: raw.chain,
      backfillComplete: raw.historyComplete,
    })),
  ),
];

export function demoAccountId(sourceKind: DemoKind, externalId: string): string {
  const sourceId = demoSources[sourceKind].id;
  const account = demoAccounts.find((item) => item.sourceId === sourceId && item.externalId === externalId);
  if (!account) throw new Error(`Unknown demo account ${externalId}`);
  return account.id;
}

/** Entry ids are derived from the entry time and a fixed random stream, in a fixed order. */
export const demoEntries: Entry[] = (Object.keys(rawEntries) as DemoKind[]).flatMap((kind) =>
  rawEntries[kind].map((raw) => rawToEntry(raw, demoAccountId(kind, raw.accountExternalId), demoId(raw.time))),
);

export function demoEntryId(accountExternalId: string, externalId: string): string {
  const accountId = demoAccountId(sourceOfAccount(accountExternalId), accountExternalId);
  const entry = demoEntries.find((item) => item.accountId === accountId && item.externalId === externalId);
  if (!entry) throw new Error(`Unknown demo entry ${externalId}`);
  return entry.id;
}

export const demoTransfers: { outEntryId: string; inEntryIds: string[]; expected: DemoTransfer['expected'] }[] = transfers.map((item) => ({
  outEntryId: demoEntryId(item.out.account, item.out.externalId),
  inEntryIds: item.in.map((side) => demoEntryId(side.account, side.externalId)),
  expected: item.expected,
}));

/** Stored user decisions: the confirmed bridge pair. */
export const demoLinks: TransferLink[] = demoTransfers
  .filter((item) => item.expected === 'user')
  .map((item) => ({ outEntryId: item.outEntryId, inEntryId: item.inEntryIds[0]!, state: 'confirmed' }));

/** Sync state per source: Revolut X shows the seeded failed sync. */
export const demoSyncStates: Record<DemoKind, Omit<SyncState, 'sourceId' | 'checkpoint' | 'window' | 'cursor' | 'retryAt' | 'note'>> = {
  kraken: { lastRunAt: '2026-11-21T05:40:00.000Z', lastOkAt: '2026-11-21T05:40:00.000Z', lastError: null },
  revolutx: {
    lastRunAt: '2026-11-21T05:25:00.000Z',
    lastOkAt: '2026-11-20T05:25:00.000Z',
    lastError: 'HTTP 503 from revx.revolut.com: service unavailable (demo)',
  },
  onekey: { lastRunAt: '2026-11-21T00:00:00.000Z', lastOkAt: '2026-11-21T00:00:00.000Z', lastError: null },
};
