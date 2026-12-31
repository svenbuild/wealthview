# Revolut (bank account)

There are two ways. Start with the first, it takes a minute.

## Statements

1. In the Revolut app or at [app.revolut.com](https://app.revolut.com/): your account, **More**, **Statement**, the longest time, **Excel**. One file for each currency.
2. Drop the files into WealthView.

Files may overlap or come twice. Savings and pockets are accounts of their own.

## By themselves, through Enable Banking

Enable Banking is a licensed service that may read bank accounts in Europe. For your own accounts it is free. It takes about five minutes.

1. [Sign in](https://enablebanking.com/sign-in/) with your mail address, open [API applications](https://enablebanking.com/cp/applications) and fill in **Add a new application**. WealthView shows every value with a copy button:
   - Environment: **Production**
   - Private key: do not let it make one, give it the public key from WealthView
   - Allowed redirect URLs: the address WealthView shows
   - Privacy policy and terms: any address of yours, nobody looks at it while only your own accounts are linked
2. Press **Link accounts** at the new application and pick Revolut. Only accounts linked there can be read.
3. Paste the application ID into WealthView and press **Check**, then **Allow access**.

**No https address?** It works all the same. After the bank a page opens that cannot be shown. Copy its whole address from the address bar into WealthView.

From then on these bookings take the place of those from the files. What is older than the bank gives stays from the files.

**Reads:** balances and booked payments in every currency, four times a day at most. A joint account counts half.

| Message | What to do |
| --- | --- |
| Does not accept the application | Copy the application ID again, and see that the application has the public key from WealthView |
| The application has another redirect URL | Enter the one from the message at the application |
| One of the Sandbox | It has only test banks. Register one with Production |
| Gave no account | Press **Link accounts** at the application first, then allow the access again |
| The access has ended | Revolut asks again every 180 days: **Renew** |

**Not tried with a real account:** the statements (read after the format Revolut uses in its English files), the way with the pasted address, companies of Revolut outside the EU and Switzerland (country under **Name and settings by hand**).
