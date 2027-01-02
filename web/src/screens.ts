// Every screen of the web app (DESIGN.md 5) as plain data: used by the router, the navigation and
// scripts/screenshots.mjs (which runs in Node, so this file must not import React or CSS).

export type ScreenOwner = 'wp1' | 'wp8' | 'wp9' | 'wp11';

/**
 * The destinations of the navigation (phone tab bar, desktop sidebar). "More", on phones a gear at the top, holds the
 * setup pages, the display currency and log out.
 */
export const NAV_GROUPS = ['Overview', 'Investments', 'Money', 'Plan', 'Transactions', 'More'] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];

export interface Screen {
  id: string;
  /** React Router path. */
  path: string;
  title: string;
  owner: ScreenOwner;
  /** Navigation destination; null = not in the navigation (login). */
  group: NavGroup | null;
  /** Label in the tab row of its destination; null = no tab (single-page destinations, the asset detail). */
  tab: string | null;
  /** Requires a session. */
  auth: boolean;
}

// Order matters: the first screen of a destination is where its navigation link leads, and tabs follow this order.
export const SCREENS: Screen[] = [
  { id: 'login', path: '/login', title: 'Login', owner: 'wp1', group: null, tab: null, auth: false },
  { id: 'setup', path: '/setup', title: 'Set up WealthView', owner: 'wp1', group: null, tab: null, auth: false },
  { id: 'overview', path: '/', title: 'Overview', owner: 'wp8', group: 'Overview', tab: null, auth: true },
  { id: 'investments', path: '/investments', title: 'Investments', owner: 'wp8', group: 'Investments', tab: null, auth: true },
  { id: 'asset-detail', path: '/assets/:assetId', title: 'Asset detail', owner: 'wp8', group: 'Investments', tab: null, auth: true },
  { id: 'account', path: '/accounts/:accountId/:assetId', title: 'Account', owner: 'wp8', group: 'Investments', tab: null, auth: true },
  { id: 'money', path: '/money', title: 'Money', owner: 'wp8', group: 'Money', tab: null, auth: true },
  { id: 'plan', path: '/plan', title: 'Plan', owner: 'wp9', group: 'Plan', tab: null, auth: true },
  { id: 'transactions', path: '/transactions', title: 'Transactions', owner: 'wp9', group: 'Transactions', tab: null, auth: true },
  { id: 'sources', path: '/sources', title: 'Sources', owner: 'wp9', group: 'More', tab: 'Sources', auth: true },
  { id: 'reconciliation', path: '/reconciliation', title: 'Reconciliation', owner: 'wp9', group: 'More', tab: 'Reconciliation', auth: true },
  { id: 'settings', path: '/settings', title: 'Settings', owner: 'wp9', group: 'More', tab: 'Settings', auth: true },
  { id: 'tax', path: '/tax', title: 'Taxes', owner: 'wp9', group: 'More', tab: 'Taxes', auth: true },
];

/**
 * States the screenshot run sets up by rewriting the demo server's answers (scripts/screenshot-states.mjs), so the
 * awkward cases are designed and checked too.
 * - many-warnings: 4 assets without price and 2 internal moves that do not balance.
 * - first-import: Kraken reading its history for the first time (no finished sync yet).
 * - awkward-figures: a gain next to a negative percent of the money put in, and negative net invested.
 * - empty: no source connected yet.
 * - many-coins: holdings of many well-known coins, to check their logos.
 * - transfer-review: a withdrawal that fits two deposits (the running demo has nothing open).
 * - transfer-group: two withdrawals of one account that paid one deposit together, in the transfer review.
 * - dense-trades: very many trades on one chart.
 * - manual-entries: the newest entry added by hand.
 * - plan: a plan with questions, short accounts and everything else in it (web/src/pages/plan/fixture.ts).
 */
type ShotState = 'many-warnings' | 'first-import' | 'awkward-figures' | 'empty' | 'many-coins' | 'transfer-review' | 'transfer-group' | 'dense-trades' | 'manual-entries' | 'plan';

interface Shot {
  /** File name: <id>-<desktop|phone>.png in artifacts/screenshots/<owner>/. */
  id: string;
  url: string;
  owner: ScreenOwner;
  auth: boolean;
  /** Text that must be visible, so the script knows the intended screen rendered. */
  expectText: string;
  /** Rewritten server answers (see ShotState). */
  state?: ShotState;
  /** Clicked (CSS selector) after loading, e.g. to open a sheet; the shot then shows the screen, not the whole page. */
  click?: string;
  /** Only at this size (the phone's More sheet, the filter sheet). */
  only?: keyof typeof VIEWPORTS;
  /** Privacy mode on (amounts hidden). */
  privacy?: boolean;
  /** Log scale on (charts that offer it). */
  logScale?: boolean;
  /** A finger (phone) or the mouse (desktop) held on the first chart, at this share of its width (0 to 1). */
  scrub?: number;
  /**
   * The first chart zoomed in: its Move button on, then a pinch (phone) or the wheel (desktop). With a scrub the chart
   * goes back to its Values mode first, so the finger or the mouse reads the zoomed part.
   */
  zoom?: boolean;
}

/** Visible text of screens whose heading is not their title. */
const SCREEN_TEXT: Record<string, string> = {
  login: 'Password',
  setup: 'Setup code',
  overview: 'Net worth',
  'asset-detail': 'Bitcoin',
  account: 'Kraken CHF',
  investments: 'Paid in',
  money: 'Where it went',
  plan: 'Savings account',
  tax: 'ESTV-Kursliste',
};

/** URL of a screen for screenshots (path parameters filled with demo values; the setup in its demo preview). */
function screenUrl(screen: Screen): string {
  if (screen.id === 'setup') return '/setup?preview=form';
  return screen.path.replace(':accountId/:assetId', '01HFRE9B005KBQSKTHEC4GV3MR/CHF').replace(':assetId', 'BTC');
}

/**
 * Everything `npm run screenshots` captures: each screen, pages in USD and with another range or asset, every sheet
 * and dialog, privacy mode, the awkward states, the update screens, the two-factor steps and the system screens.
 */
export const SHOTS: Shot[] = [
  ...SCREENS.map((screen) => ({
    id: screen.id,
    url: screenUrl(screen),
    owner: screen.owner,
    auth: screen.auth,
    expectText: SCREEN_TEXT[screen.id] ?? screen.title,
  })),
  // The USD numbers themselves are checked by web/src/app.test.tsx.
  { id: 'overview-usd', url: '/?currency=USD', owner: 'wp8', auth: true, expectText: 'Net worth' },
  { id: 'investments-usd', url: '/investments?currency=USD', owner: 'wp8', auth: true, expectText: 'Paid in' },
  { id: 'privacy-investments', url: '/investments', owner: 'wp8', auth: true, expectText: 'Paid in', privacy: true },
  { id: 'asset-detail-eth-usd', url: '/assets/ETH?currency=USD&range=1Y', owner: 'wp8', auth: true, expectText: 'Ethereum' },
  { id: 'transactions-usd', url: '/transactions?currency=USD', owner: 'wp9', auth: true, expectText: 'Transactions' },
  // Mixed mode: market prices in USD, the user's money in CHF, each with its code.
  { id: 'overview-mixed', url: '/?currency=MIXED', owner: 'wp8', auth: true, expectText: 'Net worth' },
  { id: 'overview-mixed-scrub', url: '/?currency=MIXED&range=3M', owner: 'wp8', auth: true, expectText: 'Net worth', scrub: 0.6 },
  { id: 'asset-detail-mixed', url: '/assets/BTC?currency=MIXED', owner: 'wp8', auth: true, expectText: 'Average buy price' },
  { id: 'asset-detail-mixed-scrub', url: '/assets/BTC?currency=MIXED', owner: 'wp8', auth: true, expectText: 'Bitcoin', scrub: 0.45 },
  { id: 'privacy-asset-detail-mixed-scrub', url: '/assets/BTC?currency=MIXED', owner: 'wp8', auth: true, expectText: 'Bitcoin', privacy: true, scrub: 0.45 },
  { id: 'transactions-mixed', url: '/transactions?currency=MIXED', owner: 'wp9', auth: true, expectText: 'Transactions', only: 'phone' },
  { id: 'more-sheet-mixed', url: '/?currency=MIXED', owner: 'wp8', auth: true, expectText: 'Currency', click: '.app-top [aria-controls="app-more"]', only: 'phone' },
  // Demo mode fakes the shell version with ?shell=available|required (see update/UpdateGate.tsx).
  { id: 'update-banner', url: '/?shell=available', owner: 'wp11', auth: true, expectText: 'update is available' },
  { id: 'update-required', url: '/?shell=required', owner: 'wp11', auth: true, expectText: 'Update required' },
  // Sheets and dialogs, opened by URL or by a click. The ids are fixed in the demo data (server/src/demo/story.ts).
  { id: 'sources-edit', url: '/sources?edit=01HFRE9B00TR6SE2241WQWH1R6', owner: 'wp9', auth: true, expectText: 'Edit OneKey' },
  ...(['kraken', 'revolutx', 'onekey', 'revolut', 'raiffeisen', 'finanzeninvest', 'manual'] as const).map((kind): Shot => ({ id: `sources-add-${kind}`, url: `/sources?add=${kind}`, owner: 'wp9', auth: true, expectText: 'manual' })),
  { id: 'sources-delete', url: '/sources?edit=01HFRE9B00TR6SE2241WQWH1R6', owner: 'wp9', auth: true, expectText: 'Delete permanently', click: '.sheet button.danger' },
  { id: 'transactions-entry', url: '/transactions?entry=01M72Q8Q90MWBKTRXG8ZK9P0T1', owner: 'wp9', auth: true, expectText: 'Parts' },
  { id: 'transactions-filters', url: '/transactions', owner: 'wp9', auth: true, expectText: 'Account', click: 'button[aria-haspopup="dialog"]', only: 'phone' },
  { id: 'transactions-add', url: '/transactions?add=entry', owner: 'wp9', auth: true, expectText: 'Date and time (Swiss time)' },
  { id: 'transactions-manual', url: '/transactions', owner: 'wp9', auth: true, expectText: 'Manual', state: 'manual-entries' },
  { id: 'transactions-review', url: '/transactions', owner: 'wp9', auth: true, expectText: 'Confirm the one it went to', click: '.review-card summary', state: 'transfer-review' },
  { id: 'range-custom', url: '/investments', owner: 'wp8', auth: true, expectText: 'Custom range', click: '.hero .range-pills button:last-child' },
  { id: 'more-sheet', url: '/', owner: 'wp8', auth: true, expectText: 'Reconciliation', click: '.app-top [aria-controls="app-more"]', only: 'phone' },
  { id: 'overview-filter', url: '/', owner: 'wp8', auth: true, expectText: 'Done', click: '.holdings-head > .quiet' },
  // Privacy mode: every amount is dots, percentages stay.
  { id: 'privacy-overview', url: '/', owner: 'wp8', auth: true, expectText: 'Net worth', privacy: true },
  { id: 'privacy-transactions', url: '/transactions', owner: 'wp9', auth: true, expectText: 'Transactions', privacy: true },
  { id: 'privacy-tax', url: '/tax?year=2025', owner: 'wp9', auth: true, expectText: 'Steuerpflichtige Person', privacy: true },
  // The tax year of the demo clock is not over: no document yet.
  { id: 'tax-open-year', url: '/tax?year=2026', owner: 'wp9', auth: true, expectText: 'noch nicht abgeschlossen' },
  { id: 'privacy-asset-detail', url: '/assets/BTC', owner: 'wp8', auth: true, expectText: 'Bitcoin', privacy: true },
  { id: 'plan-full', url: '/plan', owner: 'wp9', auth: true, expectText: 'Savings account', state: 'plan' },
  { id: 'privacy-plan', url: '/plan', owner: 'wp9', auth: true, expectText: 'Savings account', state: 'plan', privacy: true },
  // Log scale; the asset chart (All) shows the market history before the first entry.
  { id: 'overview-log', url: '/', owner: 'wp8', auth: true, expectText: 'Net worth', logScale: true },
  { id: 'asset-detail-log', url: '/assets/BTC', owner: 'wp8', auth: true, expectText: 'Bitcoin', logScale: true },
  // Scrubbing the chart: the readout above the plot shows the day and each line's value (and the trades there).
  { id: 'overview-scrub', url: '/?range=3M', owner: 'wp8', auth: true, expectText: 'Net worth', logScale: true, scrub: 0.6 },
  { id: 'privacy-overview-scrub', url: '/', owner: 'wp8', auth: true, expectText: 'Net worth', privacy: true, scrub: 0.6 },
  { id: 'asset-detail-scrub', url: '/assets/BTC', owner: 'wp8', auth: true, expectText: 'Bitcoin', scrub: 0.45 },
  { id: 'privacy-asset-detail-scrub', url: '/assets/BTC', owner: 'wp8', auth: true, expectText: 'Bitcoin', privacy: true, scrub: 0.45 },
  // Zoomed in: the Move mode names the days in view; back in the Values mode a finger reads the zoomed part, the
  // trade marks grouped anew for it.
  { id: 'overview-zoom', url: '/', owner: 'wp8', auth: true, expectText: 'Net worth', zoom: true },
  { id: 'asset-detail-zoom-scrub', url: '/assets/BTC', owner: 'wp8', auth: true, expectText: 'Bitcoin', state: 'dense-trades', zoom: true, scrub: 0.5 },
  // Awkward states.
  { id: 'state-many-warnings', url: '/', owner: 'wp8', auth: true, expectText: '4 assets have no price', state: 'many-warnings', click: '.alert-main' },
  { id: 'state-first-import-sources', url: '/sources', owner: 'wp9', auth: true, expectText: 'First import running', state: 'first-import' },
  { id: 'state-first-import-overview', url: '/', owner: 'wp8', auth: true, expectText: 'First import of Kraken running', state: 'first-import' },
  { id: 'state-awkward-figures', url: '/', owner: 'wp8', auth: true, expectText: 'Net invested is below zero', state: 'awkward-figures', click: '.totals .info', only: 'desktop' },
  { id: 'state-empty-overview', url: '/', owner: 'wp8', auth: true, expectText: 'Welcome to WealthView', state: 'empty' },
  { id: 'state-empty-sources', url: '/sources', owner: 'wp9', auth: true, expectText: 'What do you have?', state: 'empty' },
  { id: 'state-empty-transactions', url: '/transactions', owner: 'wp9', auth: true, expectText: 'No transactions yet', state: 'empty' },
  { id: 'state-transfer-group', url: '/transactions', owner: 'wp9', auth: true, expectText: 'add up to this deposit', click: '.review-card summary', state: 'transfer-group' },
  { id: 'state-dense-trades', url: '/assets/BTC?range=1Y', owner: 'wp8', auth: true, expectText: 'Bitcoin', state: 'dense-trades' },
  { id: 'state-dense-trades-scrub', url: '/assets/BTC?range=1Y', owner: 'wp8', auth: true, expectText: 'Bitcoin', state: 'dense-trades', scrub: 0.55 },
  // Logos: coins (official logos, one CC0 logo, one letter circle) and the allocation by source.
  { id: 'logos-many-coins', url: '/investments', owner: 'wp8', auth: true, expectText: 'HBAR', state: 'many-coins' },
  { id: 'overview-allocation-sources', url: '/', owner: 'wp8', auth: true, expectText: 'Revolut X', click: '.holdings .seg button:last-child' },
  // System screens.
  { id: 'not-found', url: '/no-such-page', owner: 'wp8', auth: true, expectText: 'Page not found' },
  // Two-factor login steps. Demo mode opens them by URL (see pages/settings/TwoFactor.tsx and pages/login/CodeStep.tsx).
  { id: 'login-code', url: '/login?twofactor=code', owner: 'wp1', auth: false, expectText: 'Code from the authenticator app' },
  { id: 'settings-passkey', url: '/settings?passkey=add', owner: 'wp1', auth: true, expectText: 'Enter your password once' },
  { id: 'settings-2fa-setup', url: '/settings?twofactor=setup', owner: 'wp1', auth: true, expectText: 'Add WealthView to the authenticator app' },
  { id: 'settings-2fa-codes', url: '/settings?twofactor=codes', owner: 'wp1', auth: true, expectText: 'Save these recovery codes now' },
  { id: 'settings-2fa-disable', url: '/settings?twofactor=disable', owner: 'wp1', auth: true, expectText: 'Turning it off requires your password' },
];

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;
