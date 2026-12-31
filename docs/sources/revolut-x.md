# Revolut X

1. WealthView shows a public key. Copy it, open [Revolut X](https://exchange.revolut.com/), then **Profile**, **API keys**, and make a key with this public key. Let it only read.
2. Paste the API key you get into WealthView.

The private half never leaves your server. The public key stays the same until a source uses it, so you can finish tomorrow.

**Reads:** balances, staked coins too, and all transactions since 2024. What you bought with money of your normal Revolut account shows as a deposit and a purchase.

| Message | What to do |
| --- | --- |
| Revolut X does not accept the key | The API key was not made with the public key from WealthView, was deleted or has expired. Make it again |
| May not be used from the address of this server | The key has an IP list at Revolut X. Add your server or remove the list |
| The key may not read this | Allow it to read balances and transactions |

**Check it yourself:** Revolut X does not tell what a key may do, so WealthView cannot warn you about one that may trade.

**Not tried with a real account:** receipts with a fee, Ethereum networks.
