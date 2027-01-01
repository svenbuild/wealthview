<img src="assets/icon.svg" width="64" height="64" alt="">

# WealthView

**See what you own, how it has performed, and what you can still spend this month.** WealthView runs on your own computer or NAS, connects to your accounts with read-only access, and shows everything in one place. No sign-up, no cloud, no tracking.

![Overview with demo data](docs/images/overview.webp)

- **Overview**: net worth, gains after fees, every asset and account, in Swiss francs or US dollars.
- **Investments**: coins, funds, shares and a futures account, with average price, return and full history.
- **Money**: where your money goes, by shop and category.
- **Plan**: what is left until your next salary, fixed costs, savings goals, and a monthly report.
- **Taxes** (Switzerland, in German): a statement of your crypto at the official year-end values, and all your tax documents for each year in one place.
- **Android app** with a widget and quiet notifications. Everything also works in your phone's browser.

| | | |
| --- | --- | --- |
| ![Plan](docs/images/plan.webp) | ![Investments](docs/images/investments.webp) | ![On a phone](docs/images/overview-phone.webp) |

## Start

You need Docker. If your NAS has a container app, paste the file there instead of doing steps 1 and 2 ([how](docs/INSTALL.md)).

1. Save [`compose.yml`](compose.yml) in its own folder.
2. Run `docker compose up -d` in that folder.
3. Open `http://localhost:8080` (or your server's address) and choose a password. The page asks for a setup code. To get it, run `docker exec wealthview wv setup-code`.

WealthView then guides you through connecting each source. Prices work without an API key.

Just want to look around? Run the demo: `docker run --rm -p 8080:8080 -e WV_DEMO=1 ghcr.io/svenbuild/wealthview`, password `demo`.

**Back up the master key** ([docs/BACKUP.md](docs/BACKUP.md)): without it, nobody can decrypt your stored API keys and tax documents, not even you.

## Supported sources

| Source | Connection | Status |
| --- | --- | --- |
| Kraken, Kraken Futures | Read-only API key | Tested |
| Revolut X | Read-only API key | Tested |
| Revolut (bank) | Open Banking via Enable Banking, or CSV import | Tested |
| Raiffeisen (Switzerland) | CSV import, plus booking emails from the bank | Tested |
| Finanzen Invest | Portfolio export file | Tested |
| Hardware wallets: Bitcoin | Public key or address | Tested |
| Hardware wallets: Ethereum and other EVM chains | Address and a free explorer API key | Beta |
| Everything else | Manual entry | |

*Tested*: used with real accounts. *Beta*: built from the official documentation, not yet tried with a real wallet.

Setup guides: [docs/sources](docs/sources). Crypto prices come from Binance, Kraken and Revolut X (optionally CoinGecko, with a free key), exchange rates from the European Central Bank.

Fund and share prices come from Yahoo Finance. Yahoo's terms do not allow automated queries without its permission, so you use this at your own risk, and it may stop working at any time. WealthView then keeps the last known prices. You can turn it off under Settings, Price sources.

**Made in Switzerland, and it shows.** Values are shown in CHF and USD, Plan works in CHF, and the tax section covers Switzerland only and is in German. Everything else works outside Switzerland too.

## Your data

Everything stays in one folder on your server. WealthView talks to your own accounts, to the price services above (they see which coins and funds, never how many), and once a day to GitHub to check for a new version (you can turn this off). If you set up an AI to sort unknown shops, it only gets the shop's name, your description and your categories. Details: [SECURITY.md](SECURITY.md).

## More

[Install](docs/INSTALL.md) · [HTTPS and proxy](docs/HTTPS.md) · [Backup and restore](docs/BACKUP.md) · [Update](docs/UPDATE.md) · [Custom logos](docs/LOGOS.md) · [Android](docs/ANDROID.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [How it is built](docs/DESIGN.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

## License and fine print

Copyright (C) 2026 svenbuild. Free software under the [GNU Affero General Public License 3.0](LICENSE): use it, change it, share it. If you offer a modified version to others, including over a network, you must give them its source code. It comes **without any warranty**.

WealthView is not tax, investment or legal advice. Check its numbers before you rely on them. It is not affiliated with any bank, exchange, broker or company it names. Names and logos are trademarks of their owners and are only used to label your own accounts ([THIRD-PARTY.md](THIRD-PARTY.md)).
