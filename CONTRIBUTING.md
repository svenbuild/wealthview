# Contributing

Bug reports and ideas are welcome, code too. For anything larger open an issue first, so nobody works in vain.

**Never put real data into this repository**: no amounts, account numbers, addresses, keys, names or files of a real person, also not in tests or screenshots. Invent them.

## Getting started

Node.js 24, and `openssl` for the tests of the mailbox (on Windows it comes with Git, in `Git\usr\bin`). npm workspaces: `shared` (types and rules both sides use), `server` (Fastify, SQLite), `web` (React).

```sh
npm ci
npm run demo          # http://localhost:8080 with demo data, password "demo"
npm run dev:web       # web app with hot reload, uses the server on port 8080
npx vitest run <file> # the tests you touch
npm run typecheck && npm run lint && npm test   # before a pull request
```

How it is built and why: [docs/DESIGN.md](docs/DESIGN.md). A new source is one folder in `server/src/connectors`.

| Command | What it does |
| --- | --- |
| `npm run images` | makes the pictures of the README and the guides anew, from the demo |
| `npm run screenshots` | opens every page with demo data and takes pictures (`npx playwright install chromium` first) |
| `npm run mocks` | writes the answers the web tests use anew from the demo, after a change of the API |
| `npm run bench`, `npm run compare` | time with a large portfolio; the same numbers as an older version |
| `npm run third-party` | writes the list of packages and licenses after a change of packages |
| `npm run android:build` | debug build of the Android app (JDK 21, Android SDK) |

## Rules

- Small and simple. A bug fix comes with a test that failed before.
- A number must never change by accident: say in the pull request which ones do and why.
- Migrations that were released are never edited; add a new one.
- Texts in the app: plain words, short. Explanations go behind the "i".
- Your contribution is under the license of the project, the AGPL 3.0.
