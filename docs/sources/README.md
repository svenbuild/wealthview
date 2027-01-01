# Setup guides

WealthView asks "What do you have?" on the first start. To add more later: **Sources**, **Add source**. The app shows the same steps as these guides, with links to the right pages and copy buttons.

| Source | What you need | New transactions arrive automatically |
| --- | --- | --- |
| [Kraken](kraken.md) | a read-only API key | yes |
| [Revolut X](revolut-x.md) | an API key. WealthView creates the key pair | yes |
| [Hardware wallet](hardware-wallet.md) (Ledger, Trezor, OneKey) | a public key or an address | yes |
| [Revolut](revolut.md) (bank account) | statements from the app, or Enable Banking | with Enable Banking |
| [Raiffeisen](raiffeisen.md) (Switzerland) | CSV files from E-Banking | with a mailbox |
| [Finanzen Invest](finanzen-invest.md) (formerly finanzen.net zero) | the file with your positions | savings plans |
| [Manual entry](by-hand.md) | nothing | no |

**Have a file from a bank or broker?** Drop it on the start page. WealthView recognizes where it comes from.

**Nothing you give WealthView can move money.** If a service reveals what a key may do (Kraken), WealthView refuses keys that can trade or withdraw. Keys are stored encrypted and never shown again.

**Just want to look around?** On the start page: **Try the demo first**.

## What the messages mean

| Message | What to do |
| --- | --- |
| Waiting for the data service | The service is busy or down. WealthView tries again automatically |
| ... could not be reached | The server has no internet access, or the service is down |
| ... is already connected through the source ... | This account is already connected. Adding it again would count it twice |
| The connection isn't secure because this server's clock appears to be wrong | Correct the server's date and time |
| Excel and similar programs change dates and numbers | Download the file again and drop it in without opening it |
| WealthView doesn't recognize this file | It reads the files listed above, exactly as downloaded |
