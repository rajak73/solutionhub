# SolutionHub

Problems, explanations and golden solutions, behind the **Single-Device Account Lock (SDAL)**:
every account is created by an admin, works on exactly one browser, and locks the moment
it's used anywhere else. Logins from VPNs, proxies, Tor and data centres are refused.

Logged-in experts also get a **task workspace** (BRD v1.2 §7H): enter a Task ID, Claude drafts
the work in the background and streams it to the page, the expert pastes their own response and a
second model reviews it.

Spec: BRD *Single-Device Account Lock System* v1.2 ([`docs/BRD-Single-Device-Account-Lock.md`](docs/BRD-Single-Device-Account-Lock.md)). Build decisions:
[`docs/sdal-implementation-plan.md`](docs/sdal-implementation-plan.md). Status of every
requirement: [`docs/sdal-final-report.md`](docs/sdal-final-report.md).

## Stack

Next.js 16 (App Router, Route Handlers, `src/proxy.ts`) · PostgreSQL 16 · Redis 7 ·
argon2id · SSE for force logout and task streaming · BullMQ worker + Anthropic SDK ·
Vitest + Playwright.

## Run it locally

Needs Node 22+, Docker (OrbStack or Docker Desktop) and Google Chrome (for the e2e tests).

```bash
npm install
cp .env.example .env.local          # defaults work for local dev
docker compose up -d --wait         # Postgres on :54329, Redis on :63799
npm run db:migrate
npm run db:seed                     # "General task – v1" prompt template
npm run dev                         # http://localhost:3000 + the AI worker
```

`npm run dev` starts the web server and the AI job worker together (`npm run worker` runs the
worker alone). `.env.example` sets `AI_MOCK=true`, so tasks use a built-in mock model and no API
key is needed. To use Claude, set `AI_MOCK=false` and `ANTHROPIC_API_KEY`.

### Create the first admin

Accounts can't sign themselves up, so the first admin comes from the CLI:

```bash
npm run create-admin -- --email you@example.com --name "Your Name" --phone +919876543210
```

It prints a one-time set-password link (valid 24 h). **Open it in the browser you'll use for
admin work**: that browser becomes the account's only device. Then open `/admin` and scan the
QR code with an authenticator app (2FA is required for the admin panel).

The same command promotes an existing account to admin.

### How people get accounts

1. They fill in **Request access** (`/request-access`): name, email, mobile, optional
   organisation/reason, a 6-digit email code and a CAPTCHA.
2. An admin approves it under **Admin → Access requests** (or creates the account directly
   under **Add account**).
3. They get a set-password link by email. The browser they set it in becomes their device.

In development, emails aren't delivered: they show up under **Admin → Email outbox**
(`MAIL_DRIVER=console`).

**Deploying to production:** see [`DEPLOY.md`](DEPLOY.md) (VPS + Nginx + Cloudflare, Docker
Compose with Postgres, Redis, daily backups and cleanup, go-live checklist).

## Configuration

Every setting is in [`.env.example`](.env.example) with its default. Before going live:

| Setting | Why |
| --- | --- |
| `TRUSTED_IP_HEADER` | **Required in production** (the server refuses to start without it), e.g. `cf-connecting-ip`. Production also requires `TRUSTED_PROXY_CIDRS` (the proxy addresses allowed to send that header). |
| `IP_PROVIDER=ipqs` + `IPQS_API_KEY` | ip-api.com (the default) is free for non-commercial use only and misses residential proxies. |
| `MAIL_DRIVER=resend` or `smtp` | Real email delivery. |
| `CAPTCHA_PROVIDER=turnstile` + keys | The default `mock` CAPTCHA is a plain checkbox for development. Set this **before** `npm run build`: login and request-access pages are prerendered with it. |
| HTTPS | Terminate TLS in front of the app; HSTS is sent in production. |
| `ANTHROPIC_API_KEY`, `AI_MOCK=false` | Task workspace. The key stays in server env only (never sent to browsers or logged). Production refuses to start with `AI_MOCK=true`. |
| `AI_MONTHLY_BUDGET`, `AI_DAILY_TASK_LIMIT` | Starting AI limits; admins change them under **Admin → AI usage**. |
| AI worker | Run `npm run worker` next to the app (the production compose file has a `worker` service). Without it, tasks stay `QUEUED`. |

Always start the app with `npm start` (production) or `npm run dev`. Both run `server.mjs`, which
works out the client IP and strips every client-supplied forwarding header. Plain `next start`
isn't supported: the app can't tell who's calling, so it refuses every login (fail closed).

Run `npm run db:cleanup` daily (cron). It removes audit rows older than 12 months (FR-52) and
expired codes, links and sessions.

## Tests

```bash
npm test                    # everything below, in order
npm run test:unit           # 83 service/unit tests against real Postgres + Redis
                            #   RUN_NETWORK_TESTS=1 adds 2 live Cloudflare Turnstile checks
npm run build
npm run test:integration    # 66 HTTP tests: every API endpoint + security/production checks
npm run test:e2e            # 32 Playwright tests: AC-01..AC-32 in real browsers
```

Suites use their own databases (`sdal_unit`, `sdal_test`, `sdal_e2e`) and Redis DBs 1–3, the
mock IP provider, the mock CAPTCHA, the console mailer and the mock AI adapter (`AI_MOCK=true`), so
they never call paid APIs. Each suite starts its own AI worker.
`docker compose up -d` must be running.

CI (`.github/workflows/ci.yml`) runs lint, unit tests, the build, `tsc --noEmit` and the
integration tests on every push and pull request, with Postgres and Redis as service containers.
The Playwright suite runs when the workflow is started by hand (Actions → CI → Run workflow).

## API

BRD §8.4 paths are served under `/api`:

| BRD | Here |
| --- | --- |
| `POST /auth/login` · `/auth/refresh` · `/auth/logout` | `POST /api/auth/login` · `/api/auth/refresh` · `/api/auth/logout` |
| `GET /auth/ws` | `GET /api/auth/ws` (Server-Sent Events, `event: force_logout`) |
| `POST /auth/unlock-request` · `/auth/set-password` · `/auth/forgot-password` · `/auth/reset-password` | same under `/api/auth/` |
| `POST /access-requests/otp` · `POST /access-requests` | `/api/access-requests/otp` · `/api/access-requests` |
| `GET /admin/access-requests` · `POST …/{id}/approve` · `POST …/{id}/reject` | `/api/admin/access-requests…` |
| `POST /admin/users` · `POST /admin/users/{id}/resend-setup` · `POST /admin/users/{id}/reset-device` | `/api/admin/users…` (+ `GET /api/admin/users?q=`) |
| `GET /admin/locks` · `POST /admin/locks/{id}/resolve` | `/api/admin/locks…` |
| `GET/POST/DELETE /admin/ip-rules` · `GET /admin/audit` | `/api/admin/ip-rules` · `/api/admin/audit` |
| (2FA) | `GET /api/admin/2fa/setup` · `POST /api/admin/2fa/verify` |
| (tasks, §7H) | `GET/POST /api/tasks` · `GET/PATCH /api/tasks/{id}` · `GET /api/tasks/{id}/events` (SSE) · `POST /api/tasks/{id}/responses` · `…/regenerate` · `…/cancel` · `…/retry` · `GET /api/task-templates` |
| (admin AI) | `GET/POST/PUT /api/admin/prompt-templates` · `GET /api/admin/ai-usage` · `GET/PUT /api/admin/usage-limits` |

Responses are JSON: success has `ok: true`; errors are `{ code, error, fields? }` with the BRD
status codes (401, 403 `IP_BLOCKED`, 423 `ACCOUNT_LOCKED`, 429). Every POST needs a same-site
`Origin` header (CSRF), and admin endpoints need an admin session that passed 2FA.

## Project layout

```
db/migrations/           SQL migrations (npm run db:migrate)
server.mjs, server/       app server: client-IP resolution (NFR-02), production env guard
scripts/                 migrate, seed, create-admin, cleanup, scheduler, dev (app + worker)
deploy/                  nginx (Cloudflare-only, real IP), backup/restore, compose.sh
Dockerfile, docker-compose.prod.yml   production image and stack
src/proxy.ts             token refresh + IP re-check before every request
src/lib/                 services: auth-service, device-binding, session, provisioning,
                         ip-intel, rate-limit, otp, password, mailer, admin-service, …
src/lib/ai/              AI providers: anthropic, mock, pricing
src/lib/tasks/           task service, queue, runner, limits, templates, live events, admin usage
src/worker/              BullMQ worker (npm run worker)
src/app/api/             Route Handlers for BRD §8.4
src/app/(pages)          home, login, request-access, set/forgot/reset-password, locked, blocked, admin, tasks
tests/unit|integration|e2e
```
