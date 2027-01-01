// States of web/src/screens.ts (ShotState) for `npm run screenshots`: the demo server's answers
// rewritten in the browser (Playwright page.route), so the awkward cases can be looked at
// without a special server. Each state lists API paths and how their JSON answer changes.

import REVIEW from '../web/src/api/mock/transferReview.CHF.json' with { type: 'json' };
import { PLAN } from '../web/src/pages/plan/fixture.ts';

const KRAKEN = '01HFRE9B00K5SDNASCGS2SZQBR';

/** Warnings as they can come with many coins: 4 assets without price and 2 internal moves that do not balance. */
function manyWarnings(overview) {
  const unpriced = [
    ['AAA', 'Coin A'],
    ['BBB', 'Coin B'],
    ['CCC', 'Coin C'],
    ['DDD', 'Coin D'],
  ].map(([symbol, name]) => ({ kind: 'unpriced', message: `${symbol} (${name}) has no price source. Map it in Settings.`, ref: symbol }));
  const unbalanced = [
    ['ETH', '-0.001'],
    ['SOL', '0.02'],
  ].map(([symbol, residual], index) => ({
    kind: 'unbalanced_internal',
    message: `An internal move of ${symbol} does not balance (${residual}); booked as adjustment.`,
    ref: `group-${index}`,
  }));
  return { ...overview, warnings: [...unpriced, ...unbalanced] };
}

/** Kraken reading its history for the first time: syncing, never finished, 1'500 ledger entries read so far. */
function firstImportSources(answer) {
  return {
    ...answer,
    sources: answer.sources.map((source) =>
      source.id === KRAKEN
        ? {
            ...source,
            status: 'syncing',
            lastOkAt: null,
            lastRunAt: null,
            lastError: null,
            entriesCount: 0,
            progress: { done: 1500, label: 'Kraken ledger entries' },
            accounts: source.accounts.map((account) => ({ ...account, backfillComplete: false })),
          }
        : source,
    ),
  };
}

function firstImportOverview(overview) {
  const account = { kind: 'incomplete_history', message: 'Kraken: the history is not complete, P/L may be incomplete.', ref: '01HFRE9B005KBQSKTHEC4GV3MR' };
  return { ...overview, warnings: [account] };
}

/**
 * A gain beside a negative percent of the money put in (the hero must show the amount alone) and negative net invested
 * (more withdrawn than deposited: coins sent to a wallet that is not connected).
 */
function awkwardOverview(overview) {
  const tiles = overview.tiles;
  return {
    ...overview,
    tiles: {
      ...tiles,
      netInvested: -1500,
      changeRange: { ...tiles.changeRange, value: 2500, pctOfMoneyIn: -0.4 },
      totalPnl: { ...tiles.totalPnl, pctOfMoneyIn: null },
    },
  };
}

/**
 * Many well-known coins, so each official logo shows at list size, plus a coin only the open CC0 set
 * has (DASH) and one without any logo (MOON, the letter circle). Amounts are the demo's, copied from its ARB row.
 */
const COINS = [
  ['BTC', 'Bitcoin'], ['ETH', 'Ethereum'], ['XRP', 'XRP'], ['BNB', 'BNB'], ['TRX', 'TRON'], ['LTC', 'Litecoin'], ['BCH', 'Bitcoin Cash'], ['XLM', 'Stellar'],
  ['HBAR', 'Hedera'], ['ATOM', 'Cosmos'], ['UNI', 'Uniswap'], ['AAVE', 'Aave'], ['NEAR', 'NEAR'], ['XMR', 'Monero'], ['USDC', 'USD Coin'],
  ['DASH', 'Dash (CC0 logo)'], ['MOON', 'Moon Token (no logo)'],
];

function manyCoins(answer) {
  const sample = answer.rows.find((row) => row.symbol === 'ARB') ?? answer.rows[0];
  const fiat = answer.rows.filter((row) => row.account);
  const coins = COINS.map(([symbol, name]) => ({ ...sample, assetId: symbol, symbol, name }));
  return { ...answer, rows: [...coins, ...fiat] };
}

/** Nothing connected yet. */
const empty = {
  '/api/sources': (answer) => ({ ...answer, sources: [] }),
  '/api/overview': (overview) => ({ ...overview, allocationByAsset: [], allocationBySource: [], hidden: [], warnings: [] }),
  '/api/operations': (answer) => ({ ...answer, total: 0, operations: [] }),
  '/api/transfers/review': (answer) => ({ ...answer, candidates: [], links: [], oversold: [] }),
};

/**
 * An exchange booked one payout as two withdrawals, the wallet saw one deposit of their sum. The
 * first review candidate becomes such a group (its withdrawal split in two), the others stay.
 */
function transferGroup() {
  const answer = structuredClone(REVIEW);
  const [first, ...rest] = answer.candidates;
  const deposit = first.options[0];
  const part = (share, suffix) => ({ ...first.out, entryId: `${first.out.entryId}-${suffix}`, amount: (-Number(deposit.amount) * share).toFixed(8), value: first.out.value === null ? null : first.out.value * share });
  const [big, small] = [part(0.9, 'a'), part(0.1, 'b')];
  return { ...answer, candidates: [{ out: big, options: [deposit], group: [big, small] }, ...rest] };
}

/**
 * Very many trades of one coin on its chart, with
 * made-up quantities at the demo's prices.
 */
function denseTrades(answer) {
  const prices = answer.priceChart.series.find((series) => series.key === 'price').values;
  const markers = answer.priceChart.days.flatMap((day, index) => {
    const price = prices[index];
    if (price === null || index % 7 === 3) return [];
    const quantity = (0.0004 + ((index * 37) % 23) / 20000).toFixed(8);
    return [{ time: `${day}T09:00:00.000Z`, side: 'buy', quantity, price }];
  });
  const sells = [Math.floor(prices.length * 0.55), prices.length - 40].map((index) => ({
    time: `${answer.priceChart.days[index]}T15:00:00.000Z`,
    side: 'sell',
    quantity: '0.05',
    price: prices[index],
  }));
  return { ...answer, markers: [...markers, ...sells].sort((a, b) => a.time.localeCompare(b.time)) };
}

/** The newest entry, added by hand. */
function manualEntries(answer) {
  return { ...answer, operations: answer.operations.map((operation, index) => (index === 0 ? { ...operation, rows: operation.rows.map((row) => ({ ...row, origin: 'manual' })) } : operation)) };
}

const STATES = {
  'many-warnings': { '/api/overview': manyWarnings },
  'first-import': { '/api/sources': firstImportSources, '/api/overview': firstImportOverview },
  'awkward-figures': { '/api/overview': awkwardOverview },
  'many-coins': { '/api/investments': manyCoins },
  'transfer-review': { '/api/transfers/review': () => REVIEW },
  'transfer-group': { '/api/transfers/review': transferGroup },
  'dense-trades': { '/api/assets/BTC': denseTrades },
  'manual-entries': { '/api/operations': manualEntries },
  plan: { '/api/plan': () => PLAN },
  empty,
};

/** Rewrites the answers of `page` for the state `name` (no-op without a state). */
export async function applyState(page, name) {
  const rules = name ? STATES[name] : null;
  if (!rules) return;
  // The server does not know what is made up here: nothing is asked for ahead (web/src/api/ahead.ts).
  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }));
  await page.route(
    (url) => Object.hasOwn(rules, url.pathname),
    async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const change = rules[new URL(route.request().url()).pathname];
      await route.fulfill({ response, json: change(await response.json()) });
    },
  );
}

/** Privacy mode on or off before the app starts (the switch is kept in localStorage, see web/src/components/privacy.ts). */
export async function applySwitches(page, { privacy = false, logScale = false }) {
  await page.addInitScript(
    (values) => {
      globalThis.localStorage.setItem('wealthview.hideAmounts', values.privacy);
      globalThis.localStorage.setItem('wealthview.logScale', values.logScale);
    },
    { privacy: privacy ? '1' : '0', logScale: logScale ? '1' : '0' },
  );
}
