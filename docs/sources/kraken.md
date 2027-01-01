# Kraken

1. Open [Kraken's API keys page](https://pro.kraken.com/app/settings/api) (Kraken Pro, Settings, API) and click **Create API key**. Select these three permissions and nothing else, then click **Generate key**:

   | | |
   | --- | --- |
   | Funds | Query |
   | Orders & trades | Query closed orders & trades |
   | Data | Query ledger entries |

2. Paste the API key and the private key into WealthView.
3. Only if you have open futures positions: **Edit**, **Add futures key**. On the same Kraken page, at the bottom under **Futures trading API**, create a key with General API **Read only** and Withdrawal API **No access**.

The first sync takes about 5 minutes per 1,000 entries. If WealthView restarts, the sync continues.

**Reads:** balances, deposits, withdrawals, buys, sales, fees, rewards, staking and Earn, futures.
**Does not read:** open orders and addresses.

| Message | What to do |
| --- | --- |
| It is not read-only. Remove these permissions ... | Edit the key at Kraken and clear the permissions named in the message |
| A permission is missing. Add it ... | Select the permission named in the message |
| Kraken doesn't recognize this API key | Copy the whole key again |
| The private key doesn't match ... | Copy both parts again |
| Kraken has blocked all keys for about 20 minutes | A deleted key was still in use. Wait, then enter a new one |
| History incomplete | The key has a start date. Create one without |

**Good to know:** Kraken can restrict a key to your server's address. Prices of coins that are only listed on Kraken go back two years.

**Not tested with a real account:** tokenized shares (xStocks), a coin that was converted into a new one, a key restricted to another address.
