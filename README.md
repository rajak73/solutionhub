# SolutionHub

Problems, explanations and golden solutions, behind the **Single-Device Account Lock (SDAL)**:
every account is created by an admin, works on exactly one browser, and locks the moment
it's used anywhere else. Logins from VPNs, proxies, Tor and data centres are refused.

Spec: BRD *Single-Device Account Lock System* v1.1. Build decisions:
[`docs/sdal-implementation-plan.md`](docs/sdal-implementation-plan.md). Status of every
requirement: [`docs/sdal-final-report.md`](docs/sdal-final-report.md).

## Stack

Next.js 16 (App Router, Route Handlers, `src/proxy.ts`) · PostgreSQL 16 · Redis 7 ·
argon2id · SSE for force logout · Vitest + Playwright.

## Run it locally

Needs Node 22+, Docker (OrbStack or Docker Desktop) and Google Chrome (for the e2e tests).

```bash
npm install
cp .env.example .env.local          # defaults work for local dev
docker compose up -d --wait         # Postgres on :54329, Redis on :63799
npm run db:migrate
npm run dev                         # http://localhost:3000
```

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
| `TRUSTED_IP_HEADER` | **Required in production** (the server refuses to start without it), e.g. `cf-connecting-ip`. Optionally pin your proxies with `TRUSTED_PROXY_CIDRS`. |
| `IP_PROVIDER=ipqs` + `IPQS_API_KEY` | ip-api.com (the default) is free for non-commercial use only and misses residential proxies. |
| `MAIL_DRIVER=resend` or `smtp` | Real email delivery. |
| `CAPTCHA_PROVIDER=turnstile` + keys | The default `mock` CAPTCHA is a plain checkbox for development. Set this **before** `npm run build`: login and request-access pages are prerendered with it. |
| HTTPS | Terminate TLS in front of the app; HSTS is sent in production. |

Always start the app with `npm start` (production) or `npm run dev`. Both run `server.mjs`, which
works out the client IP and strips every client-supplied forwarding header. Plain `next start`
isn't supported: the app can't tell who's calling, so it refuses every login (fail closed).

Run `npm run db:cleanup` daily (cron). It removes audit rows older than 12 months (FR-52) and
expired codes, links and sessions.

## Tests

```bash
npm test                    # everything below, in order
npm run test:unit           # 60 service/unit tests against real Postgres + Redis
                            #   RUN_NETWORK_TESTS=1 adds 2 live Cloudflare Turnstile checks
npm run build
npm run test:integration    # 44 HTTP tests: every API endpoint + security/production checks
npm run test:e2e            # 19 Playwright tests: AC-01..AC-21 in real browsers
```

Suites use their own databases (`sdal_unit`, `sdal_test`, `sdal_e2e`) and Redis DBs 1–3, the
mock IP provider, the mock CAPTCHA and the console mailer, so they never call paid APIs.
`docker compose up -d` must be running.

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

Responses are JSON: success has `ok: true`; errors are `{ code, error, fields? }` with the BRD
status codes (401, 403 `IP_BLOCKED`, 423 `ACCOUNT_LOCKED`, 429). Every POST needs a same-site
`Origin` header (CSRF), and admin endpoints need an admin session that passed 2FA.

## Project layout

```
db/migrations/           SQL migrations (npm run db:migrate)
server.mjs, server/       app server: client-IP resolution (NFR-02), production env guard
scripts/                 migrate, create-admin, cleanup, scheduler
deploy/                  nginx (Cloudflare-only, real IP), backup/restore, compose.sh
Dockerfile, docker-compose.prod.yml   production image and stack
src/proxy.ts             token refresh + IP re-check before every request
src/lib/                 services: auth-service, device-binding, session, provisioning,
                         ip-intel, rate-limit, otp, password, mailer, admin-service, …
src/app/api/             Route Handlers for BRD §8.4
src/app/(pages)          home, login, request-access, set/forgot/reset-password, locked, blocked, admin
tests/unit|integration|e2e
```
