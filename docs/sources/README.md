# Sources

WealthView asks "What do you have?" at the first start. Later: **Sources**, **Add source**. The app shows the same steps as these pages, with buttons to the right place and copy buttons.

| Source | You need | New bookings by themselves |
| --- | --- | --- |
| [Kraken](kraken.md) | an API key that can only read | yes |
| [Revolut X](revolut-x.md) | an API key; WealthView makes the key pair | yes |
| [Hardware wallet](hardware-wallet.md) (Ledger, Trezor, OneKey) | a public key or an address | yes |
| [Revolut](revolut.md) (bank account) | the statements of the app, or Enable Banking | with Enable Banking |
| [Raiffeisen](raiffeisen.md) (Switzerland) | the CSV files of the E-Banking | with a mailbox |
| [Finanzen Invest](finanzen-invest.md) (once finanzen.net zero) | the file with your positions | savings plans |
| [By hand](by-hand.md) | nothing | no |

**A file of a bank or broker?** Drop it on the start page. WealthView knows whose it is.

**Nothing WealthView gets can move money.** Keys that may trade or withdraw are refused where the service tells what a key may do (Kraken). Keys are stored encrypted and never shown again.

**Only to look?** On the start page: **Look at the demo first**.

## What the messages mean

| Message | What to do |
| --- | --- |
| Waiting for the data service | The service is busy or away. WealthView tries again by itself |
| ... could not be reached | The server has no way out to the internet, or the service is away |
| ... is already read by the source ... | The same account is there already. A second time it would count twice |
| The connection is not secure by the clock of this server | Set date and time of the server right |
| Excel and similar programs change days and numbers | Download the file again and drop it without opening it |
| WealthView does not know this file | It reads the files named above, as they were downloaded |
