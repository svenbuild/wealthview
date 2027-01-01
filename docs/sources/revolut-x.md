# Revolut X

1. WealthView shows a public key. Copy it, open [Revolut X](https://exchange.revolut.com/), then **Profile**, **API keys**, and create a key with this public key. Give it read access only.
2. Paste the API key you get into WealthView.

The private key never leaves your server. The public key stays the same until a source uses it, so you can finish later.

**Reads:** balances, including staked coins, and all transactions since 2024. Anything you bought with money from your regular Revolut account appears as a deposit and a purchase.

| Message | What to do |
| --- | --- |
| Revolut X rejected the key | The API key was not created with the public key from WealthView, was deleted or has expired. Create it again |
| The key isn't allowed from this server's IP address | The key has an IP allowlist at Revolut X. Add your server or remove the list |
| The key doesn't have permission to read this | Allow it to read balances and transactions |

**Check it yourself:** Revolut X does not reveal what a key may do, so WealthView cannot warn you about one that can trade.

**Not tested with a real account:** receipts with a fee, Ethereum networks.
