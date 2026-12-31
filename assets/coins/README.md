# Coin logos

The app never draws, traces or recolors a logo. `components/coins.ts` (`assetLogos`) picks, in this order:

1. A logo the server cached for a held coin (`server/src/logos`, same source as 2, fetched once, served by the app).
2. `official/<symbol>.<size>.webp`: the project's current official logo, as the project publishes it on CoinGecko,
   scaled to 64 and 128 px and stored as WebP (nothing else changed). Written by `npx tsx scripts/coin-logos.mjs`
   (list of coins there).
3. `cc0/<symbol>.svg`: the full color set of [cryptocurrency-icons](https://github.com/spothq/cryptocurrency-icons)
   0.18.1 (483 coins), **CC0 1.0** (public domain). Older artwork: several coins rebranded since, so it only fills in
   where 1 and 2 have nothing.
4. A circle in the asset's color with its first letter (also for fiat money).

The files are separate and served under `/coins/` (this folder is part of the web root), so a page loads only the
logos it shows, in the size its icons need. The script holds only the list of their names (`web/coinLogos.ts`).

## Official logos (2)

Logos and names are trademarks of their projects. They are not part of the license of WealthView (AGPL),
and are shown only to label your own holdings (nominative use), never as an endorsement. Taken from CoinGecko's image host, where each project publishes its logo;
CoinGecko's API terms allow showing its data with attribution (Settings, About).

| Symbol | CoinGecko id | Image (coin-images.coingecko.com/coins/images/...) | Why |
| --- | --- | --- | --- |
| AAVE | aave | 12645/large/aave-token-round.png | common coin |
| ADA | cardano | 975/large/cardano.png | common coin |
| ALGO | algorand | 4380/large/download.png | common coin |
| APT | aptos | 26455/large/Aptos-Network-Profile-Picture_%281%29.png | common coin |
| ARB | arbitrum | 16547/large/arb.jpg | chain mark (Arbitrum) |
| ATOM | cosmos | 1481/large/cosmos_hub.png | common coin |
| AVAX | avalanche-2 | 12559/large/Avalanche_Circle_RedWhite_Trans.png | common coin |
| BABY | babylon | 55092/large/Baby-Symbol-Mint_(1).png | common coin |
| BCH | bitcoin-cash | 780/large/bitcoin-cash-circle.png | common coin |
| BNB | binancecoin | 825/large/bnb-icon2_2x.png | chain mark (BNB Chain) |
| BTC | bitcoin | 1/large/bitcoin.png | chain mark (Bitcoin) |
| CRO | crypto-com-chain | 7310/large/CRO.png | common coin |
| DOGE | dogecoin | 5/large/dogecoin.png | common coin |
| DOT | polkadot | 12171/large/polkadot.jpg | CC0 shows the logo before the 2023 rebrand |
| ETC | ethereum-classic | 453/large/ethereum-classic-logo.png | common coin |
| ETH | ethereum | 279/large/ethereum.png | chain mark (Ethereum) |
| FET | fetch-ai | 5681/large/ASI.png | now the ASI Alliance logo |
| FIL | filecoin | 12817/large/filecoin.png | common coin |
| GRT | the-graph | 13397/large/Graph_Token.png | common coin |
| HBAR | hedera-hashgraph | 3688/large/hbar.png | common coin |
| ICP | internet-computer | 14495/large/Internet_Computer_logo.png | common coin |
| INJ | injective-protocol | 12882/large/Other_200x200.png | common coin |
| KAS | kaspa | 25751/large/kaspa-icon-exchanges.png | common coin |
| LDO | lido-dao | 13573/large/Lido_DAO.png | common coin |
| LINK | chainlink | 877/large/Chainlink_Logo_500.png | common coin |
| LTC | litecoin | 2/large/litecoin.png | common coin |
| NEAR | near | 10365/large/near.jpg | common coin |
| OP | optimism | 25244/large/Token.png | chain mark (OP) |
| PEPE | pepe | 29850/large/pepe-token.jpeg | common coin |
| POL | polygon-ecosystem-token | 32440/large/pol.png | chain mark (Polygon) |
| RENDER | render-token | 11636/large/rndr.png | common coin |
| SHIB | shiba-inu | 11939/large/shiba.png | common coin |
| SOL | solana | 4128/large/solana.png | common coin |
| SUI | sui | 26375/large/sui-ocean-square.png | common coin |
| TAO | bittensor | 28452/large/ARUsPeNQ_400x400.jpeg | common coin |
| TON | the-open-network | 17980/large/Gram_Circular_Badge.png | common coin |
| TRX | tron | 1094/large/photo_2026-04-13_09-59-16.png | common coin |
| UNI | uniswap | 12504/large/uniswap-logo.png | common coin |
| USDC | usd-coin | 6319/large/USDC.png | common coin |
| USDT | tether | 325/large/Tether.png | common coin |
| VET | vechain | 1167/large/VET.png | common coin |
| WOO | woo-network | 12921/large/WOO_token_transparent_200x200.png | common coin |
| XLM | stellar | 100/large/fmpFRHHQ_400x400.jpg | common coin |
| XMR | monero | 69/large/monero_logo.png | common coin |
| XRP | ripple | 44/large/xrp-symbol-white-128.png | common coin |
| XTZ | tezos | 976/large/Tezos-logo.png | common coin |

Chains without a coin of their own (Base) show the letter circle.

To add a coin: put its symbol and CoinGecko id into `OFFICIAL` in `scripts/coin-logos.mjs`, run
`npx tsx scripts/coin-logos.mjs <SYMBOL>`, look at the file, add a row here and, if its brand color is dark, a lighter
chart color in `components/coins.ts`.

## Your own logos

Put a file into `logos/own` in your data folder: the kind of a source (`kraken.svg`, `revolutx.webp`) or a word from the name of a fund or
share (`muster.svg`), up to 256 KB, as svg, webp or png. It comes before the ones of the app.
