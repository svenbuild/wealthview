# Revolut (bank account)

There are two ways. Start with the first one, which takes a minute.

## Statements

1. In the Revolut app or at [app.revolut.com](https://app.revolut.com/): your account, **More**, **Statement**, the longest period, **Excel**. You need one file per currency.
2. Drop the files into WealthView.

Files may overlap or be added twice. Savings and pockets become separate accounts.

## Automatic, through Enable Banking

Enable Banking is a licensed service that may read bank accounts in Europe. It is free for your own accounts. Setup takes about five minutes.

1. [Sign in](https://enablebanking.com/sign-in/) with your email address, open [API applications](https://enablebanking.com/cp/applications) and fill in **Add a new application**. WealthView shows every value with a copy button:
   - Environment: **Production**
   - Private key: do not let Enable Banking generate one. Enter the public key from WealthView instead
   - Allowed redirect URLs: the address WealthView shows
   - Privacy policy and terms: any address of yours. Nobody checks it as long as only your own accounts are linked
2. Click **Link accounts** in the new application and pick Revolut. Only accounts linked there can be read.
3. Paste the application ID into WealthView and click **Check**, then **Allow access**.

**No https address?** It still works. After the bank step, a page opens that cannot be displayed. Copy its full address from the address bar into WealthView.

From then on, these transactions replace the ones from the files. Anything older than what the bank provides is kept from the files.

**Reads:** balances and booked payments in every currency, at most four times a day. A joint account counts as half.

| Message | What to do |
| --- | --- |
| Enable Banking rejected the application | Copy the application ID again, and check that the application has the public key from WealthView |
| The application has a different redirect URL | In the application, enter the URL from the message |
| This is a Sandbox application | It only has test banks. Register a new one with Production |
| Enable Banking returned no account | Click **Link accounts** in the application first, then allow access again |
| Access has expired | Revolut asks you to confirm every 180 days: **Renew** |

**Not tested with a real account:** statements (built from the format Revolut uses in its English files), pasting the address, Revolut companies outside the EU and Switzerland (set the country under **Name and manual settings**).
