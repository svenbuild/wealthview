# Hardware wallet connector

Public data only: xpubs and EVM addresses. Anything that looks like a seed phrase or private key is rejected
(`secrets.ts`, checked over the whole config; also Solana secret keys and keypair arrays, XRP Ledger secrets
`s...` and Cardano signing keys `..._sk1` / `..._xsk1` / `xprv1`).

The source kind is `onekey` (`brands.ts`: its name and the help texts of the form). Its account ids and checkpoint format
are the same as in 1.0.9, so a stored source keeps syncing without a migration. An `xpub` can stand for any address type,
so the user picks the type.

- **Accounts**: `btc:<scriptType>:<xpub>` per Bitcoin wallet, `evm:<chainId>:<address>` per address and chain. A wallet is
  read by only one source (otherwise its data would count twice): saving a OneKey source is refused if another source
  already stores the same key (the decoded key with its address type, so the xpub, ypub and zpub forms count as one) or
  the same address on the same chain (compared in lower case), and a sync never adds such an account (`accountIdentity`,
  `sync/duplicates.ts`). For sources that held the same wallet before this check existed: before each recompute, the
  account of the older source is kept and the other one is marked as its duplicate (`account.duplicate_of`): its entries
  and balances are left out, nothing is deleted, and its source shows a note saying to remove it.
- **Checkpoint**: `{ time, heights, btc }`, the last block per account whose entries have all been emitted, and per
  Bitcoin wallet the number of stored confirmed txs for each used address. While a window runs, the cursor holds the
  same data plus `scanned` (last block read), so a resume continues exactly there, even inside the EVM re-read. A
  wallet's counts change only with its last page. Pages never split a block, so tx groups are always complete. A
  checkpoint from 1.0.8 or older has no `btc`: the first run reads every used address once and sends the same ids again.
- **Bitcoin hosts** (`btc/esplora.ts`): mempool.space, then blockstream.info, 1 request every 3 s each. After a refusal
  (429, 5xx, no response), that host is left alone for at least 60 s and the other one takes over; after 3 refusals the
  run stops with `RetryLaterError` ("The Bitcoin data service is rate-limiting requests.") and the scheduler waits at
  least 30 min. The Sources page shows this as "Waiting for the data service", not as a failure.
- **Finality**: BTC 6 confirmations; EVM at least 64 and about 15 minutes per chain (`evm/chains.ts`), so the
  explorer has indexed a block before the checkpoint passes it (confirmations = tip − block + 1).
- **Chains**: Etherscan V2 free (Ethereum, Arbitrum, Polygon, Linea), Blockscout universal API (OP, Base, Gnosis). BNB
  Chain has no free provider (checked 2026-11-21), so it is not offered.
- **Keys**: secret fields `etherscanApiKey`, `blockscoutApiKey` (each required for its chains; free, except that Base
  needs a key from a paid Blockscout plan, docs.blockscout.com, checked 2026-12-25). A free key gets HTTP 402 for Base;
  the source then tells the user to use a paid key or to remove Base. No free service was found: Etherscan also requires
  a paid plan, and base.blockscout.com answers apps with a bot check.
- **Day budget** (`evm/explorer.ts`): free quotas per day (official rate-limit docs, 2026-11-23): Etherscan 100,000
  calls (blocked once reached since 2026-11-03), Blockscout 100,000 credits at 20 credits per call (reset 00:00 UTC).
  Etherscan does not state a reset time, so the server limits itself to 40 % per UTC day and host, for all sources
  together: Etherscan 40,000 calls, Blockscout 40,000 credits (2,000 calls). Every attempt the HTTP layer sends counts,
  including retries (`prepare`). Once the budget is used up, the run stops with `RetryLaterError` until 00:00 UTC
  ("Today's share of the free Etherscan quota is used up; the sync goes on tomorrow."). The count is kept in memory (a
  restart resets it). Wallet sources sync at most once an hour (`minSyncIntervalMin`, which also applies to intervals
  stored earlier).
- **Token ids**: known contracts map to `USDC`, `USDT`, `DAI` (`evm/chains.ts`); others are `EVM:<chainId>:<contract>`. Unknown
  tokens with Etherscan `statusRep = 2` or without valid decimals are sent with `hidden: true` and get no balance calls. So are
  scam tokens (`looksLikeSpam`): a symbol with look-alike letters from other scripts or with spaces ("РOL" with a Cyrillic Р), a
  web address or "claim", "visit", "airdrop" in the name or symbol, or the symbol of the chain's coin, its wrapped coin, USDC,
  USDT or DAI on a different contract. Their Transfer events are often fake, which is why their balance and entries differed.
  Their balance is still read (a token that an earlier version stored as visible keeps its row; an omitted balance would be stored
  as 0), and the Reconciliation page leaves out hidden assets (`sync/reconcile.ts`).
- **Late indexing**: every EVM window first re-reads about one day of blocks below the checkpoint (`rereadBlocks`), so a
  row that an explorer indexed late still arrives; stable ids make the re-read harmless.

## Not yet checked with real data

1. Blockscout universal API: response envelope of `txlist`, `txlistinternal`, `tokentx` (assumed Etherscan-style
   `{status, message, result}`, "no records" = empty list with a "No ... found" message), and the internal tx id
   fields (`hash` + `traceId`, or the older `transactionHash` + `index`; both are read). Blockscout's `tokentx`
   may carry `logIndex`; it is not used (ids use the counter rule of DESIGN.md 3.3).
2. Blockscout JSON-RPC `POST /{chainId}/json-rpc` `eth_getTransactionReceipt` on OP and Base: does it return `l1Fee`? If
   not, the sync logs a warning and books only the L2 gas.
3. Blockscout key format (expected `proapi_...`): a key that consists of 64 hex characters, either alone or after any
   separator other than `_` or `-`, would be refused as a possible private key (`proapi_<hex>` is accepted).
4. Whether Etherscan `txlist.gasPrice` is the effective gas price of EIP-1559 txs (fee = `gasUsed × gasPrice`).
5. Etherscan's exact error text for "no records" and rate limits (handled: empty list with "No ... found" = no records, any text with
   "rate limit" is retried 5 times with backoff).
6. Whether a real OneKey xpub of each address type gives the same addresses as the OneKey app.
7. Gnosis: xDAI bridged in from Ethereum is minted by the block-reward contract and probably appears in neither
   `txlist` nor `txlistinternal`; reconciliation would show the drift.
8. OP and Base: ETH bridged in through `OptimismPortal.depositTransaction` shows on L2 as a tx `from = to = address`
   with a `mint` amount; it nets to 0 and is not booked (reconciliation would show the drift).
9. Wrapping: WETH-style contracts emit `Deposit`/`Withdrawal`, no `Transfer`, so `tokentx` may not list a direct wrap.
   Each chain defines its wrapped native coin (`evm/chains.ts` `wrapped`: WETH on Ethereum, Arbitrum, Linea, OP, Base;
   WPOL; WXDAI): when native coin is sent to it, the wrapped token received is booked (`<hash>:wrap`); when an internal
   row comes from it to the account, the token burned is booked (`...:unwrap`). Both are booked as a trade, unless
   `tokentx` lists a transfer of that contract in the tx (so nothing is counted twice). Its balance is read even when no
   `tokentx` row names it, and reported when it is not 0.

Fee split between tracked wallets: a config change resets the sync (DESIGN.md 2.6), so adding a wallet re-emits all
entries and the upserts store the new split. Only a leg that becomes exactly 0 would keep its old row.

Token visibility: the connector hides tokens that are rated unsafe (Etherscan `statusRep = 2`), have no valid decimals,
or look like spam (`evm/account.ts`). Other tokens without a price stay visible; the user can hide them in Settings.

Late indexing guard: the re-read covers about one day below the checkpoint. A row that an explorer indexes more than a
day after the checkpoint passed its block (for example while a sync was interrupted for days) is not picked up;
reconciliation shows the drift.

Costs: one scan per run (the runner passes the same context and start to `fetchBalances` and `fetchEntries`): two calls
for the tip, one stats call per derived address up to the gap limit on both chains, and tx pages only for addresses
whose confirmed tx count changed. The gap itself is the main cost (20 calls per chain and wallet, every run).

Not in V1: beacon chain withdrawals (`txsBeaconWithdrawal`), NFTs, other chains than those above (DESIGN.md 3.3).

## Adding a chain (Solana, Cardano, ...)

Every chain family is one module behind the small interface in `chain.ts` (`index.ts` treats only `btc` specially,
because its state is always in the checkpoint). A new chain is a folder (e.g. `sol/`) with its module plus one line in
`modules.ts`:

```ts
interface ChainModule<A extends WalletAccount> {
  key: string;                 // 'sol': prefix of its account ids, key of its accounts in the parsed config
  configKey: string;           // 'solAddresses': its list in the source config (the form's list field)
  keepsState: boolean;         // true if its chunks carry `state` the checkpoint must keep under `key`
  field(brand): ConfigField;   // the list field: what to paste, with brand.help[key] saying where the app shows it
  keyFields(): ConfigField[];  // API keys its hosts need (secret fields), [] for keyless hosts
  parse(items): A[];           // validate items without network (address or key checksum), one account per item and chain
  chainOf(account): string;    // RawAccount.chain, e.g. 'sol'
  test(ctx, accounts, sleep);  // one harmless read per host, for "Test connection"
  createRun(ctx, accounts, start: { heights, state }, options): {
    balances(account): Promise<RawBalance[]>;                       // native coin and every token on the address
    chunks(account, after, resumeFrom?): AsyncIterable<Chunk>;     // final entries above `after`, whole blocks
  };
}
```

Rules every module follows:

- **Ids**: account id `<key>:...` (never changes once stored), entry ids stable per tx (the runner upserts on them),
  all legs of one tx share `groupId`, `txHash` chain-qualified like `btc:<hash>` / `evm:<chainId>:0x<hash>` (add the
  chain's prefix to `connectors/common.ts` `normalizeTxHash` so exchange withdrawals match).
- **Incremental**: `after` is the last height (or slot, ledger index, ...: any ascending number) whose entries are all
  stored; a chunk's `height` advances it, and `scanned` tells a resumed window where to continue. Emit only final txs
  (by the chain's finality rule), never split a block, and re-read a little below `after` if the data host can index
  late.
- **Tokens**: assets the module finds on the address (SPL tokens, Cardano native assets, XRPL trust lines, Polkadot
  assets) are returned as `RawAsset` in `Chunk.assets` / `RawBalance.assetInfo` with `hidden: true` for spam; known
  stablecoins map to `USDC`, `USDT`, `DAI`.
- **Politeness**: the module configures its own limiter bucket per host (`ctx.http.configure`), stays at about half of
  the host's free limit, adds the host to `DEFAULT_ALLOWED_HOSTS` (`server/src/config.ts`), and throws `RetryLaterError`
  when a host refuses requests for a while (see `btc/esplora.ts` for a fallback host and patient waiting).
- **Form**: `field()` returns a `list` field; its texts are in `brands.ts` `help[key]` (where OneKey shows the address).
  `parse()` messages name the item ("Solana address 2: ...").
- **Tests**: the chain's official address or key vectors, fixtures from the data host's docs, a resume from a cursor,
  and a second sync that sends nothing again.
