# Contributing

Bug reports, ideas and code are welcome. For anything larger, open an issue first, so nobody's work is wasted.

**Never put real data in this repository**: no amounts, account numbers, addresses, keys, names or files of a real person, not even in tests or screenshots. Make them up.

## Getting started

You need Node.js 24, and `openssl` for the mailbox tests (on Windows it comes with Git, in `Git\usr\bin`). The npm workspaces are `shared` (types and rules used by both sides), `server` (Fastify, SQLite) and `web` (React).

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
| `npm run images` | regenerates the images in the README and the guides from the demo |
| `npm run screenshots` | opens every page with demo data and takes screenshots (run `npx playwright install chromium` first) |
| `npm run mocks` | regenerates the responses used by the web tests from the demo, after an API change |
| `npm run bench`, `npm run compare` | measures speed with a large portfolio; checks that the numbers match an older version |
| `npm run third-party` | updates the list of packages and licenses after a package change |
| `npm run android:build` | makes a debug build of the Android app (JDK 21, Android SDK) |

## Rules

- Keep it small and simple. A bug fix comes with a test that failed before.
- Numbers must never change by accident. Say in the pull request which ones change and why.
- Never edit a released migration. Add a new one.
- Text in the app: short, plain words. Explanations go behind the "i".
- Your contribution is licensed under the project's license, the AGPL 3.0.
