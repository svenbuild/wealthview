# Finanzen Invest

Formerly finanzen.net zero. It has no interface for other apps, so WealthView works out your portfolio from a file and your bank transactions.

1. Open [Finanzen Invest](https://mein.finanzen-zero.net/), then **Positionen**, and click the down arrow at the top right. Drop the file into WealthView.
2. WealthView only asks about savings plans for funds it does not know from your bank: the amount and the day of the month.

Add a newer file whenever you like. It makes everything before it exact.

**Reads:** positions, what they cost, savings plans, and payments from a connected bank to the broker.

**Good to know:** purchases between two files are estimated at that day's price. Only one portfolio is supported. Funds and shares need an ISIN that Yahoo Finance knows, and Yahoo prices must be turned on ([what that means](../SETTINGS.md#prices-from-yahoo-finance)). You can enter the cash in the clearing account under **Name and manual settings**.

| Message | What to do |
| --- | --- |
| This is not a positions file | Use the file from **Positionen**, not the one with your orders |
| No prices found for ... | Yahoo Finance does not know this ISIN. The rest of the portfolio cannot be read while it is included |
