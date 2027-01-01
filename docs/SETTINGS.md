# Server settings

All of these are optional. Everyday settings are in the app. The ones here are for the server it runs on. They are environment variables: enter a value in `compose.yml`, then run `docker compose up -d`.

| Variable | What it does | Default | When you need it |
| --- | --- | --- | --- |
| `WV_TRUST_PROXY` | Address or network of your reverse proxy, several separated by commas, or `uniquelocal` for any private address. Only the proxy may say who the visitor is, so close the port to everyone else: `"127.0.0.1:8080:8080"` | none | behind a proxy ([HTTPS.md](HTTPS.md)) |
| `WV_PUBLIC_URL` | The address you open in the browser, `https://wealth.example.com`. The bank sends you back to it | none | Revolut through Enable Banking |
| `WV_ALLOW_PRIVATE_SERVERS` | `1`: a mail server or an AI you enter in the app may be on your own network | off | your own mail server, a local AI |
| `WV_SOURCE_URL` | Where to find the source code of this WealthView. The app links to it | this project | you run a modified version for others (the license requires it) |
| `WV_ESPLORA_URL` | Your own Bitcoin explorer (Esplora or mempool), `http://192.168.1.10:3002/api` | mempool.space | you don't want to show your addresses to a public one |
| `WV_EXTRA_HOSTS` | Additional hostnames WealthView may connect to, separated by commas | none | no source needs it today |
| `WV_MASTER_KEY_FILE` | File with the master key (64 hex characters or base64) | `master.key` in the data folder, created on the first start | you keep secrets as files (below) |
| `WV_COINGECKO_KEY_FILE` | File with a free CoinGecko key. A key entered in the app works too | none | you keep secrets as files (below) |
| `WV_BANK_MAIL_DIR` | Folder with booking emails from the bank | none | another program collects them (below) |
| `WV_FEED_ACCOUNT` | Name of the one account another program may read | none | feeds (below) |
| `WV_FEED_KEY_FILE` | File with the key for that account | none | feeds (below) |
| `WV_PLAN_FEED_KEY_FILE` | File with the key for the plan | none | feeds (below) |
| `WV_AI_SOCKET` | Unix socket of your own AI for sorting shops. It takes priority over the one set in the app | none | rarely: Settings, AI accepts any address |
| `WV_DEMO` | `1`: made-up data in a separate database, password `demo` | off | to look around |
| `WV_LOG_LEVEL` | `debug`, `info`, `warn` or `error` for log lines about requests | `info` | a quieter log |
| `WV_DATA_DIR` | Folder for the database, backups and key | `/data` | without Docker |
| `WV_HOST` | Address to listen on | `0.0.0.0` | without Docker |
| `WV_PORT` | Port to listen on | `8080` | with `network_mode: host`. Otherwise change the left number in `ports` |
| `WV_WEB_DIR` | Folder of the built web app | the one in the image | development |

If a value is invalid, WealthView does not start, and the log says which one.

## Prices from Yahoo Finance

This setting is in the app: **Settings**, **Price sources**. It is on by default.

Fund and share prices come from Yahoo Finance. Yahoo's terms do not allow automated queries without its permission, so you use this at your own risk, and it may stop working at any time.

When it is off, WealthView sends no requests to Yahoo. Funds and shares keep their last price and are marked as stale after a week, new ones have no price, and your Finanzen Invest portfolio stays as it is. When you turn it back on, WealthView fetches the missing days.

## Examples

Put each one in a file named `compose.override.yml` next to `compose.yml`. Docker reads both, and `compose.yml` stays unchanged.

### Secrets as files

User 1000 (the container's user) must be able to read the files.

```yaml
services:
  wealthview:
    environment:
      WV_MASTER_KEY_FILE: /run/secrets/master_key
      WV_COINGECKO_KEY_FILE: /run/secrets/coingecko_key
    secrets: [master_key, coingecko_key]
secrets:
  master_key:
    file: ./secrets/master_key
  coingecko_key:
    file: ./secrets/coingecko_key
```

To create a new master key: `docker run --rm ghcr.io/svenbuild/wealthview wv generate-master-key > secrets/master_key`. If WealthView has already created one, use that one instead (`docker exec wealthview cat /data/master.key`). Otherwise it cannot decrypt what is stored.

### Bank emails from a folder

Normally you connect a mailbox in the app. If another program already receives Raiffeisen's booking emails, it can save each one to a folder, as a file ending in `.json` with `{"subject": "...", "text": "..."}`. That program must check that the email really comes from the bank: WealthView trusts whatever is in the folder.

```yaml
services:
  wealthview:
    environment:
      WV_BANK_MAIL_DIR: /bank
    volumes:
      - ./bank-mails:/bank:ro
```

### Feeds for another program

Another program on the same server can read the transactions of one account or your plan (salary, fixed costs, taxes, goals), and nothing else. Each has its own key of at least 32 characters, for example from `openssl rand -hex 32`.

```yaml
services:
  wealthview:
    environment:
      WV_FEED_ACCOUNT: Savings
      WV_FEED_KEY_FILE: /run/secrets/feed_key
      WV_PLAN_FEED_KEY_FILE: /run/secrets/plan_feed_key
    secrets: [feed_key, plan_feed_key]
    networks: [default, feed]
secrets:
  feed_key:
    file: ./secrets/feed_key
  plan_feed_key:
    file: ./secrets/plan_feed_key
networks:
  feed:
    name: wealthview-feed
    internal: true
```

The other program joins the `wealthview-feed` network and calls `GET http://wealthview:8080/api/feed/account` or `/api/feed/plan` with the header `Authorization: Bearer <key>`. Through a proxy, both return 404.
