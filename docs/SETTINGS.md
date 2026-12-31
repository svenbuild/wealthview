# Settings of the server

Nothing here has to be set. What you change every day is in the app; these are for the machine it runs on. They are environment variables: write a value in `compose.yml`, then run `docker compose up -d`.

| Variable | What it does | Default | When you need it |
| --- | --- | --- | --- |
| `WV_TRUST_PROXY` | Address or network of your reverse proxy, several with commas, or `uniquelocal` for every private address. Only it may say who the visitor is, so close the port for everybody else: `"127.0.0.1:8080:8080"` | none | behind a proxy ([HTTPS.md](HTTPS.md)) |
| `WV_PUBLIC_URL` | The address in the browser, `https://wealth.example.com`. The bank sends you back there | none | Revolut through Enable Banking |
| `WV_ALLOW_PRIVATE_SERVERS` | `1`: a mail server or an AI you enter in the app may be in your own network | off | your own mail server, a local AI |
| `WV_SOURCE_URL` | Where the source code of this WealthView is; the app links to it | this project | you run a changed version for others (the license asks for it) |
| `WV_ESPLORA_URL` | Your own Bitcoin explorer (Esplora or mempool), `http://192.168.1.10:3002/api` | mempool.space | you do not want to show your addresses to a public one |
| `WV_EXTRA_HOSTS` | More host names WealthView may call, separated by commas | none | not needed by any source today |
| `WV_MASTER_KEY_FILE` | File with the master key (64 hex characters or base64) | `master.key` in the data folder, made on the first start | you keep secrets as files (below) |
| `WV_COINGECKO_KEY_FILE` | File with a free CoinGecko key. The one entered in the app counts too | none | you keep secrets as files (below) |
| `WV_BANK_MAIL_DIR` | Folder with booking mails of the bank | none | another program collects them (below) |
| `WV_FEED_ACCOUNT` | Name of the one account another program may read | none | feeds (below) |
| `WV_FEED_KEY_FILE` | File with the key for that account | none | feeds (below) |
| `WV_PLAN_FEED_KEY_FILE` | File with the key for the plan | none | feeds (below) |
| `WV_AI_SOCKET` | Unix socket of an AI of your own that sorts shops; it goes before the one in the app | none | rarely: Settings, AI takes any address |
| `WV_DEMO` | `1`: invented data in a database of its own, password `demo` | off | to look around |
| `WV_LOG_LEVEL` | `debug`, `info`, `warn` or `error` for the lines about requests | `info` | a quieter log |
| `WV_DATA_DIR` | Folder of the database, backups and key | `/data` | without Docker |
| `WV_HOST` | Address to listen on | `0.0.0.0` | without Docker |
| `WV_PORT` | Port to listen on | `8080` | with `network_mode: host`; else change the left number in `ports` |
| `WV_WEB_DIR` | Folder of the built web app | the one in the image | development |

A wrong value stops the start, and the log says which one.

## Prices from Yahoo Finance

This one is in the app: **Settings**, **Price sources**. It is on at first.

Prices of funds and shares come from Yahoo Finance. Yahoo's terms do not allow automated queries without its permission: you use it at your own responsibility, and it may stop at any time.

Off: no request goes to Yahoo any more. Funds and shares keep their last price and are marked as stale after a week, a new one has no price, and the depot of Finanzen Invest stays as it is. On again: the missing days are fetched.

## Examples

Each one goes into a file `compose.override.yml` beside `compose.yml`; Docker reads both, and `compose.yml` stays as it came.

### Secrets as files

The files have to be readable for user 1000 (the user of the container).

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

A new master key: `docker run --rm ghcr.io/svenbuild/wealthview wv generate-master-key > secrets/master_key`. If WealthView already made one, take that one instead (`docker exec wealthview cat /data/master.key`), otherwise it cannot open what is stored.

### Bank mails from a folder

Normally you connect a mailbox in the app. If another program already receives the booking mails of Raiffeisen, it can put each one into a folder, as a file ending in `.json` with `{"subject": "...", "text": "..."}`. That program has to check that the mail really comes from the bank: WealthView believes what is in the folder.

```yaml
services:
  wealthview:
    environment:
      WV_BANK_MAIL_DIR: /bank
    volumes:
      - ./bank-mails:/bank:ro
```

### Feeds for another program

Another program on the same server can read the bookings of one account or your plan (salary, fixed costs, taxes, goals), and nothing else. Each has a key of its own with at least 32 characters, for example from `openssl rand -hex 32`.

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

The other program joins the network `wealthview-feed` and asks `GET http://wealthview:8080/api/feed/account` or `/api/feed/plan` with the header `Authorization: Bearer <key>`. Through a proxy both answer 404.
