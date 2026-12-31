# Kraken

1. Open [the API keys of Kraken](https://pro.kraken.com/app/settings/api) (Kraken Pro, Settings, API) and press **Create API key**. Tick these three and nothing else, then **Generate key**:

   | | |
   | --- | --- |
   | Funds | Query |
   | Orders & trades | Query closed orders & trades |
   | Data | Query ledger entries |

2. Paste the API key and the private key into WealthView.
3. Only with open futures positions: **Edit**, **Add their key**. On the same page of Kraken, at the bottom under **Futures trading API**, make a key with General API **Read only** and Withdrawal API **No access**.

The first sync takes about 5 minutes for 1,000 entries. It goes on after a restart.

**Reads:** balances, deposits, withdrawals, buys, sales, fees, rewards, staking and Earn, futures.
**Does not read:** open orders and addresses.

| Message | What to do |
| --- | --- |
| It may do more than read. Take away ... | Edit the key at Kraken and untick what is named |
| A right is missing. Add ... | Tick what is named |
| Kraken does not know this API key | Copy it again, the whole of it |
| The private key does not belong ... | Copy both parts again |
| Locked every key, about 20 minutes | A deleted key was still used. Wait, then enter a new one |
| History incomplete | The key has a start date. Make one without |

**Good to know:** Kraken can limit a key to the address of your server. Prices of coins that only Kraken lists go back two years.

**Not tried with a real account:** shares as tokens (xStocks), a coin that was changed into a new one, a key limited to another address.
