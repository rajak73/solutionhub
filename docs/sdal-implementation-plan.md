# SDAL implementation plan (BRD v1.1, Phase 6 from v1.2)

Source of truth: *BRD: Single-Device Account Lock System*, v1.1 (14 Oct 2026).
Where the master prompt and the BRD disagree, the BRD wins; conflicts are listed at the end.

## Step 0: what exists

The repo is a Next.js 16 (App Router) + TypeScript + Tailwind v4 app. Before this work it ran
BRD v1.0 on SQLite (commit `6de0546`).

| Area | What exists (paths) | Decision | Reason |
| --- | --- | --- | --- |
| Framework | Next.js 16.4, React 19, Tailwind 4, Cache Components on (`next.config.ts`) | **Reuse** | Modern, already serving UI + server code; Route Handlers cover the REST API in BRD 8.4 |
| Database | SQLite via `better-sqlite3` (`src/lib/db.ts`) | **Replace** with PostgreSQL 16 | BRD 8.1/NFR-08: multi-node, real row locks (`SELECT … FOR UPDATE`) |
| Migrations | Inline `CREATE TABLE IF NOT EXISTS` in `db.ts` | **Replace** | Versioned SQL files in `db/migrations`, runner `scripts/migrate.mjs` |
| Users table | `users` with status, role, TOTP | **Extend** | Add `must_set_password`, `created_by`, `username`, nullable `password_hash` (FR-65, 8.2) |
| Login / sessions | Opaque DB session cookie, 7 days (`src/lib/session.ts`) | **Extend** | BRD FR-41: 15-min access token (Redis) + 7-day refresh token (Postgres hash) rotated on every use; refresh runs in `src/proxy.ts` |
| Password hashing | argon2id via `@node-rs/argon2` (`src/lib/password.ts`) | **Reuse** | Already argon2id (NFR-01) |
| Signup | `/signup` page, `signup` server action, CTAs on home/nav/footer | **Remove** | BRD rule: no self-signup (FR-60, AC-15) |
| Social / OAuth login | None | n/a | Nothing to remove; guarded by AC-15 test |
| Email | `src/lib/mailer.ts` (outbox table + optional Resend) | **Extend** | Driver interface: `console` (dev/test, keeps bodies), `resend`, `smtp` |
| Redis / cache | None | **Build new** | Access tokens, session liveness, rate limits, IP cache (24 h), Tor list, pub/sub |
| Realtime | SSE route polling SQLite every 2 s | **Extend** | Same SSE channel, now driven by Redis pub/sub (works across nodes) with a slow DB fallback |
| Admin panel | `/admin` (locks, users, IP rules, audit, outbox) + TOTP 2FA | **Extend** | Add access-request queue, direct create, resend setup link |
| Roles | `users.role` (`USER`/`ADMIN`) | **Reuse** | |
| Rate limiting | SQLite `auth_failures` table | **Replace** | Redis counters; adds CAPTCHA step before temporary block (FR-50) |
| CAPTCHA | None | **Build new** | Provider interface: Cloudflare Turnstile, plus `mock` for dev/tests |
| Audit log | Append-only SQLite table + triggers | **Port** | Same rules as Postgres triggers (FR-52) |
| IP intelligence | `src/lib/ip-intel.ts` (lists, Tor, ip-api, IPQS) | **Extend** | Adapter interface + `mock` adapter for tests; cache and Tor list move to Redis |
| Fingerprint | Own collector (`src/lib/device-client.ts`) | **Reuse** | BRD says "e.g. FingerprintJS". FingerprintJS v4+ is BSL-licensed, so the in-house hash of the same signals avoids a licence question |
| Tests | Ad-hoc Playwright scripts outside the repo | **Build new** | Vitest (unit + integration against real Postgres/Redis), `@playwright/test` (AC-01..AC-21) |
| Docker | None | **Build new** | `docker-compose.yml`: Postgres 16 + Redis 7 (host ports 54329 / 63799, since the dev Mac already runs its own on the defaults) |

## Final stack

- Next.js 16 App Router: UI, Route Handlers for every BRD 8.4 endpoint (under `/api`), Server Actions only for admin-panel forms
- PostgreSQL 16 with `pg` and plain SQL migrations
- Redis 7 with `ioredis`
- argon2id (`@node-rs/argon2`), TOTP (RFC 6238, own implementation), `qrcode`
- SSE for `force_logout` (allowed by FR-23), Redis pub/sub fan-out
- Vitest + `@playwright/test` (runs on the installed Google Chrome)

## Tasks by phase

**Phase 1: core auth and provisioning**
1. Docker Compose, `.env.example`, migration runner, schema `001` (all BRD 8.2 tables)
2. `pg` pool, Redis client, transaction helper; port audit, mailer, rate limits
3. Remove `/signup`, signup action and every signup CTA; login page = email/username + password only (FR-60)
4. Request-access form: email OTP (10 min, 5 tries), optional mobile OTP, CAPTCHA, 3/IP/hour, one open request per email/mobile (FR-61..63)
5. Admin: access-request queue, approve/reject with note, direct create, resend setup link (FR-64..67)
6. Set-password page (FR-67/68) and forgot/reset password (FR-69); password policy (≥10 chars, common-password list, optional HIBP check)
7. `npm run create-admin`: creates the first admin and prints a set-password link (the admin never types a password into the CLI)

**Phase 2: device binding and lock**
1. Port the BRD 8.3 algorithm to Postgres with `SELECT … FOR UPDATE` on the user row
2. Access/refresh tokens: access in Redis (15 min), refresh hashed in `sessions` (7 days), rotated on use, reuse detection, refresh refused for `LOCKED`/`BANNED` (FR-40..42)
3. Set-password binds the device (FR-68); reset never touches the device (FR-69)

**Phase 3: network check**
1. Provider adapters (`ipqs`, `ip-api`, `mock`), Tor list in Redis (hourly), 24 h verdict cache in Redis, allow/block lists, fail-closed switch
2. Apply to login, access request, OTP, set-password, forgot/reset, refresh (FR-03); 403 + generic message; blocked page

**Phase 4: admin panel**
1. Lock queue with evidence and actions (FR-30..33), IP rules (FR-35), audit viewer with provisioning events

**Phase 5: realtime and hardening**
1. Redis pub/sub force logout ≤ 5 s; unlock-request form; FR-04 re-check; NFR-12 metrics + spike alert; CSRF (Origin check on every cookie-authenticated POST), CSP, HSTS
2. Unit, integration and Playwright suites; AC-01..AC-21 pass; final report

**Phase 6: task workspace (BRD v1.2 §7H, FR-80..92)**
1. Migration `002`: `prompt_templates` (immutable versions), `tasks`, `task_generations`, `task_responses`, `ai_calls`, `usage_limits`; seed "General task – v1"
2. AI provider layer (`src/lib/ai`): Anthropic SDK (streaming, effort, refusal fallback), mock adapter, price table
3. BullMQ queue + separate worker (3 retries, exponential backoff, 10-min timeout, `FAILED`); live output via Redis pub/sub → SSE
4. Expert dashboard, new-task dialog, task page (stream, response, review, notes, copy, regenerate, cancel, retry)
5. Limits (daily per expert, monthly budget, 80%/100% alerts), admin Prompt templates + AI usage tabs, audit events
6. Tests for AC-22..AC-32; README, DEPLOY.md, final report

## Assumptions

- No production data exists yet (dev databases only), so no user migration is needed.
- The login ID is the email; an admin may also set an optional username (FR-70 Should).
- Mobile numbers default to India (+91) with a country picker. Mobile OTP is off by default (`MOBILE_OTP_ENABLED`); the SMS driver is console-only until an SMS provider is chosen.
- CAPTCHA: Cloudflare Turnstile in production. Dev and tests use the `mock` provider.
- A password reset revokes existing sessions (standard practice); it never changes the bound device or unlocks the account.
- After a reset the user logs in normally (no auto-login), so AC-21's "logs in there" goes through the 8.3 lock check.
- After set-password, the owner gets an "account active on this device" email (BRD §10 mitigation for forwarded links).
- `console` mail driver stores full bodies in `email_outbox` for dev/tests. Real drivers store metadata only, so raw set/reset tokens and OTPs are never at rest (rule 10).

## Deviations and conflicts

| Item | BRD | Master prompt | Chosen |
| --- | --- | --- | --- |
| Realtime transport | "WebSocket/SSE" (FR-23) | Phase 5 says WebSocket | **SSE** at `GET /api/auth/ws` (BRD allows it; Route Handlers can't upgrade to WebSocket) |
| Default stack | — | NestJS + Prisma "if repo is empty" | Repo isn't empty and Next.js is usable, so **Next.js Route Handlers + `pg`** |
| API paths | `/auth/...`, `/admin/...` | same | Served under `/api/...` (e.g. `/api/auth/login`); the mapping table is in the README |
| Task jobs (v1.2) | BullMQ "e.g." (NFR-14) | BullMQ | **BullMQ** worker as its own process (`npm run worker`, compose `worker` service) |
| Review provider (FR-92) | Anthropic or another paid provider | second slot | Interface + `REVIEW_PROVIDER` slot; only the Anthropic adapter exists until a provider is chosen |
| Review effort | template has one effort field | — | Generation uses the template's effort; review uses `AI_REVIEW_EFFORT` (default medium) |
| Fingerprint library | "e.g. FingerprintJS" | `@fingerprintjs/fingerprintjs` | In-house collector (same signals, no BSL licence) |
