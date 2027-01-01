# Raiffeisen (Switzerland)

1. Open [E-Banking](https://ebanking.raiffeisen.ch/), export each account as a **CSV** file and drop the files into WealthView. It creates the accounts from the files.
2. If you want new transactions to arrive automatically, enter a mailbox address and its password. A free mailbox used only for this is best. Most providers require a separate password just for WealthView. The app has the link for yours.
3. In E-Banking: **Profil**, **Benachrichtigungen**, **Neue Benachrichtigung**. Choose every movement on the account, by email to that mailbox, type **Mit Details**. Do the same for each account.

**Reads:** transactions, balances, fund purchases and dividends, transfers between your own accounts. Files may overlap or be added twice, and WealthView tells you which days are missing.

**In the mailbox**, WealthView only reads the emails from the bank. It changes nothing there.

| Message | What to do |
| --- | --- |
| Transactions are missing between ... | Export these days as a CSV file and add it |
| Which account is ...? | Pick the account once, and WealthView remembers it |
| No longer accepts the password | Create a new one with your email provider |
| Had no valid signature | The email was forwarded. Have the bank write to the mailbox directly |
| Could not be read. Only German emails are supported | Set the E-Banking language to German |

**Good to know:** the file does not include its currency. For an account in EUR, USD or GBP, set it under **Name and manual settings**. Emails only work for accounts in Swiss francs. Outlook.com and Hotmail do not let other apps in.

**Not tested with a real account:** other currencies, French and Italian, email providers other than Gmail.
