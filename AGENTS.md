# AGENTS.md

Rules for coding agents. The guide for people is [CONTRIBUTING.md](CONTRIBUTING.md). How it is built: [docs/DESIGN.md](docs/DESIGN.md).

- `server/` (Fastify, SQLite), `web/` (React), `shared/` (types and rules used by both sides), `web/android/` (Kotlin shell).
- While you work, run only the tests you touch (`npx vitest run <file>`). Before a pull request, run these once: `npm run typecheck`, `npm run lint`, `npm test`.
- After changing the API or the demo, run `npm run mocks` and commit what it writes.
- Never put real data in the repository: no amounts, account numbers, addresses, keys, names or files of a person. Make them up.
- Numbers the user sees must not change by accident. `npm run compare` shows the difference from an older version.
- Never edit a released migration. Add a new one.
- A bug is fixed when a test failed before and passes after.
- Simple solutions, no duplicate code, short and plain words in the app, explanations behind the "i".
