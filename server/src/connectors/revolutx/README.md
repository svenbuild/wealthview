# Revolut X connector (WP3)

Read-only REST client for Revolut X (`https://revx.revolut.com/api`), DESIGN.md 3.2. One exchange account `main`.

| File | What it does |
| --- | --- |
| `sign.ts` | Ed25519 signature |
| `client.ts` | Signed GET calls, two rate budgets (history, detail) |
| `mapping.ts` | Transaction details to `RawEntry` rows, tx hash normalization |
| `entries.ts` | 30-day window walker, cursor, checkpoint, pending re-check |
| `index.ts` | The connector (`test`, `listAccounts`, `fetchBalances`, `fetchEntries`) |
| `fakeApi.ts` | Test helper: in-memory API that verifies every signature |

## Sources used (checked 2026-11-21)

- Official OpenAPI spec: `https://developer.revolut.com/docs/api/revolut-x-crypto-exchange.yml` (version 1.0.0).
- Official repo `revolut-engineering/revolut-x-api` (Node client `api/src/auth/signer.ts`, `api/src/http/request.ts`).
- The guide page "Authenticate requests" refuses automated clients (HTTP 403) and could not be read.

## Signing

Message = `timestamp + METHOD + path from /api + query + body` (every call here is a GET without a body), signed with Ed25519, base64. Headers
`X-Revx-API-Key`, `X-Revx-Timestamp` (Unix ms), `X-Revx-Signature`. Every retry is signed again with a fresh timestamp.

The query is signed exactly as sent (URL-encoded by `URLSearchParams`), **without** the leading `?`. This matches the
spec's LLM reference and the official Node client, which also signs the encoded query string it sends. The official
Python example signs a raw comma (`order_states=new,partially_filled`); the connector never sends values with commas,
so both forms are the same for every call it makes (`start_date`, `end_date`, `cursor`).

## Manual gate (passed)

One live call with query parameters had to confirm the signing string:

```
GET /api/1.0/transactions?start_date=<now - 1 day>&end_date=<now>
```

Result: passed. A live sync read every window with `start_date`/`end_date`/`cursor` signed without the `?`, with no 401.

## What the API really answers

- Signing with a query works as built (manual gate above).
- **Fees and amounts** (VERIFY 3): a leg `amount` is the real balance change of that leg. A `send` shows the fee on the source leg, and the source amount is the destination amount plus the fee (what leaves Revolut X; the destination is what the external wallet receives). A `buy` with a fee shows it on the destination leg, whose amount is the coins credited. A `sell` shows it on the source leg, whose amount is the whole debit. Balances reconcile with a difference of exactly 0 that way.
- **Account types** (VERIFY 6): `revolut_x`, `revolut` (the funding leg of a buy and the payout of a sale) and `external_crypto` (sends to an outside wallet). The TS client's names are right.
- **Network names** (VERIFY 5): `BITCOIN` is right. Two sends can share one transaction hash (one transaction with two outputs).
- **Last page** (VERIFY 11): handled as built (the sync finished without an error).

## Open items

1. **Signing string with a query**: done, see above.
2. **What `start_date` / `end_date` filter on** (creation or processing time). Not documented. The connector works
   for both: ids of not-yet-final transactions are kept in the cursor, carried into the checkpoint at `windowDone`, and
   re-checked through their details on every sync (dropped when cancelled, failed, reverted or unknown to the API).
3. **Does a leg `amount` include the fee?** The spec calls leg amounts "net" and its details example shows a USD 1,001
   debit with a USD 1 fee (and a 0.5001 BTC send with a 0.0001 fee). The connector treats `amount` as the real balance
   change of that leg: the booked leg in `fee_currency` becomes `net + fee`, plus a `fee` leg of `-fee` (a receive fee
   shown on the source leg lands on the received leg). The list example shows the same buy with a source of 1000.00, so
   "details = list + fee" also fits the buy; the two readings differ only for a fee on a destination leg (a sell: a real
   credit of 499 with a fee of 1 reported as 500 would be booked 1 too high). The connector logs
   `Revolut X list and detail amounts differ` whenever list and details disagree, except for a source leg that differs
   by exactly its fee (the shape of the spec's examples), so the first live sync settles it; reconciliation shows a
   drift too.
4. **How far back history goes** and whether `end_date` is inclusive. Backfill starts 2024-01-01; windows touch at their
   bounds (a transaction exactly on a bound may be listed twice and is skipped the second time through `isKnown`).
5. **Network names** for tx hashes. Only `BITCOIN` is documented; EVM names (`ETHEREUM`, `ARBITRUM`, `BASE`, ...) are
   guesses in `mapping.ts`. Unknown networks get no hash (transfer matching then uses amount and time).
6. **Account types**: the spec says `revolut`, `revolut_x`, `external_bank_account`, `external_crypto_wallet`; the
   official TS client says `external_fiat`, `external_crypto`. Only `revolut_x` counts as inside Revolut X, so both work.
7. **Maximum `limit`** of `/transactions`: the spec says 1900 (also the default); the connector does not send `limit`.
8. **Completed transactions never change.** A booked transaction listed later as `reverted` is only logged
   (`Revolut X transaction changed after it was booked`); nothing is reversed.
9. **Pending sends and the balance**: if `total` already excludes a pending send, reconciliation shows a short drift
   until it completes (balances are reported as aligned).
10. **Token cost per history call**: the connector charges `ceil(range / 1 day)`. If Revolut X counts every calendar day
    the range touches, a window not starting at midnight costs 31; the worst case is then about 951 tokens per minute,
    still below 1000.
11. **Last page**: is `metadata.next_cursor` an empty string or missing on the last page? The spec makes it optional;
    the connector treats both as the end of the window (`metadata` must be an object; a `next_cursor` of `null` or any other non-string fails the sync).

## Rate limits

Revolut X allows 1000 tokens per minute and 100 per second per key; `/transactions` costs 1 token per day in the
range, details and balances 1 token. Budgets: history 30 tokens burst + 10/s (20 full windows per minute), details
1 burst + 5/s. Worst case in any minute: 630 + 301 = 931 tokens. A 429 honors `Retry-After` in milliseconds.

## Failure handling

A malformed list or detail answer (missing `data`, `metadata`, `id`, `status` or `type`, details of another
id), a cursor seen before in the same window, or a buy/sell without both legs fails the sync (nothing is stored, the
next sync retries). A transaction the list shows as completed but whose details are not completed yet stays pending.
A pending id the details endpoint answers with 404 is dropped with a warning; any other error fails the sync.
Several warnings help settle the VERIFY items on the first live sync: list and detail amounts or statuses differ (a
source leg differing by exactly its fee is expected), a booked transaction turned non-completed, a completed
transaction produced no entries, a fee on both legs. Asset metadata of
new assets: fiat 2 decimals, a small table for common coins, else 8; the name is the symbol.
