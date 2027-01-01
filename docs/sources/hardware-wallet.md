# Hardware wallet

Ledger, Trezor, OneKey, and any other wallet that shows its public key.

1. Paste the public key (Bitcoin) or the address (Ethereum and similar chains). On a phone you can take a photo of its QR code. WealthView detects what it is.

   | | Where to find the public key |
   | --- | --- |
   | [Ledger](https://support.ledger.com/article/6275459128989-zd) | the account, the wrench, Advanced |
   | [Trezor](https://trezor.io/learn/supported-assets/bitcoin/what-is-a-public-key-xpub) | the account, Details, Show public key |
   | [OneKey](https://help.onekey.so/en/articles/11461155-export-public-private-keys-in-onekey-app) | the account name, Edit, three dots, Export public key |

2. Only for addresses: get a free API key from a data service. [Etherscan](https://etherscan.io/apidashboard) covers Ethereum, Arbitrum, Polygon and Linea. [Blockscout](https://dev.blockscout.com/) also covers OP and Gnosis.

**Never enter a recovery phrase or a private key**, here or anywhere else. WealthView refuses them. Nobody can move anything with a public key.

**Reads:** coins, tokens, fees, swaps. Tokens that look like scams are hidden.
**Does not read:** Ethereum staking payouts, NFTs, Solana, Cardano, BNB Chain. Base needs a paid key.

| Message | What to do |
| --- | --- |
| This is a single address | A Bitcoin wallet uses a new address for every payment. Paste the account's public key |
| This account hasn't received anything yet. What do its addresses start with? | Look at an address in the wallet's app and pick the matching start |
| This Bitcoin key is used with ... | Choose the address type from the message |
| Doesn't recognize this API key | Copy it again. A new key takes a few minutes to work |

**Good to know:** the public services see which addresses you look up and can link them to each other. If you run your own Bitcoin server, you can use it instead (`WV_ESPLORA_URL`). The search stops after more than 20 unused addresses in a row.

**Tested with a real wallet:** Bitcoin only. Ethereum and similar networks are built from the documentation of their explorers and tested with simulated responses.
