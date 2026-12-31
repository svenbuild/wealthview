# Hardware wallet

Ledger, Trezor, OneKey, and every wallet that shows its public key.

1. Paste the public key (Bitcoin) or the address (Ethereum and chains like it). On a phone you can take a photo of its QR code. WealthView finds out what it is.

   | | Where the public key is |
   | --- | --- |
   | [Ledger](https://support.ledger.com/article/6275459128989-zd) | the account, the wrench, Advanced |
   | [Trezor](https://trezor.io/learn/supported-assets/bitcoin/what-is-a-public-key-xpub) | the account, Details, Show public key |
   | [OneKey](https://help.onekey.so/en/articles/11461155-export-public-private-keys-in-onekey-app) | the name of the account, Edit, three dots, Export public key |

2. Only for addresses: a free key of a data service. [Etherscan](https://etherscan.io/apidashboard) for Ethereum, Arbitrum, Polygon and Linea; [Blockscout](https://dev.blockscout.com/) for OP and Gnosis too.

**Never enter a recovery phrase or a private key**, here or anywhere else. WealthView refuses them. With a public key nobody can move anything.

**Reads:** coins, tokens, fees, swaps. Tokens that look like fraud are hidden.
**Does not read:** payouts of Ethereum staking, NFTs, Solana, Cardano, BNB Chain. Base needs a paid key.

| Message | What to do |
| --- | --- |
| This is one single address | A Bitcoin wallet takes a new address for every payment. Paste the public key of the account |
| Nothing was paid to it yet. How do its addresses start? | Look at an address in the wallet's app and pick the same start |
| This Bitcoin key was paid as ... | Choose the address type from the message |
| Does not know this API key | Copy it again. A new key works after some minutes |

**Good to know:** the public services see which addresses are asked for and can link them. Who runs an own Bitcoin server can use it instead (`WV_ESPLORA_URL`). More than 20 unused addresses in a row end the search.

**Tried with a real wallet:** Bitcoin only. Ethereum and the networks like it are built from the documentation of their explorers and tested with rebuilt answers.
