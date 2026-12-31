# AGENTS.md

Rules for coding agents. What people read: [CONTRIBUTING.md](CONTRIBUTING.md), and how it is built: [docs/DESIGN.md](docs/DESIGN.md).

- `server/` (Fastify, SQLite), `web/` (React), `shared/` (types and rules both sides use), `web/android/` (Kotlin shell).
- While you work run only the tests you touch (`npx vitest run <file>`). Before a pull request once: `npm run typecheck`, `npm run lint`, `npm test`.
- After a change of the API or the demo: `npm run mocks`, and commit what it writes.
- Never put real data into the repository: no amounts, account numbers, addresses, keys, names or files of a person. Invent them.
- A number the user sees must not change by accident. `npm run compare` shows the difference to an older version.
- Never edit a migration that was released; add a new one.
- A bug is fixed when a test failed before and passes after.
- Simple solutions, no code twice, plain short words in the app, explanations behind the "i".
