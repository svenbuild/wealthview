<img src="assets/icon.svg" width="64" height="64" alt="">

# WealthView

**What you own, what it made, and what you can still spend this month.** WealthView runs on your own computer or NAS, reads your accounts with read-only access, and shows everything in one place. No account with anybody, no cloud, no tracking.

![Overview with demo data](docs/images/overview.webp)

- **Overview**: net worth, gains after fees, every asset and account, in Swiss francs or US dollars.
- **Investments**: coins, funds, shares and a futures account, with average price, return and the history of each.
- **Money**: where your money goes, by shop and category.
- **Plan**: what is left until the next salary, fixed costs, savings goals, a report for every month.
- **Taxes** (Switzerland, in German): a statement of your coins with the official year-end values, and your papers of each year in one place.
- **Android app** with a widget and quiet notifications. Everything also works in the browser of a phone.

| | | |
| --- | --- | --- |
| ![Plan](docs/images/plan.webp) | ![Investments](docs/images/investments.webp) | ![On a phone](docs/images/overview-phone.webp) |

## Start

You need Docker. On a NAS with an app for containers, paste the file into it instead of steps 1 and 2 ([how](docs/INSTALL.md)).

1. Save [`compose.yml`](compose.yml) in a folder of its own.
2. Run `docker compose up -d` there.
3. Open `http://localhost:8080` (or the address of that computer), and choose a password. The page asks for a code: `docker exec wealthview wv setup-code` shows it.

WealthView then asks what you have and leads you through each source. No key is needed for prices. Just looking? `docker run --rm -p 8080:8080 -e WV_DEMO=1 ghcr.io/svenbuild/wealthview`, password `demo`.

**Back up the master key** ([docs/BACKUP.md](docs/BACKUP.md)): without it nobody can open the stored keys and tax papers, you neither.

## What it reads

| Source | How | How well tried |
| --- | --- | --- |
| Kraken, Kraken Futures | API key with read rights | well |
| Revolut X | API key with read rights | well |
| Hardware wallets | public key or address: Bitcoin, Ethereum and chains like it | Bitcoin well, others new |
| Revolut (bank) | Open Banking through Enable Banking, or CSV | well |
| Raiffeisen (Switzerland) | CSV, and the bank's booking mails | well |
| Finanzen Invest | file with the positions | well |
| Everything else | by hand | |

More in [docs/sources](docs/sources). Prices of coins come from Binance, Kraken and Revolut X (a free CoinGecko key is optional), exchange rates from the European Central Bank.

Prices of funds and shares come from Yahoo Finance. Yahoo's terms do not allow automated queries without its permission: you use it at your own responsibility, and it may stop at any time. WealthView then keeps the last prices. You can switch it off under Settings, Price sources.

**Made in Switzerland, and it shows.** Values are in CHF and USD, Plan counts in CHF, the tax part is Swiss and in German. Outside Switzerland the rest works; what does not fit stays out of the way.

## Your data

Everything stays in one folder on your server. WealthView talks to your own accounts, to the price services above (which coins and funds, never how many), and once a day to GitHub to see whether there is a new version (can be switched off). If you set up an AI for unknown shops, it gets the name of the shop, your words and your categories, nothing else. Details: [SECURITY.md](SECURITY.md).

## More

[Install](docs/INSTALL.md) · [https and proxy](docs/HTTPS.md) · [Backup and restore](docs/BACKUP.md) · [Update](docs/UPDATE.md) · [Own logos](docs/LOGOS.md) · [Android](docs/ANDROID.md) · [Something does not work](docs/TROUBLESHOOTING.md) · [How it is built](docs/DESIGN.md) · [Contributing](CONTRIBUTING.md) · [Changes](CHANGELOG.md)

## License and fine print

Copyright (C) 2026 svenbuild. Free software under the [GNU Affero General Public License 3.0](LICENSE): use it, change it, pass it on; who offers a changed version to others, also over a network, has to give them its source code. It comes **without any warranty**.

WealthView is no tax, investment or legal advice. Check its numbers before you rely on them. It is not connected with any bank, exchange, broker or company it names; names and logos are trademarks of their owners and only label your own accounts ([THIRD-PARTY.md](THIRD-PARTY.md)).
