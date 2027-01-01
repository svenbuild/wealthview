# Engine (WP6)

Pure functions with no database and no clock. `recompute()` replays every entry once per display currency (DESIGN.md 2.2
and 2.5). Files:

| File | What it does |
| --- | --- |
| `index.ts` | Contract types, `recompute()`, re-exports the range statistics. |
| `replay.ts` | Builds the steps, books them, writes positions, realized events, flows and meta. |
| `costBasis.ts` | `Ledger`: per-account quantities (exact decimals), one moving-average pool per asset. |
| `transfers.ts` | Transfer matcher: confirmed links, hash match, amount match, review list. |
| `prices.ts` | Price lookup with gap filling; `today` uses the latest price. |
| `returns.ts` | Modified Dietz, range return. |
| `lists.ts` | `groupBy` and an exact string comparison. |
| `positions.ts` | The daily positions in packed form (no object per row). |

A run keeps a checkpoint every 32 days and for the most recent days (`ReplayState`). Given the result of the previous
run, `recompute()` compares the steps and prices of both, starts at the last checkpoint before the first difference and
reuses the days before it. The result is identical to that of a full run (`resume.test.ts`).

## Decisions where the plan left room

- **`chfValueOverride`**: in a trade group the first override of any leg is the group value X; for any other entry
  only its own override counts. WP7 should put the override only on the entry the user edited.
- **Trade group** = a group with trade legs on both sides. A group with trade legs on one side only books them as
  adjustments (external flows at market value, which keeps the P/L identity) and marks the assets and the day
  incomplete. Its fee legs remain `fee_trade`.
- **Netting in a trade group**: principal legs of the same account and asset are netted first (a DEX refund of the sold
  coin only reduces what leaves). If netting leaves only one side, what leaves counts as lost (proceeds 0, and the fees
  too) and what arrives counts as free (it carries the fees).
- **Trade value X**: override, quoteChf, a side with a fiat leg (received side first), given side, received side, as in
  DESIGN.md 2.5, each used only if the whole side is priced; if neither side is, only the priced fiat legs of the
  received side are used.
- **Splitting a side** across several legs: by share of market value; when only some legs are priced, the priced legs
  get their market value and the unpriced legs share the rest.
- **Unvalued trade** (no X): what leaves is booked at exactly the cost it takes from the pool, so no P/L is realized,
  and what arrives takes over that cost plus the fees. The assets and the day are marked incomplete.
- **Distorted return days** are added to `invalidReturnDays`, because V (priced holdings only) moves without a matching
  flow. They are: priced value traded into an unpriced asset, an unpriced asset with a cost or an unknown basis (it was
  deposited without a value, or came from an oversold sender or an unvalued swap of such an asset; the mark is cleared
  once the whole holding is gone) traded into priced value, an unvalued trade, a deposit or withdrawal of an unpriced
  asset that has an exact value, an oversold sale or withdrawal (not a fee; valued by its proceeds when unpriced), coins
  of unknown origin from an oversold transfer sender, and an asset that was held without a price the day before and has
  one now. Amounts below one cent (rounding dust) are ignored. An unpriced airdrop (income, cost 0) sold for a priced
  coin is a real gain and stays valid.
- **Legs whose sign does not fit their kind** (negative income, positive fee, negative deposit, ...) are booked as
  adjustments. `transfer_in`/`transfer_out` set by the user are matched like deposit/withdrawal; if unmatched, they are
  external flows.
- **Fee kinds**: fee legs of groups with trade legs are `fee_trade`; other fee legs are `fee_network` on wallet
  accounts, otherwise `fee_withdrawal`; a transfer leftover within the tolerance is `fee_network`.
- **Leftovers** follow the same rule for confirmed links as for hash and amount matches: within max(reported fee, 0.5 %
  of out) they are a network fee, above it an external withdrawal.
- **Oversold sender of a matched transfer**: the part it could not send still arrives, at cost 0 and without a flow
  (like the excess of an oversold sale); the sender is reported as oversold. **More received than sent** on a confirmed
  pair: the excess is an external deposit.
- **Review list**: an amount-match tie (all pairs at the same distance connected through shared entries), a withdrawal
  whose hash deposits could also belong to another withdrawal with the same hash (a withdrawal smaller than a deposit
  cannot have paid it alone and does not compete), hash deposits that add up to more than the withdrawal, a hash group
  of withdrawals with one rejected pair, and an amount group (no hash). The entries involved are not auto-matched to
  anything else until the user decides.
- **Several withdrawals to one deposit** (a group): two or more withdrawals from one account, all of them needed
  (without the smallest, the others do not cover the deposit; the same rule applies to stored links and the API), whose
  sum covers the deposit within the leftover rule. At most 12 candidates per account that could reach the deposit are
  searched, in sets of any size (with more candidates, nothing is guessed, unless every one of them was rejected for
  this deposit; for a hash group, every withdrawal becomes a question to the user).
  - Hash groups: another same-hash deposit holds back a withdrawal only if that withdrawal is itself a possible payer of
    it (alone, or as a member of a fitting set). Sets are first searched for among the pairs the user did not reject. A
    set is linked only if it is the only set among all free withdrawals of the hash (`freeGroups`) and no other
    withdrawal could have paid the deposit alone; if one could have, the user is asked about both the group and that
    single withdrawal. If several sets fit, the user is asked about every possible payer. If only a set with a rejected
    pair fits, the user is asked about that set. An open question pulls in the possible payers (alone or as a member of
    a fitting set) of every deposit that one of its withdrawals could have paid, until nothing new is added, so no
    possible payer of an open deposit is linked elsewhere in the meantime. The loop repeats until nothing changes, so
    the order of the deposits does not affect the result.
  - Stored group links count only while all their pairs are valid (one ignored withdrawal holds back the whole group).
  - Each withdrawal is its own matched transfer with a share of the deposit (`received`): the earlier ones cover their
    full amount and the last one the rest, so the group's leftover (a fee within max(sum of reported fees, 0.5 % of the
    sum)) is booked once, on the last withdrawal. A deposit may therefore be moved in several transfer-in steps; each
    withdrawal's cost moves with its own quantity (one pool per asset).
- **Internal residual** of a group with a single leg of that asset uses the leg's exact value, if any.
- **Same-time order**: among outflows at the same time, a step that takes from an account and asset that a same-time
  transfer pays into runs after that transfer (A -> B and B -> C in one block).
- **Realized events** carry the time of their booking step (a trade group at its earliest leg), so they land on the
  same day as the position change.
- **Entries after `today`** are ignored. Entries of `today` and positions of `today` use the latest price. The caller
  passes whichever is newer, the latest quote or the daily close (`latestInCurrency()` does this).
- **`incompleteDays` and `invalidReturnDays` are separate**: `invalidReturnDays` is computed with unpriced holdings left
  out of V. The API passes the priced value of every day and marks only `invalidReturnDays` as invalid, so briefly
  holding an unpriced asset never blanks a range. `dailyReturns()` still treats a `null` value as an invalid day.
- **Statistics**: an invalid day (`r = null`) is left out: `rangeReturn` chains the valid days (`null` without any).
- **Zero start** (lead decision, DESIGN.md 2.5): a day with V(d-1) = 0, F = 0 and V(d) > 0 (the first entry is income, a
  reward after everything was withdrawn) is a 0 % day.

## Known limits (rare, visible as oversold)

- Funding order at the same time is resolved only among outflow steps. A trade, or a deposit booked early through the 1
  h hash skew, that spends coins brought in by a same-time transfer can still run first; a same-block round trip A -> B
  -> A is a cycle and falls back to entry id order. Both show up as oversold.
- A leftover network fee that is itself oversold still marks its day as invalid, although V is not distorted.
- A deposit that several withdrawals paid together arrives in shares at the time of each withdrawal (or its own time, if
  later). If the receiving wallet spends it between those times (clock skew between sources), the spend runs before the
  last share and shows up as oversold, just like a single transfer whose deposit is dated before it.
- Step 2b decides which single withdrawals it links before linking any, so a set that can only be ruled out by such a
  link (one of its members was rejected for this deposit and is linked to another one in the same step) still holds back
  the single link: this causes an extra question, never a wrong link.
- A confirmed group whose withdrawals fall on both sides of midnight, while the later one is dated after the server's
  today (a source clock ahead), is replayed that day without the later one: its share counts as an external deposit
  until the next day's recompute.
