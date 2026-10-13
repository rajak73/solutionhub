# SDAL v1.1: final report

Implementation of *BRD: Single-Device Account Lock System* v1.1 (14 Oct 2026).
Build decisions and deviations: [`sdal-implementation-plan.md`](sdal-implementation-plan.md).

**Test results (all passing):** 48 unit/service tests · 30 HTTP integration tests (every §8.4
endpoint against `next start`, real Postgres + Redis) · 19 Playwright end-to-end tests covering
AC-01..AC-21 in Chrome.

Status key: **Done** = built and covered by a passing test · **Partial** = built, but with a
limit noted · **Not done**.

## Functional requirements

| ID | Status | Where / notes |
| --- | --- | --- |
| FR-01 | Done | `ip-intel.ts` `checkIp`, runs in `networkGate` before credentials are read |
| FR-02 | Done | 403 `IP_BLOCKED`, generic message; `/blocked` page |
| FR-03 | Done | login, access request, OTP, set-password, forgot/reset, refresh, unlock request |
| FR-04 | Done | `proxy.ts` → `recheckSessionIp`: on IP change immediately, otherwise every 15 min; ends the session, never locks |
| FR-05 | Done | allow rules (Postgres `cidr >>= inet`) checked first |
| FR-06 | Done | verdicts cached 24 h in Redis; `IP_FAIL_CLOSED` (default on) |
| FR-10 | Done | `device-binding.ts` step 7 |
| FR-11 | Done | `device` cookie HttpOnly, SameSite=Strict, 400 days (Secure in production); IndexedDB mirror restores it |
| FR-12 | Done | token hash must match the bound device |
| FR-13 | Done | `FINGERPRINT_DRIFT` |
| FR-20 | Done | lock only after a correct password + unknown/missing token |
| FR-21 | Done | wrong passwords only feed rate limits |
| FR-22 | Done | status `LOCKED`, every session revoked, new login refused |
| FR-23 | Done | SSE `GET /api/auth/ws` + Redis pub/sub; measured < 1 s in e2e (target 5 s). SSE, not WebSocket (allowed by FR-23) |
| FR-24 | Done | 423 "Account locked. Contact support." from every device, audited |
| FR-25 | Done | `lock_events`: both UAs, fingerprints, IPs, location |
| FR-26 | Done | lock email (and unlock email) |
| FR-30 | Done | Admin → Locked accounts, newest first, with evidence |
| FR-31 | Done | Unlock / Unlock + reset / Keep / Ban |
| FR-32 | Done | note required (≥ 3 chars), audited with admin ID |
| FR-33 | Done | Users → Reset device |
| FR-34 | Done | unlock-request form on `/locked`, shown on the lock card |
| FR-35 | Done | IP rules tab + API |
| FR-40 | Done | one live session per account; a new login from the bound device replaces the old one |
| FR-41 | Done | access token 15 min (Redis), refresh 7 days (hash in Postgres), rotated on every use, bound to the device; reusing an old refresh token revokes the session |
| FR-42 | Done | refresh refused for `LOCKED`/`BANNED` and for sessions whose device was reset |
| FR-50 | Partial | 5/account or 20/IP failures → CAPTCHA, 10/40 → 15-min block. **Turnstile is wired but untested with real keys** (tests use the mock provider) |
| FR-51 | Done | all listed events, plus provisioning events |
| FR-52 | Done | Postgres triggers block UPDATE, TRUNCATE and early DELETE; `npm run db:cleanup` removes rows > 12 months (**schedule it with cron**) |
| FR-60 | Done | login = email/username + password; no signup, no social login |
| FR-61 | Done | required/optional fields as specified, +91 default, CAPTCHA, 3 per IP per hour, network check |
| FR-62 | Partial | email OTP done (10 min, 5 attempts). Mobile OTP (Should) is built behind `MOBILE_OTP_ENABLED`, but **SMS only prints to the server log** until an SMS provider is chosen |
| FR-63 | Done | one PENDING per email and per mobile (unique partial indexes); existing accounts get the same answer plus an email pointer |
| FR-64 | Done | Access requests tab: Approve / Reject with note, audited |
| FR-65 | Done | account `ACTIVE`, no password, no device, `must_set_password`; set-password email; optional rejection email |
| FR-66 | Done | Add account tab + `POST /api/admin/users` |
| FR-67 | Done | 256-bit token, hash only, single use, 24 h; resend invalidates the old link; admins never see passwords |
| FR-68 | Done | ≥ 10 chars, 10k common-password list, email-name check, optional HIBP; binds the device and logs in |
| FR-69 | Done | reset link 1 h; changes only the password; refused while locked; another device still locks (AC-21) |
| FR-70 | Done | email is the login ID; optional admin-chosen username |

## Non-functional requirements

| ID | Status | Notes |
| --- | --- | --- |
| NFR-01 | Done | argon2id; device/refresh/set/reset tokens and OTPs stored as SHA-256; HSTS in production. TLS is terminated by your load balancer/CDN |
| NFR-02 | Done | `TRUSTED_IP_HEADER`. **Must be set in production**, otherwise `X-Forwarded-For` can be spoofed |
| NFR-03 | Done | admin role + TOTP 2FA (re-checked every 12 h); admin changes rate limited (30/min) and audited |
| NFR-04 | Done | Origin check on every POST/DELETE, Server Action origin checks, CSP (`connect-src 'self'`) |
| NFR-05 | Partial | **Not load-tested.** A login does one Postgres transaction plus cached Redis lookups; the IP provider has a 3 s timeout |
| NFR-06 | Done | < 1 s measured |
| NFR-07 | n/a | deployment concern |
| NFR-08 | Done | sessions, access tokens, rate limits, caches and pub/sub live in Redis/Postgres, so any node can revoke |
| NFR-09 | Partial | privacy notice at `/privacy`, fingerprints hashed, 12-month audit retention. **Needs legal review** against the DPDP Act |
| NFR-10 | Done | locked, blocked and session-ended messages say what happened and what to do |
| NFR-11 | Partial | e2e runs in Chrome only. Firefox/Safari/iPad are simulated by user agent, not real engines |
| NFR-12 | Partial | admin Overview: logins, binds, locks, IP blocks, provider p95 latency and errors, lock-spike banner. **No external alerting** (email/pager) yet |

## Acceptance criteria

All 21 pass in `tests/e2e/sdal.spec.ts` (and most also in the integration suite).

| AC | Status | | AC | Status |
| --- | --- | --- | --- | --- |
| AC-01 first login binds | Done | | AC-12 simultaneous first logins | Done |
| AC-02 same browser again | Done | | AC-13 admin actions audited | Done |
| AC-03 tablet locks, laptop out < 5 s | Done | | AC-14 IP → VPN mid-session | Done |
| AC-04 Firefox on same laptop | Done | | AC-15 no signup / social login | Done |
| AC-05 incognito | Done | | AC-16 request with verified OTP | Done |
| AC-06 5 wrong passwords | Done | | AC-17 "already pending" | Done |
| AC-07 locked → bound device refused | Done | | AC-18 approve → no password + email + audit | Done |
| AC-08 Unlock | Done | | AC-19 set-password binds, single use | Done |
| AC-09 Unlock + reset | Done | | AC-20 expired link | Done |
| AC-10 VPN/Tor refused before password | Done | | AC-21 reset elsewhere then login locks | Done |
| AC-11 allow list | Done | | | |

## Files

- **New:** `docker-compose.yml`, `db/migrations/001_init.sql`, `scripts/{migrate,create-admin,cleanup}.mjs`,
  `src/proxy.ts`, `src/lib/{config,redis,tokens,errors,api,api-client,auth-service,provisioning,otp,captcha,admin-queries,admin-service}.ts`,
  `src/app/api/**` (22 route handlers), pages `request-access`, `set-password`, `forgot-password`,
  `reset-password`, `blocked`, `src/components/captcha.tsx`, `tests/**`, `vitest.config.mts`,
  `playwright.config.ts`, `docs/*`
- **Rewritten:** `src/lib/{db,session,device,device-binding,ip-intel,rate-limit,mailer,password,audit,admin,client-ip}.ts`,
  `src/app/admin/page.tsx`, `src/app/actions/admin.ts`, login form, user menu, session watcher
- **Removed:** `src/app/signup/*`, signup server action, SQLite (`better-sqlite3`), `scripts/make-admin.mjs`

## Open risks

1. **Honest users will get locked** (cleared site data, new browser, private window, Safari
   clearing storage after 7 idle days). This is the agreed policy; watch the lock rate on the
   Overview page and keep the admin queue moving.
2. **Residential/mobile proxies** aren't caught by the free ip-api provider. Use IPQualityScore.
3. **Shared hardware** (same laptop, remote desktop) can't be stopped by device binding.
4. **Stolen device token + password** passes as the real device. The BRD's optional risk flag
   (fingerprint and country change together) isn't built.
5. **Forwarded set-password links** bind whoever opens them first. The owner gets an "active
   on this device" email as the BRD's mitigation.
6. **A single Postgres and Redis** are single points of failure until they're made highly available.

## Needs the owner's decision

1. Which IP-intelligence provider, and the monthly budget (BRD open question).
2. Whether a locked user may see the lock reason (BRD open question; today the page explains it generally).
3. Ban policy: after how many locks (BRD open question; today bans are manual).
4. Email provider (Resend or SMTP) and the sender address.
5. Cloudflare Turnstile keys for CAPTCHA.
6. Whether to turn on mobile OTP, and which SMS provider.
7. Support contact address for the "Report a problem" link on `/blocked` (currently `support@example.com`).
