# How WealthView is built

A net worth tracker for one person, on their own server. Values in CHF or USD. Every source is one connector; nothing outside
`server/src/connectors/<name>/` knows the details of a source. Items marked **VERIFY** have not been confirmed with a real
account.

Comments in the code refer to the section numbers in this document.

---

## 1. Tech stack

| Part | Choice | Why |
| --- | --- | --- |
| Language | TypeScript everywhere | One language for server, web and shared types. |
| Runtime | Node.js 24 LTS | Built-in `fetch`, `crypto` (HMAC, Ed25519, AES-GCM, scrypt), test-friendly. |
| Repo | npm workspaces: `shared`, `server`, `web` | No extra monorepo tool. |
| Backend | Fastify | Small, fast, typed routes, built-in schema validation. |
| Database | SQLite via `better-sqlite3` | One file on the volume, trivial backup, data is small (thousands of rows). |
| SQL | Plain SQL + numbered migration files | No ORM to learn or fight. |
| Decimal math | `big.js` | Exact quantities (up to 18 decimals); CHF values may be `number`. |
| Jobs | In-process scheduler (`setInterval` + one lock per source) | No queue, no cron service. |
| Frontend | React + Vite | Well known, fast build, static output served by the server. |
| Charts | uPlot for time series; CSS for bar rows | uPlot is ~50 KB, flat lines, no shadows, easy dark theme. Allocation and comparisons are HTML bar rows, matching the design. |
| Routing | `react-router` | Standard. |
| BTC derivation | `@scure/bip32`, `@scure/btc-signer` | Audited, small, no native code. |
| Tests | Vitest (server, shared, web) | One runner, fast, TS native. |
| Android | Capacitor (Android only) + one small local Kotlin plugin for updates | Same web app; APK loads the hosted URL, so UI changes are live without an APK update (see 2.8, 2.9). |
| Screenshots | Playwright (dev dependency only) | Desktop and phone screenshots of every screen from demo data. |
| Docker | One image, one container, one volume `/data` | Server serves API + static web build. |

No Redis, no Postgres, no message queue, no separate worker container.

---

## 2. Architecture

### 2.1 Components and data flow

```
             internet
                │  HTTPS
     reverse proxy (TLS), optional
                │
   container "wealthview" :8080 ─────────────────────────────┐
   │  Fastify                                                       │
   │   ├─ /api/*  (session required, except health, login, setup)    │
   │   └─ /*      static web build                                  │
   │  Scheduler ─► Sync runner ─► Connector ─► external API         │
   │                    │                                           │
   │                    ▼                                           │
   │               SQLite /data/wealthview.db                       │
   │                    ▲                                           │
   │  Price service ────┘  (CoinGecko, Binance, Frankfurter)        │
   │  Engine: replay entries + prices ─► cached daily tables        │
   └────────────────────────────────────────────────────────────────┘
```

1. The scheduler triggers a sync per source (exchanges every 60 min, chains every 6 h, manual button anytime).
2. The connector fetches balances and new ledger entries and returns normalized data. The sync runner upserts them (idempotent on `(account_id, external_id)`), saves the cursor and a balance snapshot.
3. The price service fills in missing daily CHF prices for every asset seen, and refreshes latest prices every 15 min.
4. The engine recomputes everything from scratch (replay all entries in time order), once per display currency (CHF and USD), and writes the cached tables `daily_position`, `realized_event`, `daily_flow` and `engine_meta`. A full recompute is simple and fast enough for one user (target < 2 s for 20k entries).
   - **What a run does not repeat.** A run goes on from the one before at the first day that changed, and so does the run of each view (`viewResults`). A run that found nothing new leaves the views as they are. What is read from whole tables (entries, prices, operations, the facts of the plan) stays in memory until one of its tables changes (`keepUntilChanged` in `server/src/db/kept.ts`, which lists the tables of each).
5. The API reads the cached tables and computes range-dependent stats on request. Today's value = today's quantities × `price_latest`, computed by the API at request time, so the 15-minute price refresh shows up without a sync.

### 2.2 Normalized data model (SQLite)

Conventions: ids are text (ULID). Times are UTC ISO strings. Quantities are decimal strings. Money values are `REAL`; prices are stored in CHF, engine output in each display currency (`currency` column, `CHF` or `USD`). Days are UTC days (`YYYY-MM-DD`). `price_daily(D)` is the price at the **end** of UTC day D (= 00:00 UTC of D+1); every provider is mapped to this definition.

| Table | Columns (main) | Notes |
| --- | --- | --- |
| `source` | id, kind (`kraken`, `revolutx`, `onekey`, `revolut`, `raiffeisen`, `finanzeninvest`), name, config_json, secret_enc (blob, nullable), enabled, sync_interval_min, created_at | config_json holds non-secret settings (addresses, xpubs). API base URLs are not user-editable (see 4). |
| `sync_state` | source_id, checkpoint_json, window_json, cursor_json, last_run_at, last_ok_at, last_error | See 2.6. Any change to the source's `config_json` (e.g. a new xpub) resets checkpoint, window and cursor, so the next sync is a full backfill (safe, upserts are idempotent), and deletes accounts that `listAccounts` no longer returns (the cascade removes their entries). Config changes and syncs of one source share the same per-source lock, and the reset plus pruning run in one transaction. |
| `account` | id, source_id, external_id, name, type (`exchange`, `wallet`, `bank`, `depot`, `transit`), chain (nullable), backfill_complete | OneKey: one account per xpub or address per chain. `backfill_complete` is written only by sync (0 until the first backfill finishes, or when the key restricts history, e.g. Kraken `query_from`). The engine reports oversold accounts separately; the UI marks an account's P/L incomplete if either applies. Migration 0001 creates a virtual source and account `transit` (source `enabled = 0`, not a `SourceKind`, not in the registry, scheduler or Sources screen) that holds transfers in flight; it counts toward net worth and is excluded from reconciliation. All foreign keys use `ON DELETE CASCADE`. |
| `asset` | id, symbol, name, kind (`crypto`, `fiat`, `stock`, `fund`), decimals, price_ref_json, hidden | `id` is the identity, `symbol` only for display. Known coins: `BTC`, `ETH`, `CHF`. Tokens: `EVM:<chainId>:<contract>`; the registry maps known contracts (e.g. USDC on Ethereum and Arbitrum) explicitly to one shared id `USDC`. Later `ISIN:<isin>`. |
| `entry` | id, account_id, external_id, time, group_id, kind, asset_id, amount, tx_hash, quote_chf, note, raw_json | One row per asset movement, signed amount. A trade is 2 or more rows with the same `group_id`. A fee leg is a `fee` row in a group. Extra legs that a connector derives from one record get `<parent externalId>:fee` or `:funding`, so they never overwrite the parent. `tx_hash` is chain-qualified (`btc:<hash>`, `evm:1:<hash>`). **Manual entries** (1.0.19, `server/src/manual/`): the user adds them on the Transactions page (Swiss time; income, buy, sell, deposit, withdrawal, fee, transfer between own accounts); one manual entry is the group `manual:<id>` with legs `manual:<id>:<leg>` and its request in `raw_json`, on an existing account or a manual account of the built-in source `manual` (migration 0106; like `transit`, it is not a `SourceKind`, not on the Sources screen, and has no reconciliation). A buy is a CHF deposit plus a CHF trade, a sell is a trade plus a CHF withdrawal, and a transfer is a withdrawal and a deposit with a confirmed `transfer_link`. Editing replaces the legs. On an account whose entries are derived from the balance, every derived entry is what remains after the user entries it covers (`manual/derived.ts`), so the balance still reconciles and nothing counts twice. |
| `entry_override` | entry_id, kind_override, chf_value_override, ignored | Manual fixes from the UI; never touched by sync. Applied by the sync/API layer before calling the engine. |
| `transfer_link` | out_entry_id, in_entry_id, state (`confirmed`, `rejected`) | User decisions only. Auto matches are recomputed on every engine run and never stored, so they cannot go stale. A rejected pair is never auto-matched again. |
| `balance_snapshot` | account_id, asset_id, time, amount, aligned | Balance reported by the source at sync time; used for reconciliation (`aligned = 0`: "not available"). For a balance that stays the same, only the first and last sighting are kept, so this is not a full log. |
| `price_daily` | asset_id, day, chf, provider | Primary key (asset_id, day). Only real observations; gaps are filled at read time (see 2.4). Fiat assets included (USD, EUR in CHF). USD prices are derived from the USD row of the same day (see 2.4). |
| `price_latest` | asset_id, chf, time, provider | |
| `daily_position` | currency, day, account_id, asset_id, quantity, value, cost | Engine output, one set per display currency. |
| `realized_event` | currency, entry_group, time, account_id, asset_id, quantity, proceeds, cost, pnl | Engine output, one row per disposal and currency. |
| `daily_flow` | currency, day, account_id, asset_id, entry_id, kind, quantity, value | Engine output: one row per entry and flow kind (external flows, fees, income) and currency; daily totals are sums. |
| `engine_meta` | currency, key, json | Engine output: auto transfer links, ambiguous candidates (review list), oversold accounts, incomplete assets, invalid return days, unbalanced `internal` groups. |
| `session` | id_hash, created_at, expires_at, user_agent | |
| `setting` | key, value | password hash, app settings (`display_currency`). |

`entry.kind` values:

| kind | Meaning | Counts as |
| --- | --- | --- |
| `trade` | One leg of a buy, sell or swap | Internal (changes form, not wealth) |
| `fee` | Fee leg (in a trade group, or network/withdrawal fee) | Cost, shown in fees |
| `deposit` / `withdrawal` | Asset enters / leaves from outside the tracked world | External flow (invested capital) |
| `transfer_in` / `transfer_out` | Move between two tracked accounts (set by the matcher, never by connectors) | Internal, no flow, no P/L |
| `income` | Staking, rewards, interest, airdrops | Income (gain, not invested capital) |
| `internal` | Same-account moves with both legs (e.g. Kraken spot to Earn) | Quantity applied, no cost change, no flow. The legs of a group must sum to zero per asset; a residual is booked like an `adjustment` and the group is flagged. |
| `adjustment` | Anything unknown | Treated like deposit/withdrawal at market value until reclassified; flagged in the UI |

**Transfer matcher** (engine): pairs a `withdrawal` with one or more `deposit`s of the same asset in other tracked accounts, or several withdrawals from one account with the one deposit they paid for together (an exchange that books one payout as two withdrawals). Order of steps:
1. Confirmed `transfer_link` rows are applied first; rejected pairs are excluded from everything below. A deposit confirmed with several withdrawals is such a group if they come from one account and none of them is confirmed with another deposit.
   Right after the confirmed links comes what a **bank says** (`Entry.pair`, `pairHint` in `shared/src/model.ts`): the kind of the other source, the card, the account. If both sides are banks, both have to say it. The asset must be the same, within 48 h either way for a card and five days for a transfer; equal amounts come first, then a card payment that lost at most 8 % (booked as a fee). A bank entry is never matched in any other way, because its amounts are everyday ones. A bank account may go below zero in the ledger, since the order of a day's bookings is not known.
2. **Hash match** (both sides have a `tx_hash`, equal per asset): withdrawals from one account with the same hash are linked to one deposit if their sum covers it within the leftover rule, each of them is needed (without the smallest, the others do not cover the deposit) and none could have paid another deposit of that transaction; groups are first searched for among the pairs the user did not reject; if only a group with a rejected pair fits, if several groups fit, or if another withdrawal could have paid the deposit alone, the user decides in the review list (rejecting every pair keeps them apart). A group is linked only if it is the only set among all free withdrawals of the hash. Otherwise all deposits with that hash are linked to the withdrawal if their sum ≤ out (a batched tx can pay several deposits), unless a group of free withdrawals could have paid one of them as well (then the user decides). `in` may be up to 1 h before `out` (clock skew between sources).
3. **Amount match** (at least one side has no hash; two different known hashes never match): `in ≤ out`, `in` within 48 h after `out`, `out − in ≤ max(reported fee, 0.5% of out)`, the closest time wins, and each entry is used once. Ties go to the review list. If a remaining deposit is covered (by the leftover rule) by exactly one set of two or more withdrawals from one account within the 48 h before it, it goes to the review list as a group and is never linked automatically.
4. Leftover `out − Σin`, for both paths: up to max(reported fee, 0.5% of out) it is booked as a network fee; anything above that stays a `withdrawal` (it went to someone else). For a group, out is the sum of its withdrawals, and the reported fees are added up; each withdrawal moves its share of the deposit (the earlier ones in full, the last one the rest), so the leftover is booked once, on the last one.
- Only unambiguous candidates are auto-matched (stored in `engine_meta`); ambiguous ones go to a review list in the UI, and user decisions are stored in `transfer_link` (one row per pair; a group is confirmed or rejected in one step, `PUT /api/transfers/groups`, and unlinking one of its withdrawals unlinks the whole group). A review card whose withdrawal is smaller than the deposit cannot confirm it alone; it opens the deposit, where the user picks every withdrawal that paid for it.
- Between `out` and `in`, the quantity sits in the `transit` account, so a transfer across midnight shows no false drop. A matched pair is replayed with the `out` leg first, even if the `in` timestamp is earlier or equal (clock skew).

### 2.3 Connector interface (`shared/src/connector.ts`)

```ts
export interface Connector {
  kind: SourceKind;
  displayName: string;
  configFields: ConfigField[];          // drives the "add source" form; secret fields marked secret: true
  test(ctx: SyncContext): Promise<TestResult>;          // checks credentials with a harmless read call
  listAccounts(ctx: SyncContext): Promise<RawAccount[]>;
  // Capabilities: a connector implements only what its source offers.
  fetchBalances?(ctx: SyncContext): Promise<RawBalance[]>;                                // sources that report balances
  fetchEntries?(ctx: SyncContext, start: FetchStart): AsyncIterable<EntryPage>;          // API sources
  importFile?(ctx: SyncContext, file: ImportFile): Promise<EntryPage>;                   // CSV/PDF sources (later)
}

export interface FetchStart {
  checkpoint: unknown | null;           // opaque connector state from the last finished window; null = full backfill
  window: { from: string; to: string } | null;  // window to resume, if a crash interrupted one
  cursor: unknown | null;               // position inside that window
}

export interface SyncContext {
  config: Record<string, unknown>;      // non-secret config
  secrets: Record<string, string>;      // decrypted in memory only, never logged
  http: RateLimitedHttp;                // fetch wrapper: per-host limiter, retry with backoff on 429/5xx
  now(): Date;
  log: Logger;                          // redacts secrets
  signal: AbortSignal;
  isKnown(accountExternalId: string, externalId: string): boolean;  // read-only lookup in `entry`, e.g. to skip detail calls
}

// RawAccount carries historyComplete: boolean (false e.g. for a Kraken key with query_from).
// RawBalance carries aligned: boolean (false e.g. for an EVM account with txs newer than the final block);
// the BTC connector reports its balance already reduced by the net of non-final txs.

export interface EntryPage {
  window: { from: string; to: string }; // bounds of the window this page belongs to; windows go oldest first
  entries: RawEntry[];                  // final entries only, complete groups only (a group cut at the page end is held back for the next page)
  cursor: unknown;                      // saved with the page, so a crash resumes here
  windowDone: boolean;                  // last page of the window (also sent for an empty window)
  checkpoint?: unknown;                 // required when windowDone: new connector state, stored by the runner
  progress?: { done: number; total?: number; label: string };
}

export interface RawEntry {
  accountExternalId: string;
  externalId: string;                   // unique and stable within the account
  time: string;                         // ISO UTC
  groupId: string;                      // legs of one trade share it
  kind: EntryKind;                      // never transfer_in/out; the engine decides that
  asset: string;                        // asset id (see 2.2)
  amount: string;                       // signed decimal; principal legs are gross, fees are separate `fee` legs
  txHash?: string;                      // chain-qualified
  quoteChf?: number;                    // optional exact CHF value of the trade if the source knows it
  raw: unknown;                         // original record for debugging
}
```

Registry: `server/src/connectors/index.ts` exports `connectors: Record<SourceKind, Connector>`. A new source = a new folder + one line in that file. Connectors are pure functions of `SyncContext`; they never touch the database.

Future sources fit without changes: Baader/Finanzen invest uses `importFile` (CSV/PDF export) or an API if one exists; Raiffeisen uses `importFile` with CSV; stocks get `asset.kind = stock` and a `PriceProvider` for ISINs.

### 2.4 Prices (`server/src/prices/`)

```ts
export interface PriceProvider {
  name: string;
  supports(asset: Asset): boolean;
  daily(asset: Asset, from: string, to: string): Promise<{ day: string; chf: number }[]>;
  latest?(assets: Asset[]): Promise<Map<string, number>>;
}
```

Provider chain per asset and day, in this order; each provider is asked only for the days the earlier ones did not have:

1. **Fiat** (USD, EUR, ...): Frankfurter `GET https://api.frankfurter.dev/v2/rates?from=...&base=usd&quotes=chf&providers=ecb` (ECB reference rates; without `providers=ecb` v2 blends several central banks), no key, no quota. CHF = 1. The ECB has no rates on weekends, so the last one is carried forward.
2. **CoinGecko Demo** (free key, header `x-cg-demo-api-key`): `GET /api/v3/coins/{id}/market_chart/range?vs_currency=chf&from=&to=` (no `interval` parameter; granularity is automatic: daily points at 00:00 UTC for ranges > 90 days, hourly below). The point at 00:00 UTC of D+1 becomes `price_daily(D)`; for short top-up ranges the point closest to 00:00 UTC is used. `/simple/price?vs_currencies=chf` for latest. Demo history is limited to the **last 365 days**; 10k credits/month; attribution is required (footer: the names of the sources the view's prices come from).
3. **Exchange market data** (no key), using the pair the asset has on each exchange (found automatically, see below). The price is the close of day D in the quote asset × USD→CHF of day D (Frankfurter); the quotes USD, USDT, USDC and FDUSD count as 1 USD (an approximation), and a BTC quote (Binance only) is converted through BTCUSDT of the same day. Only completed candles are used. Providers "binance-usd", "kraken-usd", "revolutx-usd":
   - **Binance** `GET /api/v3/klines?symbol=&interval=1d&startTime=&endTime=&limit=1000`, paged by 1000 days, full history since listing (delisted pairs keep theirs); latest from `/api/v3/ticker/price` (all pairs, one call).
   - **Kraken** `GET /0/public/OHLC?pair=&interval=1440` (only the 720 newest days, whatever `since` says); latest from `/0/public/Ticker` (`c` = last trade).
   - **Revolut X** `GET /api/1.0/public/candles/{BASE-QUOTE}?interval=1440&since=&until=` (at most 1000 candles per call, mid price on days without trades); latest from `/api/1.0/public/tickers` (one row per pair and region, the first is taken).
4. **USD stablecoins** (USDT, USDC, DAI, FDUSD, PYUSD, ... in the registry): 1 USD, i.e. the USD rate of the day, for every day CoinGecko does not have (provider "usd-peg"). Never priced from an exchange pair.
If no provider has the asset, it is "unpriced": the UI shows it with a warning that says why, its value is excluded, and Settings offers a manual mapping to a CoinGecko id. `price_daily` covers completed days only. `price_latest` (every 15 min) comes from the same chain (CoinGecko `/simple/price`, then the exchange tickers, then the peg) for crypto and from Frankfurter's latest ECB rate for fiat; the engine values entries of the current day with it, and they are revalued with `price_daily` after the UTC day closes.

The key is optional: it is entered in Settings (stored sealed, `prices/key.ts`) or provided by the operator as a file (`WV_COINGECKO_KEY_FILE`), which takes precedence.

**Implausible prices**: a day whose price jumps by a factor of more than 20 and comes back the next day is left out; if the last day jumps, it waits for the next day, and a current quote that jumps waits for the next quote (`spikeDays`, `isBelievable`). **Splits**: Yahoo reports old closes in today's shares; they are stored in the shares of their day (`sharesSince`), and a depot gets one entry per split.

**Without a CoinGecko key**, CoinGecko is not part of the chain at all: the exchanges and the peg deliver everything, the days are stored as covered (so the whole history is not downloaded every day), and no warning is logged. A key added later is used for new days and the latest prices; days already settled keep their exchange prices. The key file is read once per refresh; if it is temporarily unreadable, the last key is kept.

**Automatic price source** (`resolve.ts`, `listings.ts`): a crypto asset without a user mapping whose id is a ticker (not a contract token like `EVM:...`, and not a stablecoin) gets its source from the server, which finds it and stores it in `asset.auto_price_json` with a note, so it stays stable. The listings are Binance `GET /api/v3/exchangeInfo?showPermissionSets=false` (about 7 MB), Kraken `GET /0/public/AssetPairs` (codes mapped like the connector maps them, XXBT → BTC), Revolut X `GET /api/1.0/public/configuration/pairs` and, with a key, CoinGecko `GET /api/v3/coins/list`; each is cached in `setting` (`price_listing:<name>`) and read again if it is older than a day when an asset needs a source. A wrong match would silently corrupt the net worth, so the rules are strict:
1. Per exchange, the best pair is picked: trading pairs first, then by quote (Binance USDT, USDC, FDUSD, BTC; Kraken and Revolut X USD, USDC, USDT).
2. Held on Kraken or Revolut X (by its entries and reported balances): each of them must list it, and the first one's pair with a current price is the anchor that decides what the ticker means. If it is not listed there, it is unpriced with a note, even if another exchange lists the ticker, except a registry coin, which keeps its fixed CoinGecko id (e.g. MATIC after Kraken moved it to POL). If an exchange the asset is held on has no current price, the result stays unsettled. Held on both with prices more than 10 % apart: these are two coins under one ticker, so it is unpriced. Held only elsewhere (a wallet): the first exchange in the order Binance, Kraken, Revolut X with a current price is the anchor.
3. Every other pair is used only if it trades and its current price is within 10 % of the anchor's (a thin pair can be 7 % off; a different coin under the same ticker practically never lands this close). A delisted pair is used only when there is no anchor and it is the only candidate.
4. CoinGecko (with a key): the coins with the asset's symbol, `GET /api/v3/coins/markets?vs_currency=usd&ids=` for rank and price. Exactly one ranked coin whose price agrees with the anchor (without an anchor: exactly one ranked coin) is used; several are ambiguous and none is used (two projects can share a ticker). Registry coins get their fixed CoinGecko id from the search instead (but not if the search found two coins under the ticker: the registry cannot override that); before their first search, and for stablecoins, the registry alone is the source.
5. If nothing is found, that is stored with a note and the search is repeated after a day (a new listing may appear); the same goes for a result with something missing (`settled: false`: a listing or CoinGecko could not be read, or the exchange holding the asset had no current price). An asset held on an exchange whose listing cannot be read waits, and a ticker that cannot be read stops the search for the run, so a network problem never marks an asset as "not found". An asset whose source has not been found yet keeps its stored prices untouched, and so does one whose new source is not settled. A new source fetches every day again, and only a complete fetch that delivered days replaces the old prices, in one transaction. A registry coin's source is its fixed CoinGecko id, so new or lost pairs do not count as a new source. Only a trading pair can be the anchor; a delisted pair kept as the only source provides history, never a current price. A cached listing older than a day (because re-reading it failed) also counts as missing data. The search runs again when the asset turns up on another exchange with listings (`heldOn`, from entries and reported balances) and, for coins outside the registry, when a key is added or removed. A user mapping always wins, and no search is done for it; a CoinGecko mapping without a key prices nothing, and Settings and the warning say so.
For each asset, Settings shows where its price comes from (`priceOrigin` manual / auto / none, `priceSources` in the order they are asked, `priceNote`).

**Market history**: after the daily fill (when the numbers are published, see 2.6), crypto prices and the USD rate are also fetched back to `PRICE_HISTORY_FROM` (2017-07-01, `server/src/config.ts`; no source has older data: Binance opened in July 2017), so the asset price chart shows the market before the first purchase. Only the exchanges and the ECB are used for it (no CoinGecko credits, no USD peg), it only adds days that have no price, and it never changes the price coverage: an older entry that arrives later still gets its days from the whole chain. Its rows carry the provider suffix `:history`; it is fetched once per set of providers that can price the asset (setting `price_history:<asset>`; a pair found later fetches the days still missing, and a better provider replaces a history day) and a failed fetch keeps what arrived and is retried on the next run. Neither the engine nor the analytics ever value holdings and flows with `:history` rows, so the history never changes a figure. Public price changes (24h ... 1Y, performers) read the prices starting a week before the first entry, as before (`marketPrice`); the asset detail reads its one asset's full history, and its range reaches back to that asset's oldest price (All: every stored price).

**Display currency USD**: prices stay stored in CHF. The USD price of an asset on day D = its CHF price / USD-in-CHF of D (ECB rate, weekends carried forward); CHF itself costs 1 / USD-in-CHF. This is exact by construction, needs no second provider call, and is done by `pricesInCurrency()` in `prices/index.ts`. WP5 therefore always fetches the USD rate, even when no USD is held.

The fallback applies **per asset and day** (e.g. CoinGecko for the last 365 days, Binance before that, Kraken or Revolut X for what Binance lacks). Gaps are filled at read time with the last known price, keeping its original day, so the UI can mark prices older than 3 days as stale.

Budget: a latest refresh every 15 min = ~2,900 credits/month; daily top-up 1 call per asset per day; one-time backfill 1 call per asset. This fits the Demo plan for up to ~100 assets.

Asset registry (`server/src/prices/assets.ts`), special cases only: canonical code → `{ name, decimals, coingeckoId, usdPeg }` for the biggest coins (a fixed CoinGecko id, since CoinGecko lists many tokens named "BTC"), renamed tickers (MATIC and POL stay separate assets) and the USD stablecoins. Exchange pairs are found automatically for every coin. A user mapping is stored in `asset.price_ref_json` and replaces everything else for that asset.

### 2.5 Engine: history and cost basis (`server/src/engine/`)

**Two display currencies**: `recompute()` is a pure function of one currency; the sync layer runs it twice (CHF, USD) with the prices of that currency and stores both results. So cost basis, invested amount and P/L are true historical figures in each currency, not CHF results converted at today's rate. Fiat legs (CHF, EUR, USD) and `quoteChf` / `chf_value_override` are valued at the rate of their own day. In the formulas below, "CHF" means the display currency of the run.

**Display mode Mixed** (1.0.7): market prices per unit in USD, the user's own money in CHF. The analytics routes take `priceCurrency` next to `currency` (default: `currency` when given, else the saved mode in setting `display_currency`: `CHF`, `USD` or `MIXED`). The overview, assets and asset routes then read the price fields (price, average buy price, price changes, price chart, trade marks, performers' price change) from the USD run and everything else from the CHF run; `AssetRow.priceCurrency` names the currency of the price fields. Fiat money keeps the amounts' currency (its price is an exchange rate, not a market price). In the web app, every money value and price then shows its currency code (`format.ts` `setCurrencyCodes`); the single-currency modes look the same as before. The CSV export stays in one currency (`currency`).

**Cost basis method: moving average cost per asset, pooled across all accounts.**
Why: it needs no lots, is stable when coins move between own wallets, and FIFO/LIFO only matter for tax, which does not apply (Swiss private wealth, no capital gains tax). The engine keeps the method behind one function so FIFO can be added later.

Every asset, including fiat (EUR, USD, CHF), has one pool `{qty, cost}`. The whole engine uses only two operations:

- `acquire(asset, qty, costChf)`: qty += qty, cost += costChf.
- `dispose(account, asset, qty, proceedsChf)`: q = min(qty, account's quantity); c = avg_cost × q; account and pool lose q, pool cost −= c; realized += proceedsChf − c. If qty > q, the excess has cost 0 (its proceeds are fully realized) and the account is reported as oversold (usually an unmatched transfer or missing history; it also shows up in the transfer review list).

Quantities are tracked per account; cost is pooled per asset. An account's cost basis = its quantity × the asset's average cost. Invariant (tested): pool quantity = sum of all account quantities, including `transit`.

Replay order: by time; at equal time, inflows first (deposit, income), then trade groups, then outflows (withdrawal, fee), then by entry id. A matched transfer pair is one step at the `out` time: `out` into `transit`, then from `transit` to the target when `in` happens (if `in` is not later than `out`, both in the same step). This makes the result deterministic.

Mapping of events (market value M = qty × `price_daily` of that day, or the exact value if known):

| Event | Booking | Flow |
| --- | --- | --- |
| Deposit (external) | acquire at M | invested += M |
| Withdrawal (external) | dispose with proceeds M (gain/loss is realized) | invested −= M |
| Income (staking, rewards) | acquire at M | income += M |
| Transfer out → in (own accounts) | qty moves to the target account (via `transit`); pooled cost unchanged | none |
| Internal | qty applied in the same account, cost unchanged | none |
| Fee leg outside a trade group (network, withdrawal fee) | dispose with proceeds 0 | fees += M |
| Adjustment | like deposit/withdrawal at M until reclassified | invested ± M |
| Trade group | see below | fees += F |

A **trade group** is a group with at least one `trade` leg. Its value X is the first available of: `chf_value_override`, `quoteChf`, the CHF value of a fiat leg (received side first), the CHF value of the given legs, the CHF value of the received legs, the CHF value of the received fiat legs alone (when an unpriced coin came with them). The tax statement uses the same X (`engine/tradeValue.ts`). If neither side can be valued, the quantities are still booked, and the asset's P/L and the affected returns are marked incomplete. F = market value of the fee legs.
- Order inside a group: received legs first, then given legs, then fee legs (so a fee paid in the received currency never hits an empty pool).
- Received legs: acquire with total cost X + F if the received side is crypto (buy, swap), X if it is fiat (sell).
- Given legs: dispose with total proceeds X − F if the received side is fiat, else X.
- If a side has several legs, its total is split across them by their market value share (equal shares if none is priced).
- Fee legs: dispose with proceeds F (so a gain or loss on the fee asset itself is realized once).

Each fee is counted once: it is either capitalized into the bought asset or deducted from the sale proceeds. The "fees paid" stats only report F and network fees; they are never subtracted again.

Outputs per day, account and asset: quantity, value, cost basis. Derived stats:

- **Invested (net contributions)** = sum of external flows at market value on the flow day.
- **Unrealized P/L** = value − cost basis. **Realized P/L** = sum of `realized_event.pnl_chf` (shown as sales and, where `fee` is set, as lost fees). **Total P/L** = value − net invested = unrealized + realized + income. This identity is a property test on every fully valued day of the demo seed (days with unpriced assets or unvalued trades are marked incomplete and excluded).
- **Time-weighted return** (labeled "daily estimate"): daily Modified Dietz with flows at mid-day, `r_d = (V_d − V_{d−1} − F_d) / (V_{d−1} + 0.5 × F_d)`, V_d = value at end of day d, F_d = external flows of day d. A day with V_{d−1} = 0 and F_d = 0 has `r_d = 0`: an empty day, and also a value arriving without a flow (the first entry is income, a reward after everything was withdrawn). Any other day with a denominator ≤ 0 or `r_d < −100%` is invalid, and so is a day the engine marks in `invalidReturnDays` (V moved without a matching flow, e.g. an unvalued trade). An invalid day has no return of its own and is left out of every range metric (the TWR index stays flat that day), so one bad day never blanks a whole range; a range with no valid day is "not available". V counts unpriced holdings as 0; the engine marks the days on which that distorts V. Range return = product of (1 + r_d) − 1 over the valid days.
- **Gain in range** = V_end − V_start − flows in range.
- **Percent of the money put in** (Overview `tiles.changeRange.pctOfMoneyIn`, and over all time `tiles.totalPnl.pctOfMoneyIn`): gain in range / capital, with capital = V before the range + the highest running total of external flows reached in the range (at least 0; within a day the deposits count before the withdrawals). Money paid in late counts in full (a Modified Dietz capital weights it by the time remaining and showed a loss of more than 100 % when most of the money came late); money paid in and taken out again counts once. Capital ≥ V before the range + flows in range ≥ the loss, so a portfolio without debt never shows below −100 %; "not available" (null) when the capital is not positive. Hand-checked: 1000 in on day 1, 1200 at the end → +20 %; 1000 in on the last day, 900 left → −10 %; 1000 in, 1200 out, then empty days → +20 %; start 1000, 500 out, 600 at the end → +10 %; 1000 in and 1200 out on one day → +20 %; only a reward on an empty portfolio → null. It always has the sign of the gain. The TWR answers "how did the investments do" and can disagree in sign with the gain (a small sum lost a lot, a large sum added later gained a little); the Overview shows this figure next to the gain (labeled "Percent = gain / (value at the start + the most money paid in at any time, net)").

Worked example: deposit 1 BTC at 10k, the price rises to 20k, withdraw it: realized +10k, invested 10k − 20k = −10k, value 0, total P/L = 0 − (−10k) = +10k = realized. Identity holds.

### 2.6 Sync and backfill

- The runner calls `fetchEntries(ctx, { checkpoint, window, cursor })` and treats the checkpoint as opaque. Each connector defines its own: Kraken and Revolut X use a time (they restart 1 day and 7 days before it, to catch late settlements); OneKey uses the last final block height **per account and chain**; Revolut X also keeps the ids of not-yet-completed transactions in it, if needed. Windows go **oldest first** (Revolut X: 30-day windows from 2024-01-01 forward to now). The UI shows `EntryPage.progress`; accounts keep `backfill_complete = 0` until the first backfill finishes.
- A page, its window and its cursor are written in one DB transaction, so a crash resumes at the last stored page. When a page has `windowDone`, its `checkpoint` is stored and window and cursor are cleared in the same transaction. Pages contain only complete groups, so a recompute triggered by another source never sees half a trade.
- Connectors emit only final entries, so nothing ever has to be deleted (RBF, canceled or rejected transactions never enter the database). Finality per source: BTC 6 confirmations, EVM 64 blocks behind the chain tip, Revolut X status `completed`. Chain checkpoints are block heights, so slow confirmations cannot fall out of the overlap. Revolut X: **VERIFY** whether `start_date` filters on creation or completion time; if creation, non-final transaction ids are kept in the cursor while a window runs, carried into the checkpoint on `windowDone`, and re-checked each sync. A reverted EVM tx is final and books its gas fee.
- Upsert on `(account_id, external_id)` makes the overlap harmless; connectors also skip records they already stored (`ctx.isKnown`) when re-emitting would lose data (Revolut X details).
- After every sync: refresh prices for new assets/days, then full engine recompute, then reconciliation. The recompute does not wait for the market history (2.4): the same price run loads it afterwards, in the background. It waits for the whole run only while another source is syncing, so that the new entries of that source are not published without prices for longer than necessary. If midnight UTC passes while the history loads, the recompute runs once more at its end. Reconciliation compares the computed balance at the snapshot time with the `balance_snapshot` of the same sync; it flags a difference > 0.1% of the position or above a tiny absolute limit per asset (for zero positions), and shows "not available" where the source cannot provide an aligned balance (a history-restricted key, or an EVM account with txs newer than the final block).
- Recompute also runs after the daily price top-up (00:45 UTC; CoinGecko publishes the previous day's close after 00:35), so cost, flows and history use the closed day's prices without waiting for a source sync. Latest prices affect only today's value, which the API computes at request time.
- Recompute is serialized by one global lock and writes the derived tables in one transaction, so the UI always sees the last complete result.
- A sync run never overlaps itself; one failing source does not block others; errors are stored in `sync_state.last_error` and shown in the UI.
- All HTTP goes through `RateLimitedHttp` with a limiter per host configured by the connector. On a 429 it honors `Retry-After` (Revolut X sends milliseconds) and backs off exponentially, max 5 retries.

### 2.7 Rate limits (V1 sources)

| Source | Limit | Our setting |
| --- | --- | --- |
| Kraken private | Counter: Ledgers/TradesHistory +2 (developer guide) or +4 (support page), others +1. Starter max 15, decay 0.33/s; Intermediate 20, 0.5/s; Pro 20, 1/s. | Token bucket for Starter with the safe cost +4: 1 history call per 12 s after the initial burst. 50 entries per call → 10k entries ≈ 40 min backfill (one-time). |
| Revolut X private | Standard 100/s, 1000/min. History endpoints cost 1 token per day in the requested range. | Two budgets: history calls (30-day windows, 30 tokens each) max 20/min; detail calls (1 token) max 5/s. |
| mempool.space public | 429 when exceeded, numbers not published; repeated excess gets the IP refused (dropped connections) for a while. | 1 request every 3 s per host, no quick retries: after a refusal, the host is left alone for at least 60 s (longer if Retry-After says so) and blockstream.info (same Esplora API) takes over; after 3 refusals the run stops and the source waits at least 30 min. Base URL configurable (self-hosted mempool or Esplora, 10 req/s). |
| Etherscan V2 free | 3 calls/s, 100k/day, selected chains only. | 2 req/s. |
| Blockscout universal API free | 5 req/s, 100k credits/day, all chains except Base and Polygon. | 3 req/s. |
| CoinGecko Demo | 10k/month, 100 calls/min. | 1 req/s, burst 5 (at most 65 in 60 s). |
| Binance | Weight 2 per klines call, generous IP limit. | 2 req/s. |
| Frankfurter | No quota, abuse limiting. | 1 req/s, results cached forever. |

### 2.8 Android (Capacitor)

The APK is a thin Capacitor shell with `server.url` set to the hosted WealthView URL (configured at build time). It has the same origin as the website, so the HttpOnly session cookie works unchanged and there is no second code path. Capacitor plugins still work for pages loaded from `server.url`. Capacitor documents `server.url` mainly for live reload, so WP11 starts with an on-device check, run with the production CSP and cookie flags (login persists after restart, the plugin bridge works under the CSP, navigation limited to the own host), before building the rest. If the bridge needs an inline script, the CSP gets a hash for exactly that script. Hardening: no `allowNavigation` entry (Capacitor already keeps only the `server.url` origin inside the app and gives the plugin bridge to exactly that origin; other links open in the system browser), `cleartext: false`, the server sends `index.html` with `Cache-Control: no-cache` (hashed assets stay immutable). Trade-off: it needs a connection (fine for a live net worth app). The APK bundles only an offline page, which opens the app automatically once there is a connection, or when its one button is tapped. Build: `npm run android:build` (debug, CI) and `npm run android:release` (signed, see 2.9).

### 2.9 Updates (APK sideloaded, no Play Store)

There are two kinds of updates, and the simpler one covers almost everything:

| Change | How it reaches the phone | User action |
| --- | --- | --- |
| UI, stats, any web code | Deployed with the Docker image. The APK loads the web app from the server, so the next app start shows the new version. No bundle download, no code-push service. | None |
| Native shell (Capacitor version, plugin, icon, permissions) | New signed APK served by your own server. | Tap "Update", confirm the Android installer |

**Versioning**
- One version for everything in the root `package.json` (semver, e.g. `1.4.2`). Server, web bundle and APK are released from the same tag `v1.4.2`.
- Android `versionName` = semver, `versionCode` = `major × 10000 + minor × 100 + patch` (10402), computed in `build.gradle` from `package.json`. Never reused, always increasing.
- `GET /api/health` returns `{ version }`; Settings shows server, web and shell versions.
- The web app reads the shell `versionCode` via `@capacitor/app` `App.getInfo()`. The minimum shell it needs is a constant `MIN_SHELL_VERSION_CODE` in the web build (it is the web code that depends on the shell). Below it, a blocking "Update required" screen is shown (only for real incompatibilities). Otherwise, if the manifest has a newer `versionCode`, a dismissible "Update available" banner is shown.

**Manifest and download (server, auth required)**
- `GET /api/app/android/manifest` → `{ versionName, versionCode, sha256, size, notes, publishedAt }`.
- `GET /api/app/android/apk/<versionCode>` → that exact APK (`application/vnd.android.package-archive`). The URL is versioned, so a client holding an older manifest never downloads a file other than the one its checksum describes.
- Files live on the volume: `/data/releases/android/manifest.json` and `wealthview-<versionCode>.apk`; the previous APK is kept. The server only reads them; no upload endpoint exposed to the internet.
- Login and these two routes are never blocked by the "update required" screen, so an old shell can always update itself.

**In-app install (local Capacitor plugin `ApkUpdater`, ~100 lines Kotlin, no third-party plugin)**
1. The web code compares the manifest `versionCode` with `App.getInfo()` and shows the banner.
2. On "Update": `ApkUpdater.download({ versionCode, sha256 })`. The plugin takes **no URL from JavaScript**: it builds `https://<host from build config>/api/app/android/apk/<versionCode as integer>`, follows no redirects, sends the WebView session cookie (`CookieManager`), saves to `cache/updates/`, reports progress, verifies SHA-256.
3. `ApkUpdater.install()`: if `packageManager.canRequestPackageInstalls()` is false, open `Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES` for this package and resume after return; then start the system installer with an `ACTION_VIEW` intent on a `FileProvider` content URI with a temporary read grant.
4. Android itself refuses the update if the signature differs from the installed app, so a tampered APK cannot replace it.
- Manifest entries: `<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>`, `INTERNET`, a `FileProvider` scoped to `cache/updates/` and to the photos taken for an upload (deleted on the next start).

**Signing key**
- One release keystore, created once with `keytool` (RSA 4096, validity 30 years). It must never change: a new key means uninstall and reinstall.
- Stored outside git and the repository, with a copy in a safe place. Gradle reads path and passwords from env vars `WV_KEYSTORE_PATH`, `WV_KEYSTORE_PASSWORD`, `WV_KEY_ALIAS`, `WV_KEY_PASSWORD`; `.gitignore` blocks `*.jks`/`*.keystore`.

**Release flow (`scripts/release-android.mjs`, run on the computer that has the key)**
1. Bump the version in `package.json`, commit, tag `vX.Y.Z`.
2. `npm run android:release`: build web shell assets, `cap sync android`, `gradlew assembleRelease` with the keystore, `apksigner verify`.
3. Write and validate `manifest.json` (all fields: versionName, versionCode, sha256, size, notes from the tag message, publishedAt; versionCode higher than the published one).
4. Copy the APK and manifest to `/data/releases/android/` on the server via `scp`: APK first, then the manifest as `manifest.json.tmp` and an atomic `mv` to `manifest.json`, so the manifest never points to a missing or half-written file.
5. Deploy the server image as usual. CI builds only the debug APK to check that the Android project compiles (job created by WP0, active once `web/android/` exists).

### 2.10 Home screen widget (Android)

Shows net worth, today's change and, if the widget is tall enough, the last month with its line, without opening the app. Code: `web/android/app/src/main/java/app/wealthview/widget/`; there is no new server route; it reads `GET /api/overview?range=1M` with the login of the app's web view.

- It refreshes its numbers every 30 minutes (the shortest interval Android allows), whenever the user leaves the app, and when the arrow is tapped. A job waits for a network connection. Without one, the last numbers stay, marked "Offline"; numbers from an earlier day show their date instead of "Today".
- It follows the app: the currency saved in the settings and the eye button (amounts become dots, percentages stay). Amounts and percentages follow the same rules as in the web app.
- After sign-out, the stored numbers are deleted at once and the widget says "Tap to open". The widget identifies itself (`X-WealthView-Widget`), and the server then does not extend the session, so the widget alone does not keep a login alive.
- Only the numbers it shows are stored, in the app's private storage (no backup); they are deleted when the last widget is removed. It asks not to be offered for the lock screen.
- Settings has one button that adds it to the home screen (plugin `HomeWidget`, `web/src/update/homeWidget.ts`); app versions from before the widget do not have this row.

### 2.11 Messages (Android)

Shows what the Plan page has to say (salary, a question, a tight month) as phone notifications, without a Google service. Code: `web/android/app/src/main/java/app/wealthview/messages/`; contract: `PlanMessagesResponse` in `shared/src/plan.ts`.

- A separate job calls `GET /api/plan/messages?after=<last>` about every 30 minutes (Android may wait longer while the phone sleeps), even without a widget and after the phone restarts, using the login of the web view and the widget's header. It runs only while messages are allowed. A new phone, or one where messages were turned off, starts from the current moment.
- A tap opens the message's page, which can only be a path on our own server. Up to three answers are shown as buttons: the phone sends them without opening the app. The message then disappears; if the server could not be reached, it stays with "Not saved, tap to open". An answer can also carry its own `path` below `/api/plan/`, a `body`, and `input`: the button then opens a field, and the typed text goes into that field of the body.
- Hide amounts: a lock screen that hides content shows only the title, without amounts. If the phone is set to show everything there, an app cannot hide anything on it, so the message then contains no amounts anywhere.
- After sign-out, messages still on display are removed, and one that is on its way is not shown.
- Android is asked for the permission only when the page requests it (plugin `Messages`, `web/src/update/messages.ts`); older app versions do not have this plugin.

### 2.12 App lock (Android)

Off until it is picked in Settings, Security. `lock/AppLock.kt` lays a page over the web view and asks Android (`androidx.biometric`) for the fingerprint, the face or the phone's PIN: at every start of the app, and when it comes back after the picked time (0 s to 1 h). When to ask is decided in `LockState.kt`, without Android and unit tested. The web view stays loaded below (invisible, no touch and no screen reader gets through), so the open page is there again. Changing or switching off the lock asks as well. The question opens by itself as soon as the app is in front; the page with the button stays only when the user cancels it. Android reports the same when it closes the question itself (the app was still opening, the list of open apps came up), so such a one is asked again. The time is kept on the phone, never on the server.

- The way out without a screen lock on the phone: *Log in with your password* throws the login away (cookies, widget numbers, messages) before the page opens, and switches the lock off if the phone cannot ask anymore.
- While it is on, Android keeps no picture of the app for the list of open apps (before Android 13 this also forbids screenshots).
- The widget and the messages keep working. The eye icon hides their amounts.
- Passkeys do not work in the app: its web view has none.

---

## 3. Source notes

### 3.1 Kraken (official REST, read-only key)

- Auth: `POST https://api.kraken.com/0/private/<Method>`, headers `API-Key` and `API-Sign` = base64(HMAC-SHA512(base64decode(secret), path + SHA256(nonce + postBody))). `nonce` strictly increasing per key: `max(now_ms, last + 1)`, all calls of one key (sync, test, retries) go through one mutex so nonces never race. The docs include a test vector (nonce `1616492376594`, path `/0/private/AddOrder`); it becomes a unit test. Kraken returns HTTP 200 with an `error` array: `EAPI:Rate limit exceeded` and `EService:Throttled` are retried with backoff, `EAPI:Invalid nonce` once with a fresh nonce, everything else fails the sync with the message.
- Key permissions required: Funds "Query", Data "Query ledger entries", Orders and trades "Query closed orders & trades". Nothing else (no trade, no withdraw, no deposit). Recommend an IP allowlist with the server's public IP.
- Endpoints:
  - `GetApiKeyInfo` (no permission needed) in `test()` and before each sync: returns `permissions`, `query_from`, `query_to`, `ip_allowlist`, `valid_until`. Reject the key if it has any permission besides `query-funds`, `query-ledger`, `query-closed-trades` (and harmless `query-open-trades`); warn if `query_from`/`query_to` are set, because they cut off history (the accounts then keep `backfill_complete = 0`). The docs show snake_case in the schema and camelCase in the example: parse both.
  - `BalanceEx` for snapshots: its `balance` field is the owned balance (`Balance` is net of pending withdrawals and would not match the ledger); it equals the ledger sum of every asset. Codes that map to the same asset (`ETH`, `ETH.S`, `ETH2.S`) are summed into one snapshot row.
  - `Ledgers` with `with_cursor=true`, 50 entries per page, newest first; `start`/`end` filters. **Primary source of entries**: fields `refid`, `time`, `type`, `subtype`, `asset`, `amount`, `fee`, `balance`. Trades appear as ledger rows sharing `refid` → `groupId = refid`; a refid cut at a page end is held back until the next page. One window covers all history (or everything since the checkpoint time minus 1 day); the connector collects pages newest first but emits them oldest first only after the window is read, so windows stay oldest first.
  - Not used: `TradesHistory` (the ledger holds every leg) and the public `Assets` / `AssetPairs` (the code mapping is a fixed table).
- Asset mapping: legacy codes `XXBT`/`XBT`→`BTC`, `XETH`→`ETH`, `XXDG`/`XDG`→`DOGE`, `ETH2`/`ETH2.S`→`ETH`, `ZCHF`/`ZEUR`/`ZUSD`→fiat; strip suffixes `.S` (staked), `.M` (opt-in rewards), `.B` (yield-bearing), `.F` (auto rewards), `.P` and `.HOLD` (fiat held for instant buys, `CHF.HOLD`) to the base asset, and the known bonded staking codes (`DOT28.S`, `SOL03.S`, a fixed table) too. `.T` (tokenized assets, e.g. stocks) is kept as its own asset, not stripped. `KFEE` (fee credits) is ignored.
- Ledger `type` mapping (grouped by `refid`):

  | Kraken type / subtype | Entry kind |
  | --- | --- |
  | `trade`, `spend` + `receive` (Buy Crypto / instant buy), `conversion` | `trade` legs |
  | `deposit` / `withdrawal` | `deposit` / `withdrawal` |
  | `staking`, `reward`, `dividend`, `earn` with subtype `reward` | `income` |
  | `transfer` or `earn` with a spot/staking/Earn subtype (`spottostaking`, `stakingfromspot`, `stakingtospot`, `spotfromstaking`, `allocation`, `deallocation`, `autoallocation`, `migration`; live: all are `transfer`) | `internal`; an older spot-to-staking move arrives as two refids and is joined into one group |
  | `fee` field of any row | separate `fee` leg in the same group, `externalId = <ledger id>:fee` |
  | anything else (margin, rollover, futures, NFT) | `adjustment` |

- Gaps and risks: Futures, margin and NFT activity are out of V1 (`adjustment`). Crypto deposits/withdrawals have no tx hash in the ledger, so transfer matching uses amount and time. A mapping change raises the checkpoint's mapping version, so the next sync reads all history again.

### 3.2 Revolut X (official REST, read-only key)

- Base `https://revx.revolut.com/api`. Most endpoints `/1.0/...`, public order book `/2.0/...`.
- Auth: create an Ed25519 key pair (`openssl genpkey -algorithm ed25519`), register the public key in the Revolut X web app, get a 64-char API key. Headers `X-Revx-API-Key`, `X-Revx-Timestamp` (Unix ms), `X-Revx-Signature` = base64(Ed25519 sign(timestamp + METHOD + path from `/api` + query + body)). Node's built-in `crypto.sign(null, msg, key)` does this without a dependency. Query string: the official guide signs the URL-encoded query **without** the leading `?`, but the official Node and Python examples disagree with each other. Checked live on 2026-11-22: signing without the `?` works. Simple test call: `GET /api/1.0/balances`.
- Key: choose "read-only" when creating it; an IP whitelist is optional.
- Endpoints:
  - `GET /1.0/balances`: `currency`, `available`, `staked`, `reserved`, `total`.
  - `GET /1.0/transactions`: **paging source**. Filters `start_date`, `end_date` (ms, range ≤ 30 days), `types` (buy, sell, receive, send, stake, un_stake, reward), `statuses`, `cursor` (`metadata.next_cursor`, empty string = end), `limit`. Legs hold **net** amounts (after fee), no fee and no tx hash.
  - `GET /1.0/transactions/{transaction_id}`: **details per transaction**: `fee`, `fee_currency` (Revolut's own fee only, network fees not included), `crypto_transaction_hash`, `network`, account types (`revolut`, `external_crypto_wallet`, ...). Fetched once per transaction and cached; final transactions never change.
  - `GET /1.0/trades/private/{symbol}` and `GET /1.0/orders/historical` only if details are insufficient.
- Ids: every leg gets `externalId = <transaction_id>:<asset>` (extra legs `:fee`, `:funding` appended); `isKnown` checks the main leg: the received asset for buy/sell, the moved asset for receive/send/reward.
- Mapping: the fee is applied only to the leg in `fee_currency`: that leg becomes gross (net + fee) and a `fee` leg of −fee (`<id>:fee`) is added, so the sum equals the real balance change. buy/sell → 2 `trade` legs + `fee` leg (the official USD 1,001 debit incl. USD 1 fee example is such a case, paid from the existing Revolut X balance). A buy funded directly from the regular Revolut account (funding leg from account type `revolut`) first gets a `deposit` of the full debit into the Revolut X account (`<id>:funding`, own group), then the trade. receive/send from the Revolut app or external → `deposit`/`withdrawal` with `txHash` normalized from `network` + `crypto_transaction_hash` to the same format as the chain connectors (`btc:<hash>`, `evm:<chainId>:<hash>`); unknown networks get no hash. stake/un_stake → nothing (the `total` balance already includes staked coins, so there is no quantity change); reward → `income`. Only `completed` transactions are emitted.
- Known transactions (`ctx.isKnown`) are neither fetched in detail nor emitted again, because completed transactions never change and re-emitting without details would overwrite good rows.
- Backfill: 30-day windows from 2024-01-01 (Revolut X launched in 2024) forward to now. Cost 30 tokens per window plus one detail call per new transaction (separate 5/s budget, see 2.7).
- Gaps and risks: how far back history goes and the maximum `limit` of `/transactions` are not documented (**VERIFY**). **Crypto held in the normal Revolut app (not Revolut X) is not reachable by this API** (see open questions). The API is young and its schema may change, so keep `raw_json` and tolerant parsing.

### 3.3 OneKey (no API; public blockchains)

The hardware wallet connector (`server/src/connectors/hardwarewallet/`, its README) serves the kind `onekey`. Each chain is a module behind one interface: Bitcoin
and the EVM chains.

The user enters public data only: xpub/ypub/zpub (BTC) and addresses (EVM). Never seeds or private keys; the form rejects anything that looks like a seed phrase, and a source whose xpub cannot work (bad checksum) is refused before it is stored.

Only Bitcoin has been checked with a real wallet. The EVM part is built and tested with reconstructed responses.

**Bitcoin**
- Derive addresses locally from the extended public key: BIP44 `xpub` (P2PKH), BIP49 `ypub` (P2SH-P2WPKH), BIP84 `zpub` (P2WPKH), BIP86 (Taproot, the user picks the type). Chains 0 (receive) and 1 (change), gap limit 20.
- Data: Esplora API, default `https://mempool.space/api` with `https://blockstream.info/api` as fallback (a self-hosted mempool/Esplora can be set via deployment config, see 4). `GET /address/:addr` (`chain_stats`, `mempool_stats` with `funded_txo_sum`, `spent_txo_sum`, `tx_count`), `GET /address/:addr/txs/chain/:last_seen_txid` (25 per page), tx `vin[].prevout`, `vout`, `fee`, `status.block_time`.
- Per tx, deduplicated by txid across all addresses of the account: net = sum(outputs to the account's addresses) − sum(inputs from the account's addresses). If the account paid inputs, it carries the miner fee (split pro-rata by input value in whole satoshis if inputs come from several tracked accounts): emit a `fee` leg (`<txid>:fee`) and a principal leg `net + feeShare`, which is a `deposit` if positive and a `withdrawal` if negative. `txHash = btc:<txid>`, so the matcher pairs moves between two tracked xpubs exactly.
- Requests: one scan per sync run, shared by balances and entries: the tip, one `/address` call per derived address up to the gap limit (used addresses and the gap), and tx pages only for addresses whose confirmed `tx_count` differs from the count stored in the checkpoint (new addresses: their whole history once). So the cost of a run grows with the number of used addresses.
- Finality: confirmations = tip height (`GET /blocks/tip/height`) − `status.block_height` + 1. Only txs with ≥ 6 confirmations are emitted; younger and mempool txs are not stored and arrive in a later sync (this also covers RBF and reorgs). Reconciliation compares against the reported balance minus the net of the not-yet-final txs.
- Privacy risk: querying a public server links all wallet addresses together. Option for later: self-hosted Esplora/mempool + Bitcoin node (~700 GB).

**Ethereum and EVM chains**
- One normalizer for Etherscan-style responses (`module=account&action=txlist|txlistinternal|tokentx|balance|tokenbalance`, `startblock`, `sort=asc`), with a thin client per provider for URL, key and pagination:
  - Etherscan V2 `https://api.etherscan.io/v2/api?chainid=<id>` (free key): Ethereum (1), Arbitrum (42161), Polygon (137), Linea, and others on the free list.
  - Blockscout universal API `https://api.blockscout.com/v2/api?chain_id=<id>` for chains Etherscan free does not cover: OP (10) and Gnosis (100) with a free key, Base (8453) only with a key of a paid plan (no free service for Base found, 2026-12-25). V1 chains: Ethereum, Arbitrum, Polygon, Linea, OP, Base, Gnosis. BNB (56) is left out (no free provider). **VERIFY** response compatibility incl. `eth_getTransactionReceipt` with `l1Fee` (Blockscout v12 has breaking changes); provider-specific fixtures.
- Native value from `txlist` (top-level, `externalId = <hash>`) and `txlistinternal` (`externalId = <hash>:<traceId>`), so several internal calls in one tx stay distinct. Failed txs (`isError=1`) move no value; only their gas fee is booked.
- Fee leg (`<hash>:fee`) when the address sent the tx: `gasUsed × gasPrice` (effective price), plus on OP-stack chains (Base, OP) the L1 data fee `l1Fee` from the receipt (`module=proxy&action=eth_getTransactionReceipt`).
- ERC-20 from `tokentx`. Etherscan's `tokentx` has no `logIndex`, so `externalId = <hash>:<contract>:<from>:<to>:<value>:<n>` (n = counter among rows identical in all of these fields, so the API's row order does not matter). Paging by `startblock` never cuts a block: the last block of a full page is dropped and fetched again with the next page; if a single block fills a whole page (practically never for a personal wallet), the sync of that account stops with a clear error instead of guessing. Spam tokens: hidden if `statusRep = 2` (unsafe), without valid decimals, or when the name looks like spam. Hiding every other token without a price source is not built (Bitcoin only for now); the user can hide individual tokens in Settings.
- All legs of one tx (from `txlist`, `txlistinternal`, `tokentx`) get `groupId = evm:<chainId>:<hash>`. The three endpoints are fetched for the same block range and merged before emitting, so groups stay complete. If the account both gives and receives different assets in one tx (DEX swap, wrap), those principal legs are `trade`, not deposit/withdrawal.
- Same address on several chains = one account per (address, chain). `txHash = evm:<chainId>:<hash>`.

**Not built**: Tron, Litecoin, NFTs, DeFi positions (LP, lending). Another chain would be one more module in `hardwarewallet/`.

### 3.4 Revolut, the bank account (Enable Banking, read-only)

- `connectors/revolut/`. The user creates an application at enablebanking.com (its id and private key go into the settings) and grants access on Revolut's page: this is the connector's `consent`. `POST /api/sources/:id/consent` returns the address, and Revolut sends the browser to the public route `/api/bank/callback`, which is protected by a random `state` that works only once and for one hour. Access lasts at most 180 days; a warning appears 14 days before it ends.
- The bank answers about four times a day without the user being present: `minSyncIntervalMin` is 360, and after a 429 the source pauses for six hours. A sync reads bookings and balances together, and re-reads the last 14 days each time.
- All currencies of one holder form one account, so an exchange between them is a trade. An account shared with someone (`&` in the holder's name) counts half; money moved there from the user's own account arrives in full, and half of it leaves again.
- The bank gives only the day. Most references start with the time in seconds (hexadecimal), which is used if it matches the day.

### 3.5 Raiffeisen (Switzerland): files and mails

- `connectors/raiffeisen/`. The bank has no API for private customers. An account's CSV file provides the history; its balance after each booking proves that none is missing. New bookings come from the email the bank sends for each one, read from the user's mailbox (`mailbox.ts`, IMAP over TLS, read-only) or from a folder where another service writes each confirmed email as `{subject, text}` (`WV_BANK_MAIL_DIR`); a booking found in both counts once.
- Mailbox: only emails from raiffeisen.ch are searched for and loaded, and an email is trusted only if it has a DKIM signature from that domain, which is verified here; whatever the mail provider writes into the headers is ignored. The server's address is looked up once and must be public (`WV_ALLOW_PRIVATE_SERVERS`). What was read stays in the source's checkpoint for 60 days (`mails.ts`).
- An account is created from its file. An email names it only the way the E-Banking does; the balance before the booking shows which account it is, otherwise the user is asked once.
- A booking is identified by day, amount and balance; if the file and the email give different balances (a different order within a day), by day and amount. A file contains more detail than an email and is never overwritten by one.
- If an email about a booking cannot be read, or is about an unknown account, the sync fails with a plain message after the others are stored; the email is read again with every sync. An email that never arrived shows up as a difference on Reconciliation.
- Funds: a purchase is a trade on the account that pays; what was held before the first booking is a setting. Prices come from Yahoo Finance by ISIN (`prices/yahoo.ts`), and other currencies are converted at the rate of the day.

### 3.6 Finanzen Invest (a depot at Baader Bank; no interface, no login)

- `connectors/finanzeninvest/`. The broker offers no file that lists purchases, so the depot is worked out (`depot.ts`) from the bank's bookings to it (`SyncContext.bookingsWith`, entries whose `pairHint` names this kind), the savings plans in the settings, the position files the user added, and the prices of the day in EUR. Everything is always worked out at once, with stable ids; an entry that is no longer in the result is deleted (`replacesAll`), while manual ones stay.
- The bank's booking is split into what arrives and the bank's fee (`:fee`). A charge that names an ISIN is a purchase at the price of that day; a payment without one is cash in EUR. A plan buys on its day or the next day that has a close, but not in a month in which the bank was already charged for the same fund.
- A file with positions says what is held on its day. If the shares are within 3 % of the calculated ones, they are the same purchases, adjusted so that the sum is exact. If there are more, they were held before (a deposit at the cost paid, on the last day the market price matched that cost) or, after a first file, bought outside the plan. If there are fewer, some were sold; a position that is gone counts as sold two weeks after its last purchase.
- The cash on the clearing account is a setting with its date; whatever the bookings do not explain becomes one adjustment.
- The files are kept with the source's secrets (encrypted, and they survive a change of the settings). The account type `depot` belongs to the group "Invest" (`funds` in the code), may be overdrawn like a bank account, and is not part of the tax report.

**How the pages treat banks**: the overview has one row "Bank", which opens the Bank view with a row per account; percentages cover only coins and funds (`investedOf` in `api/routes/analytics.ts`); the tax report leaves out banks and funds (`taxEntries`), since the bank issues its own.

**Account feed**: `GET /api/feed/account?from=YYYY-MM-DD` gives another service on the same server the bookings of one bank account (`WV_FEED_ACCOUNT`), its balance and whether a booking is missing (`AccountFeedResponse`). It has its own key (`WV_FEED_KEY_FILE`, `Authorization: Bearer`), which gives access to nothing else, and it returns 404 for a request that came through a proxy.

**Plan** (page "Plan", `server/src/plan/`): what is free until the next salary, computed on every request from the banks' bookings and the few things the user enters (`0114_plan.sql`); no computed values are stored.
- A month runs from the day a salary arrives to the next one (`months.ts`); the salary is expected on the day the user set or, if that is a weekend, on the next working day. Employers are recognized by a booking the bank labeled "Lohn".
- What is left (`free`) = salary + other income - fixed costs - taxes put aside - saving (goals, savings plans, crypto) - spent - what is still bought every day. The top of the page shows the same thing as came in = paid + still to come + left (`overview`): every booking and every open payment is in exactly one line, and amounts are rounded to whole francs so that they add up. "Starting with your next salary" (`coming`) starts with the next salary, so nothing is shown twice.
- Money taken out of a goal for its purpose is "used": reached = in the pot + used. This applies to the progress, to when the goal is full and to what still goes into it. Used money is no longer on the account, so the pots and the taxes still add up to exactly the balance. A goal with `refill` (the emergency fund) counts nothing as used; the answer "Something else" takes the money out without using it. If more comes back from the savings account in the current month than goes there, it counts as money that came in, so it cancels out with what it pays for. In the report of a finished month, it is not income.
- The big number adds what was on the everyday accounts just before the salary (`before`): left = before + free. It equals the balance of those accounts minus what is still to come, so the two calculations check each other. Everyday accounts are all bank accounts except the savings account, accounts that funds are bought from and accounts shared with somebody. A top-up that only one bank has booked so far is left out of the balance (`UNDERWAY_DAYS`). Reports of finished months do not include `before`.
- What is bought every day (`dailyPurchases`): the same amount at the same shop on 5 of the last 7 days is assumed to continue until the day before the salary. Yesterday's purchase may still be booked, but older ones are not waited for; after a few days without one, it is considered over. Moves between the user's own accounts never count (the same rules as on the Money page).
- Costs (`costs.ts`): due days are derived from one day; the booking that paid a cost is found by provider and amount. Every series of payments a month apart is suggested, several per provider if needed, as well as a first payment ("new") and payments that are not regular ("not sure"). For "Google *", the recipient after it is what counts; Google Play is only the checkout. A cost can be marked as canceled: it is then not suggested again, and a later charge triggers a message. A cost without an amount is not in any sum and says so. What is not charged every month appears only under what is coming. What is paid once a year is never a monthly cost and never suggested: it is there only if the user enters it.
- Pots (`pots.ts`): every goal gets its monthly amount from what arrives in the savings account; the main goal gets the rest of the balance, so taxes and pots always add up to exactly the balance.
- Messages (`messages.ts`): created when the phone asks, each only once, one per day and only during the day.
- Shops the rules do not know (`shops.ts`): when a shop is paid for the first time, from CHF 10, the user is asked about it once, on the phone or under Money. If the user picks a category, it is remembered for the shop. If the user describes the shop in words, they go to an AI, if one is set up (`ai/index.ts`: a service on the server, `WV_AI_SOCKET`, or OpenAI, Anthropic or a custom address under Settings). It returns a category, or a new one if none fits, and whether the shop is paid regularly. It gets the name, the words and the names of the categories, nothing else. If it fails, the words are kept for later. If no AI is set up, the user is never asked for words.
- `GET /api/feed/plan` gives another service on the same server the plan (`PlanFeedResponse`), with its own key (`WV_PLAN_FEED_KEY_FILE`) and the same rules as the account feed.

---

## 4. Security

- **Exposure**: only the container's HTTP port; TLS ends at a reverse proxy in front of it (docs/HTTPS.md). `X-Forwarded-For` is trusted only from the proxy named in `WV_TRUST_PROXY`; the proxy overwrites `X-Forwarded-For`. Public routes: `/`, static assets, `/api/health`, `/api/auth/login`, `/api/auth/login/code`, `/api/auth/passkey`, `/api/auth/passkey/start`, `/api/auth/setup` (404 once a password exists). Everything else needs a session.
- **Login**: a single password (CLI enforces ≥ 16 characters), hashed with scrypt (`node:crypto`), set via CLI inside the container (`docker exec wealthview node server/dist/cli.js set-password`); a fresh instance without a password accepts its first one in the browser, with the one-time setup code from the server log (`server/src/auth/setup.ts`). Setting a new password deletes all sessions. Session: random 32-byte id, stored hashed, cookie `HttpOnly; Secure; SameSite=Strict`, 30-day sliding expiry (shorter with the browser lock below), logout deletes it. Login rate limit: 5 attempts / 15 min per IP, plus a global delay per failed attempt that grows to at most 5 s (never a lockout), so an attacker cannot lock the owner out. The login and logout routes live in `server/src/auth/`.
- **Two-factor login (optional, off by default)**: TOTP (RFC 6238, SHA-1, 6 digits, 30 s, the neighboring step is accepted), switched on in Settings: start (secret and `otpauth://` URI, QR code drawn in the browser, not active yet), confirm with a valid code (active, 10 one-time recovery codes shown once, stored as SHA-256 only), disable with password plus a code or recovery code. The secret is stored with the AES-GCM secret box (needs the master key). While it is on, a correct password gives a challenge instead of a session (in memory, 5 min, at most 3 wrong codes); `POST /api/auth/login/code` with the code or a recovery code creates the session. A code's time step is stored as used, so no code works twice. Every code check counts toward the same per-IP login throttle (a correct password gives its own attempt back, but resets nothing). At most 10 wrong codes per hour are checked from all IPs together; after that, codes get 429 until the hour is over. The count belongs to the current password, so changing it with the CLI lifts the block at once (whoever sends wrong codes knows the password). Confirm sends the displayed secret back, so a setup that was restarted elsewhere is reported as such instead of failing as a wrong code; start, confirm and disable recheck the session inside their write transaction. Switching it on or off ends all other sessions. If the phone is lost: CLI `disable-2fa` (also logs out every session). Demo mode shows a secret but refuses to switch it on or off. Tables in migration `0101_two_factor.sql`.
- **Passkeys (optional)**: WebAuthn, checked in `server/src/auth/webauthn.ts` with `node:crypto`. A passkey logs in on its own, without password and code: it is only accepted when the device checked who is there (user verification). Adding one needs a session and the password, which gives the challenge; setting a new password deletes them all. Each belongs to the host name it was added at; the login page offers it only there. Challenges are signed by the server, last 5 minutes and work once; only used ones are remembered, so asking for many pushes out nobody's. A wrong one counts as a login attempt. Checked: type, challenge, origin (https or localhost), host, both flags, signature (ES256 or RS256), and a counter that goes up if the device counts. No attestation. Table in migration `0121_passkey.sql`, with the public half only.
- **Browser lock (optional, off by default)**: seconds (`LOCK_SECONDS`) a browser may be closed or out of focus. It is the length of the login of every browser, so a closed one is locked by the server (`auth/lock.ts`). An open page tells the server while it is looked at, its requests from the background do not count (`x-wealthview-away`), and after the time it ends the login and leaves for the login page (`web/src/api/browserLock.ts`); tabs count together. Picking a time shortens the logins that are open. The Android app is left out (known by the `; wv)` of a web view): it has its own lock, and its widget needs the login.
- **API keys**: entered once in the UI over HTTPS, encrypted immediately with AES-256-GCM (random 12-byte IV per value, AAD = `source_id + field name` so ciphertexts cannot be swapped between rows, one key-version byte for later rotation) using a master key from `WV_MASTER_KEY_FILE` (a secret file), or otherwise from `master.key` in the data folder, which is created on the first start; it is never in the database. Decrypted only in memory during a sync. The API never returns secrets (only `hasSecret: true`); logs redact them, including API keys in query strings (Etherscan, Blockscout). To rotate a key, enter a new one. Losing the master key only means re-entering the exchange keys.
- **Read-only enforcement**: Kraken keys are checked with `GetApiKeyInfo` and rejected if they have any write permission. Revolut X documents no such endpoint, so there the UI instructions require a read-only key. Never store e-banking passwords; later bank sources are file imports only.
- **Headers**: a strict CSP (`default-src 'self'`), `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`. CSRF: SameSite=Strict cookie plus JSON-only API (reject non-JSON POST).
- **Outbound**: `RateLimitedHttp` only talks to an allowlist of hosts (the APIs listed in this plan plus optional self-hosted explorer URLs from deployment env vars) and does not follow redirects to other hosts. API base URLs cannot be changed in the UI.
- **Demo mode**: `WV_DEMO=1` uses a separate file `/data/demo.db` and refuses to start if it would touch the real database; the demo password `demo` exists only there (the 16-character rule is skipped only in demo mode).
- **Backups**: nightly `VACUUM INTO /data/backups/wealthview-YYYY-MM-DD.db`, 14 are kept. The master key file is backed up separately by the user.

---

## 5. Stats and screens

Design tokens of the plain look, which everyone sees who picks no other (CSS variables in `web/src/styles/tokens.css`): background `#000000`, sheets `#0f0f11`, fields and buttons `#18181b`, line `#1f1f23`, text `#f4f4f5`, muted `#8b8b92`, accent `#8fd3c7` (interaction only), portfolio data `#8db7e0`, positive `#6fd08c`, negative `#f07a7a`, series palette of 6 light, muted colors. A page is one black surface: its parts are separated by space and thin 1px lines, with no cards, no shadows and no gradients. Rounded corners use only four radius tokens: `--radius-small` 6px (controls, tags), `--radius-medium` 10px (fields, boxes), `--radius-large` 18px (sheets), `--radius-full` (pills, dots, thin bars). Charts: 2px lines, thin gridlines in `line` color, crosshair tooltips, a value axis with short labels (50k, 25%; the big hero charts have it on the right; in privacy mode amount axes have no labels, percent axes keep theirs). The asset price chart and the net worth chart offer a Lin / Log toggle, a single choice for the whole app that is saved per device (default linear); on the log axis, ticks are 1k, 2k, 5k, 10k, values at or below zero are not drawn, and a chart without a value above zero stays linear. Charts that can contain zero or negative values (bars, balances) have no toggle. Numbers are right-aligned with tabular figures. Every number is grouped Swiss style, `1'234.56`, and times are in Swiss time. A CHF/USD toggle in the top bar switches every page (stored as setting `display_currency`, `?currency=USD` overrides it for one view). Every page where it matters has a range selector: 1W, 1M, 3M, YTD, 1Y, 3Y, ALL, custom.

**Looks.** Settings, Appearance: a color (light, dark, black, or the system's), a style (Classic, Material You, Liquid Glass) and an accent, kept per device (`web/src/components/look.ts`). They are attributes of `<html>`; tokens.css gives the values for each, and what a style draws beyond values (surfaces instead of lines, shadows, the floating bar) is in `styles/looks.css`, loaded only where a style is picked and always under the attribute of its style. The accent is one hue, from which the surfaces of Material You are mixed too; gains, losses, warnings and the colors of charts do not follow it. Text has a contrast of at least 4.5 to 1 in every combination. The look is also written into a cookie (`wv-look`), and the server puts it into the start page (`server/src/look.ts`), so the page never opens in another color first, without a script in the page.

**Glass.** Only what lies over the page is real glass: the bar on phones. Sheets, lists and explanations are frosted, the surfaces of a page are only translucent, so scrolling costs nothing. `layout/refract.ts` draws a map of how far each point of the pane looks inward, and an SVG filter bends the picture behind it. Chrome does that on the backdrop; Firefox and Safari claim the same in `CSS.supports` and show nothing, so there the filter works on a live picture of the page (`-moz-element`) or on a copy that scrolls along. The clearer the glass is set, the darker it makes what lies behind (on a light page the pane keeps at least 46% of its own white), so the signs stay readable. While pages change, only the drop moves, by `transform`: animating the bar itself would make the browser compute styles in every frame of the view transition.

**Fewest taps.** Everything that matters is on the Overview without a tap: net worth, today, the selected range, the gain on every range pill, the coins with value and 24h change, all key figures. The currency code beside a big number is a switch (CHF / USD; Mixed stays in Settings and More). On a coin's page a swipe (or the arrow keys) goes to the next or previous coin by value, the back arrow returns to the same place in the list. Pulling down (phone) or the round arrow (desktop) syncs every source and reloads the page's numbers (`POST /api/sync`). A warning is one line whose button fixes it. When the server cannot be reached, the last numbers stay, under a line that says so, and the page tries again every 30 seconds and as soon as there is a connection. Nothing may be moved behind an extra step for the sake of looks.

**Numbers of the next tap.** The server names the start page's numbers in a `Link` header of the page itself, so the browser asks for them together with the scripts. Once a page is drawn, the app asks for the other views and ranges of the overview, the other pages and, on Investments, the six largest assets (`web/src/api/ahead.ts`), one after the other. A tap shows the kept answer and asks again, as every page opened twice does (`web/src/api/cache.ts`). Any change the user saves empties everything kept.

**Views.** There is one line above the numbers on the pages: All, the fixed groups that hold something (Crypto, Bank, Funds; together exactly All, `viewGroupOf` in `shared/src/views.ts`) and the views the user saved. "Filter" in the header of the overview's list adds check marks to its rows; whatever is unchecked is removed from every number at once, and "Save view" gives the selection a name (setting `views`, the same on every device). There are no hide buttons on individual rows. Opening the app, and coming back after ten minutes, always shows All; the view is in memory only (`web/src/api/views.tsx`). A view is a request parameter (`group`, `without`) and gets its own engine run as if nothing else existed (`viewResults` in `server/src/sync/recompute.ts`): money from a source outside the view is a deposit. The results are kept in memory and the next run goes on from them; nothing is stored. Each response names its view, and the page takes the name above the number from there, so a number never appears under the wrong name. Warnings, the tax report and the Android widget always count everything; what is hidden in Settings is not in any view. The coins are sorted by value, today's gain or the all-time gain (saved per device).

**Motion.** One easing curve, kept short: 0.12s to 0.24s for controls, up to 0.5s for numbers and lines, 1s once when the app opens. Amounts count up or down to their new value (`CountingNumber.tsx`), a line morphs into the line of the new range (`charts/morph.ts`), pages glide in the direction of navigation (`layout/glide.ts`, View Transitions), and sheets follow the finger and close when dragged down (`layout/drag.ts`). Motion never delays input, ends at once when a finger touches the screen, and is off when the system asks for reduced motion.

**Chart zoom** (1.0.8): every time chart has a small Move button in the row under its plot (with Lin / Log where the page offers it). It applies only to that chart and is off whenever the chart loads, so a finger or the mouse shows the values of a day as before. While it is on, one finger or a mouse drag moves the chart sideways, two fingers pinch to zoom, the wheel zooms at the pointer, and a double tap or double click resets; a mostly vertical swipe still scrolls the page, and the readout names the days in view. The selected range is the outer limit and never changes: only the uPlot x scale moves (at most once per frame), the value axis follows the part in view, the trade marks are regrouped, and the narrowest view is three days. The zoom stays when Move is turned off again (to read values in the zoomed part) and when Lin / Log or privacy mode redraws the chart; another range or new data resets zoom and Move. "Reset zoom" is shown only while zoomed. Code: `web/src/components/charts/zoom.ts`, `ChartFrame.tsx`.

| Screen | Content |
| --- | --- |
| **Login** | Password field, error message, nothing else. |
| **Overview** | Net worth, change today and in range (CHF, % = money-weighted percent of the range, 2.5). Line chart: net worth over time with net invested as second line (gap = real gain); under it the range pills, each with its gain. Rows: every coin with its share, value and 24h change (or every source). Figures: net invested, total P/L (CHF, % = money-weighted over all time), unrealized P/L, realized P/L (of sales), income and the fees lost outside of trades, which add up to the total P/L. Warnings line: failed syncs (Retry), unpriced assets, reconciliation drift. |
| **Investments** | What coins, funds and shares gained in the range, with the calculation behind it: value + dividends − paid in. Line chart: value, with paid in as second line; range pills with their percentage. Rows: every holding with its all-time gain. Bar rows (diverging green/red): gain per year. Money at a bank does not count. |
| **Money** | What is left over from a month at the banks: every franc that came in (income, interest, money back from investments) minus every franc that went out (spent, invested, bank fees), so together they are the change of the balances. Only moves between own bank accounts do not count. Bars: in and out per month; a tap selects a month. Bar rows: where it went, by category and invested. Accounts with their balance. |
| **Asset detail** | What it gained and the calculation behind it, as on Investments. Chart: price over the whole range, even before the first entry (All: every stored price, from 2017 at most; a custom range may start there too), with a line for the avg buy price (from the first entry) and buy/sell markers. Figures: holdings, price with its change, avg buy price, fees, staking. A fund or share: its purchases and savings plan. A currency: its quantity over time, its accounts and the interest per year. Link to all entries of this asset. |
| **Account** | Balance over time, in and out per month, interest, fees, whether it matches what the source reports, and its bookings. |
| **Transactions** | Filterable table (source, account, asset, kind, date range, text). Actions: change kind, set CHF value, ignore. Review list of ambiguous transfer candidates: confirm, reject, or pair manually. CSV export. Entries can be added (manual entries are marked "Manual", imported ones "Imported"), changed or deleted. |
| **Sources** | Table of sources: status, last sync, last error, backfill progress, entries count. Add/edit source (form from `configFields`; secret fields write-only). Buttons: test, sync now, delete. OneKey: manage xpubs and addresses per chain. |
| **Reconciliation** | Table per account and asset: computed balance, reported balance, difference, flag. |
| **Settings** | Appearance, asset mappings (unpriced assets → CoinGecko id), hidden assets, sync intervals, backup status, about/attribution. |

---

## 6. Repo layout

| Folder | What |
| --- | --- |
| `shared/src` | types, the table of all `/api` routes, rules used by both sides |
| `server/src/connectors` | one folder per source, each with a README |
| `server/src/engine`, `sync`, `prices` | from bookings to daily numbers |
| `server/src/api/routes` | the responses for the pages |
| `server/src/auth`, `secrets`, `http`, `backup`, `updates` | login, encryption, outgoing calls, backups, newer versions |
| `server/src/plan`, `bank`, `tax`, `ai` | the pages Plan, Money and Taxes, and the optional AI |
| `server/src/demo` | the demo data, also the source of the responses the web tests use |
| `web/src/pages`, `components`, `styles` | the web app; colors, sizes and radii only from `styles/tokens.css` |
| `web/android` | the Android app: a shell around the web app with a widget, notifications, downloads and its own updates |
| `docker`, `compose.yml` | image and ways to run it |

Tests sit next to the code as `*.test.ts`; fixtures in `__fixtures__/`.

## 7. Conventions

- `shared/` is source only (`exports: ./src/index.ts`); server and web import `@wealthview/shared`. The server is bundled with esbuild (`server/build.mjs`); npm dependencies stay external.
- **Route table**: `API_ROUTES` in `shared/src/api.ts` lists every `/api` route with method, path and public flag. `ApiTypes` holds params/query/body/response. Server routes use `defineRoute(app, name, handler)` (`server/src/api/define.ts`), the web uses `apiRequest(name, input)` / `useApi(name, input)`. `server.test.ts` checks that every route in the table is registered; `api/routes/routes.test.ts` calls every data route. Only `health`, `login`, `loginCode` and `setup` are public.
- **Every non-GET request carries a JSON body** with `content-type: application/json` (`{}` when the route takes none, typed `EmptyBody`), so the server rejects any other POST/PUT/DELETE. The web client does this.
- CoinGecko key: `config.coingeckoKeyFile` (`WV_COINGECKO_KEY_FILE`, a Docker secret file like the master key; optional). The server reads the key from it; the container mounts the secret. Demo mode needs no key.
- `SyncContext.deployment.esploraUrl` carries `WV_ESPLORA_URL` to connectors (the server fills it from `config.esploraUrl`; null = public default).
- Percent values in DTOs are fractions (`0.05` = 5 %). `null` means "not available".
- Query values arrive as strings on the server (`offset`, `limit` must be parsed).
- Analytics DTOs default to range `ALL`; the mocks are range `ALL`.
- **Group ids**: `rawToEntry()` in `shared/src/connector.ts` stores `group_id = <accountId>:<raw groupId>`, so groups of different accounts never merge. Seed and sync runner both use it.
- **Upserts** of entries must use `INSERT ... ON CONFLICT (account_id, external_id) DO UPDATE` and keep the id. `INSERT OR REPLACE` would delete the row and cascade-delete its override and transfer links.
- **Assets referenced by entries and snapshots must exist** (foreign key). Connectors send the metadata of new assets in `EntryPage.assets` and `RawBalance.assetInfo` (`RawAsset`, incl. a `hidden` hint for spam tokens); the runner inserts missing assets before storing entries or snapshots and never overwrites user settings. These fields are additions to the plan's interface.
- `TransferReviewResponse.oversold` lists accounts that disposed of more than they held (DESIGN.md 2.5: they also show up in the transfer review), from `EngineMeta.oversold` (incl. `firstEntryId`, the entry that first went below zero). The demo story has none.
- `daily_flow` has one row per entry and flow kind (`entry_id`, `quantity`), so Cash flows can list individual flows; daily totals are sums. `value` is null when the asset had no price that day. `TransactionRow.transfer.otherEntryIds` is a list (a batched withdrawal can pay several deposits).
- `engine/index.ts` also fixes the range statistics the server writes and the server calls: `dailyReturns`, `rangeReturn`, `drawdownSeries`, `volatility`, `xirr`. Positions are dense: one row per day while the end-of-day quantity is not zero, none for zero.
- Stablecoins: `STABLECOIN_IDS` in `shared/src/model.ts` (risk screen). `isDisplayCurrency()` and `DISPLAY_CURRENCY_SETTING` live in `shared` too.
- `defineRoute(app, name, handler, options)` passes any Fastify route option (schema, hooks, config).
- `balance_snapshot` has an `aligned` column (from `RawBalance.aligned`) so reconciliation can show "not available".
- `realized_event` has an `account_id` column (asset detail shows the account of each disposal).
- Migration `0001` creates the transit source and account (fixed ids `transit`) and the assets `CHF` and `USD`.
- `engine/index.ts` input has two fields beyond the plan's list: `currency` and `today` (pure function, no clock). `EngineEntry` = `Entry` + `chfValueOverride` (overrides applied, ignored entries removed by the caller). `EngineMeta` adds `incompleteDays` (needed for the identity check) to the plan's list.
- `ConfigField` supports `text`, `textarea`, `number`, `select`, `multiselect`, `checkbox` and `list` (with `itemFields`). OneKey uses lists for xpubs and EVM addresses; the fields in the connector stubs are suggestions the connector packages may change.
- `RateLimitedHttp` (`server/src/http/`): `configure(bucket, limit)` sets a token bucket per host or per named bucket (setting the same limit again keeps its state), `request(url, { bucket, cost })` charges it. Kraken: one bucket with cost 4 for history calls. Revolut X: two named buckets on one host, `retryAfterUnit: 'milliseconds'`. Unconfigured buckets get 1 request/s. **Signed calls** pass `prepare()`, called before every attempt, so each retry gets a fresh nonce or timestamp; such calls never follow redirects. `maxRetries: 0` turns retrying off for one call (e.g. when the connector handles Kraken's HTTP 200 error payloads itself). A 429 with Retry-After pauses the whole host (at most 5 minutes); a longer Retry-After is not waited for; instead, the 429 is returned to the caller. A 303 redirect continues with GET and no body. Only allowlisted hosts: the public APIs (`DEFAULT_ALLOWED_HOSTS` in `config.ts`) over https only, self-hosted hosts from `WV_ESPLORA_URL` and `WV_EXTRA_HOSTS` also over http. Same-host redirects are followed (max 3, each hop is charged); redirects to other hosts are refused.
- Secrets: `sealSecrets()` / `openSecrets()` store all secret fields of a source as one JSON blob in `source.secret_enc`, each value AES-256-GCM with AAD `sourceId + NUL + field`, blob `[version][iv][tag][ciphertext]`.
- Logger: `createConsoleLogger(secrets)` in `server/src/server.ts` (JSON lines; every string is redacted before JSON encoding, so multiline keys such as PEM are caught too; Error objects keep name and message). The server builds each sync's `ctx.log` with `createConsoleLogger(() => decryptedSecretValues)`; the app logger in `main.ts` only redacts URL keys. `redact()` / `redactUrl()` in `server/src/secrets/redact.ts`.
- Ids: `newId()` in `shared/src/ids.ts` (ULID). The demo uses a seeded random source for deterministic ids.
