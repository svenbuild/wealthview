# Engine (WP6)

Pure functions, no database, no clock. `recompute()` replays every entry once per display currency
(DESIGN.md 2.2 and 2.5). Files:

| File | What it does |
| --- | --- |
| `index.ts` | Contract types, `recompute()`, re-exports the range statistics. |
| `replay.ts` | Builds the steps, books them, writes positions, realized events, flows and meta. |
| `costBasis.ts` | `Ledger`: per-account quantities (exact decimals), one moving-average pool per asset. |
| `transfers.ts` | Transfer matcher: confirmed links, hash match, amount match, review list. |
| `prices.ts` | Price lookup with gap filling; `today` uses the latest price. |
| `returns.ts` | Modified Dietz, range return. |
| `lists.ts` | `groupBy` and an exact string compare. |
| `positions.ts` | The daily positions packed (no object per row). |

A run keeps a checkpoint every 32 days and for the last days (`ReplayState`). Given the result of the run before,
`recompute()` compares the steps and prices of both, starts at the last checkpoint before the first difference and
takes over the days before it. The result is the same as a full run's (`resume.test.ts`).

## Decisions where the plan left room

- **`chfValueOverride`**: in a trade group the first override of any leg is the group value X; for any other entry
  only its own override counts. WP7 should put the override only on the entry the user edited.
- **Trade group** = a group with trade legs on both sides. A group with trade legs on one side only books them as
  adjustments (external flows at market value, which keeps the P/L identity) and marks the assets and the day
  incomplete. Its fee legs stay `fee_trade`.
- **Netting in a trade group**: principal legs of the same account and asset are netted first (a DEX refund of the
  sold coin only reduces what leaves). If netting leaves one side only, what leaves is lost (proceeds 0, fees too)
  and what arrives is free (it carries the fees).
- **Trade value X**: override, quoteChf, a side with a fiat leg (received first), given side, received side, as in
  DESIGN.md 2.5, each only when the whole side is priced; if no side is, the priced fiat legs of the received side alone.
- **Splitting a side** across several legs: by market value share; when only some legs are priced, the priced legs
  get their market value and the unpriced legs share the rest.
- **Unvalued trade** (no X): what leaves goes at exactly the cost it takes from the pool, so no P/L is realized, and
  what arrives takes over that cost plus the fees. The assets and the day are incomplete.
- **Distorted return days** are added to `invalidReturnDays`, because V (priced holdings only) moves without a
  matching flow: priced value traded into an unpriced asset, an unpriced asset with a cost or an unknown basis (it
  was deposited without a value, came from an oversold sender or from an unvalued swap of such an asset; the mark
  is cleared when the whole holding is gone) traded into priced value, an unvalued trade, a deposit or withdrawal of an
  unpriced asset that has an exact value, an oversold sale or withdrawal (not a fee; valued by its proceeds when
  unpriced), coins of unknown origin from an oversold transfer sender, and an asset held without a price the day
  before that has one now. Amounts below one cent (rounding dust) are ignored. An unpriced airdrop (income, cost 0)
  sold for a priced coin is a real gain and stays valid.
- **Legs whose sign does not fit their kind** (negative income, positive fee, negative deposit, ...) are booked as
  adjustments. `transfer_in`/`transfer_out` set by the user match like deposit/withdrawal; unmatched they are
  external flows.
- **Fee kinds**: fee legs of groups with trade legs `fee_trade`; other fee legs `fee_network` on wallet accounts,
  else `fee_withdrawal`; a transfer leftover within the tolerance `fee_network`.
- **Leftovers** follow the same rule for confirmed links as for hash and amount matches: within
  max(reported fee, 0.5 % of out) a network fee, above it an external withdrawal.
- **Oversold sender of a matched transfer**: the part it could not send still arrives, at cost 0 and without a flow
  (like the excess of an oversold sale); the sender is reported oversold. **More received than sent** on a confirmed
  pair: the extra is an external deposit.
- **Review list**: an amount-match tie (all pairs at the same distance connected through shared entries), a
  withdrawal whose hash deposits another withdrawal with the same hash could also take (a withdrawal smaller than a
  deposit cannot take it alone and does not compete), hash deposits summing to more than the withdrawal, a hash group
  of withdrawals with one rejected pair, and an amount group (no hash). The entries involved are not auto-matched to
  anything else until the user decides.
- **Several withdrawals to one deposit** (a group): withdrawals of one account, two or more, every one needed
  (without the smallest the others do not cover the deposit; the same rule holds for stored links and the API),
  their sum covering the deposit within the leftover rule. At most 12 candidates of an account that could reach the
  deposit are searched, sets of any size (more candidates: nothing is guessed, unless every one of them was rejected
  for this deposit; for a hash group every withdrawal asks).
  - Hash groups: another same-hash deposit holds back a withdrawal only if that withdrawal is itself a possible payer
    of it (alone, or as a member of a fitting set). Sets are looked for among the pairs the user did not
    reject first. A set is linked only if it is the one set among all free withdrawals of the hash (`freeGroups`) and
    no other withdrawal could have paid the deposit alone; then the group and that single withdrawal are asked. If
    several sets fit, every possible payer asks. If only a set with a rejected pair fits, it is asked. An open
    question pulls in the possible payers (alone or as a member of a fitting set) of every deposit one of its
    withdrawals could have paid, until nothing new comes in, so no possible payer of an open deposit is linked
    elsewhere meanwhile. The loop repeats until nothing changes, so the order of the deposits does not decide.
  - Stored group links count only while all their pairs are valid (one ignored withdrawal holds back the whole group).
  - Each withdrawal is its own matched transfer with a share of the deposit (`received`): the earlier ones in full,
    the last one the rest, so the group's leftover (a fee within max(sum of reported fees, 0.5 % of the sum)) is
    booked once, on the last withdrawal. A deposit may thus be moved in several transfer-in steps; each withdrawal's
    cost goes with its own quantity (one pool per asset).
- **Internal residual** of a group with a single leg of that asset uses the leg's exact value, if any.
- **Same-time order**: among outflows at one time, a step that takes from an account and asset a same-time transfer
  pays into runs after that transfer (A -> B and B -> C in one block).
- **Realized events** carry the time of their booking step (a trade group at its earliest leg), so they land on the
  same day as the position change.
- **Entries after `today`** are ignored. Entries of `today` and positions of `today` use the latest price. The caller
  passes the newer of latest quote and daily close (`latestInCurrency()` does this).
- **`incompleteDays` and `invalidReturnDays` are separate**: `invalidReturnDays` is computed with unpriced holdings
  left out of V. The API passes the priced value of every day and marks only `invalidReturnDays` invalid, so a short
  unpriced holding never blanks a range. `dailyReturns()` still treats a `null` value as an invalid day.
- **Statistics**: an invalid day (`r = null`) is left out: `rangeReturn` chains the valid days (`null` without any).
- **Zero start** (lead decision, DESIGN.md 2.5): a day with V(d-1) = 0, F = 0 and V(d) > 0 (the first entry is income, a
  reward after everything was withdrawn) is a 0 % day.

## Known limits (rare, visible as oversold)

- Funding order at one time is resolved among outflow steps only. A trade, or a deposit booked early through the
  1 h hash skew, that spends coins a same-time transfer brings in can still run first; a same-block round trip
  A -> B -> A is a cycle and falls back to entry id order. Both show up as oversold.
- A leftover network fee that is itself oversold still marks its day invalid, although V is not distorted.
- A deposit that several withdrawals paid together arrives in shares at the time of each withdrawal (or its own time,
  if later). If the receiving wallet spends it between those times (clock skew between sources), the spend runs
  before the last share and shows up as oversold, as for a single transfer whose deposit is dated before it.
- Step 2b decides which single withdrawals it links before linking any, so a set that can only be ruled out by such a
  link (its member was rejected for this deposit and is linked to another one in the same step) still holds the
  single link back: an extra question, never a wrong link.
- A confirmed group whose withdrawals fall on both sides of midnight, while the later one is dated after the server's
  today (a source clock ahead), is replayed that day without the later one: its share counts as a deposit from
  outside until the next day's recompute.
