# Taskora

English · [Français](README.fr.md)

**Self-hosted open-source** kanban boards (React, TypeScript, Fastify, PostgreSQL, Docker).

<p align="center">
  <img src="./brand/lockup.png" alt="Taskora" width="280" />
</p>

| | |
|--|--|
| **Organization** | SigmaQuantSystems |
| **Maintainer** | [Gaetan-PRUVOT-SQS](https://github.com/Gaetan-PRUVOT-SQS) |
| **Repository** | https://github.com/Gaetan-PRUVOT-SQS/Taskora |
| **License** | [Apache-2.0](./LICENSE) |

---


## Why Taskora?

- **Kanban first**: boards, lists, cards, drag-and-drop
- **Self-hosted**: you keep control of infrastructure and data
- **Stack**: React, TypeScript, Fastify, PostgreSQL, Docker
- **Open source**: Apache 2.0 license

## Stack

- Front-end: React, TypeScript strict (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`)
- API: Fastify
- Database: PostgreSQL
- Deploy: Docker / Docker Compose

## Quick start

You need Node.js 22 (see `.nvmrc`) and npm. Docker is enough to run the whole stack. Without Docker, use PostgreSQL 16, or the PGlite mode below.

The server will not start if `JWT_SECRET` is missing, too short (less than 32 random bytes) or still an example value. There is no default: every instance needs its own secret, kept out of the repository.

### With Docker

```bash
cp .env.example .env
# generate the JWT secret and paste it into .env (JWT_SECRET=...)
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
docker compose up --build
```

1. Open http://localhost:8080.
2. The API listens on port 3001. Health check: http://localhost:3001/api/health.
3. The frontend container proxies `/api/` and `/ws` to the backend.

Instance backup (`GET /api/backup`) is limited to instance admins. Grant the role to an existing account with `docker compose exec backend node src/cli/admin.js grant you@example.com`. See [docs/POSTGRES.md](./docs/POSTGRES.md#backup).

### Without Docker

```bash
cp .env.example .env
# same JWT_SECRET generation, pasted into .env
npm ci
```

Database, pick one:

- PostgreSQL 16 already installed: create the `taskora` user and database, and keep `DATABASE_URL=postgresql://taskora:taskora@127.0.0.1:5432/taskora` in `.env`.
- Postgres only, through Docker: `docker compose up -d postgres` (same URL).
- No Postgres server: in `.env`, set `DB_DRIVER=pglite`. The database lives in memory for the life of the backend process.

Then, in two terminals:

```bash
npm run dev:backend
npm run dev:frontend
```

1. Open http://localhost:5173.
2. Vite forwards `/api` and `/ws` to http://localhost:3001.
3. Grant the admin role with `npm run admin --workspace=taskora-backend -- grant you@example.com`.

## Interface

Login screen, board list, kanban board and card detail.

<p>
  <img src="./docs/screenshots/login.png" alt="Taskora login screen" width="720" />
</p>
<p>
  <img src="./docs/screenshots/boards.png" alt="Board list" width="720" />
</p>
<p>
  <img src="./docs/screenshots/board.png" alt="Kanban board with four columns" width="720" />
</p>
<p>
  <img src="./docs/screenshots/card.png" alt="Card detail" width="720" />
</p>

## TypeScript

The frontend is checked with `tsc` and no emit (`frontend/tsconfig.json`).

```bash
npm run typecheck
```

## Tests

Node.js 22, from `.nvmrc`.

```bash
npm run lint
npm run test:unit
npm run test:functional
npm run test:e2e
npm run test:e2e:dnd
npm run test:coverage
npm run test:pipeline
```

`npm run test:unit` runs the backend unit tests with `node --test` on PGlite, then the frontend unit tests with Vitest.

`npm run test:functional` runs the API tests. They need PostgreSQL 16: `TEST_DATABASE_URL` when it is already set, otherwise `scripts/test-db.sh` (Docker, or a local binary on `127.0.0.1:55432`). Vitest screen tests follow and do not use a database.

`npm run test:e2e` runs Cypress (auth, boards, cards). With `TEST_DATABASE_URL`, the API uses PostgreSQL. Without it, the API uses PGlite. The API listens on port 3101 and Vite on 5174. Those ports must be free.

`npm run test:e2e:dnd` runs the Playwright drag-and-drop check. If nothing is listening, the script starts the backend on PGlite at port 3001 and Vite at port 5173.

`npm run test:coverage` runs the backend tests under c8 and the frontend Vitest tests with coverage. The line gate is 90% (backend in `.c8rc.json`, frontend in `frontend/vite.config.js`). With `TEST_DATABASE_URL`, the backend uses PostgreSQL. Without it, the backend uses PGlite and `SEC-CLI-04` fails, because that case needs Postgres. `npm run test:pipeline` sets the URL before this stage.

`npm run test:pipeline` runs lint, typecheck, unit tests, functional tests, Cypress, coverage, Cypress again, Playwright, then diff-cover at 90% on the changed lines. Locally, Postgres comes from `scripts/test-db.sh`.

Last full run of that pipeline: 92.96% backend lines (4016/4320) and 93.88% frontend lines (937/998). Diff-cover: 97%.

## Continuous integration

`.github/workflows/test-pipeline.yml` runs on pull requests, pushes to `main`, and `workflow_dispatch`. It provides PostgreSQL 16, installs dependencies, Cypress and Chromium, then runs the same stages as `npm run test:pipeline`, and finishes with `npm run build`.

## Security

The process will not start if `JWT_SECRET` is missing, shorter than 32 random bytes, or still an example value. There is no default secret.

Application routes read a Bearer token. They do not use a session cookie.

The GitHub OAuth callback requires a one-time `state`, compared in constant time with the HttpOnly cookie `taskora_oauth_state` (`SameSite=Lax`, path `/api/auth/oauth`). That check stops another site from finishing a login started in the user's browser.

The API sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy: default-src 'none'` on `/api/`. The frontend nginx repeats those headers and adds its own CSP.

## License

[Apache License 2.0](./LICENSE)
