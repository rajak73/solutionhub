# SDAL v1.1: final report

Implementation of *BRD: Single-Device Account Lock System* v1.1 (14 Oct 2026).
Build decisions and deviations: [`sdal-implementation-plan.md`](sdal-implementation-plan.md).

**Test results (all passing):** 60 unit/service tests (+2 live Cloudflare Turnstile checks,
opt-in with `RUN_NETWORK_TESTS=1`) · 44 HTTP integration tests (every §8.4 endpoint plus security
and production checks, against the production server with real Postgres + Redis) · 19 Playwright
end-to-end tests covering AC-01..AC-21 in Chrome.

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
| FR-50 | Done | 5 failures per login ID (email) or 20 per IP in 15 min → CAPTCHA; 10/40 → 15-min block. Counted for unknown emails too, with byte-identical responses (no enumeration). Turnstile verification checked against Cloudflare's official test keys (`tests/unit/turnstile-live.test.ts`); production keys still to be entered |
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
| NFR-01 | Done | argon2id; device/refresh/set/reset tokens and OTPs stored as SHA-256; `Strict-Transport-Security: max-age=31536000; includeSubDomains` in production. TLS is terminated by your load balancer/CDN |
| NFR-02 | Done | `server.mjs` resolves the IP: socket address when `TRUSTED_IP_HEADER` is unset (all forwarded headers ignored), otherwise only the proxy-written entry of that header; optional `TRUSTED_PROXY_CIDRS`. Production refuses to start without `TRUSTED_IP_HEADER` |
| NFR-03 | Done | admin role + TOTP 2FA (re-checked every 12 h); admin changes rate limited (30/min) and audited |
| NFR-04 | Done | Origin check on every POST/DELETE, Server Action origin checks, CSP: only `https://challenges.cloudflare.com` allowed from outside (script/frame/connect), no `'unsafe-eval'` in production. `'unsafe-inline'` remains (see security fixes, item 3) |
| NFR-05 | Partial | **Not load-tested.** A login does one Postgres transaction plus cached Redis lookups; the IP provider has a 3 s timeout |
| NFR-06 | Done | < 1 s measured |
| NFR-07 | n/a | deployment concern |
| NFR-08 | Done | sessions, access tokens, rate limits, caches and pub/sub live in Redis/Postgres, so any node can revoke |
| NFR-09 | Partial | privacy notice at `/privacy`, fingerprints hashed, 12-month audit retention. **Needs legal review** against the DPDP Act |
| NFR-10 | Done | locked, blocked and session-ended messages say what happened and what to do |
| NFR-11 | Partial | e2e runs in Chrome only. Firefox/Safari/iPad are simulated by user agent, not real engines |
| NFR-12 | Partial | admin Overview: logins, binds, locks, IP blocks, provider p95 latency and errors, lock-spike banner, ban-flagged accounts; `/api/health` for uptime monitors. **No push alerting** (email/pager) yet; DEPLOY.md §12 suggests an uptime monitor |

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

## Accepted risks

| Risk | Why accepted | Mitigations in place | Revisit when |
| --- | --- | --- | --- |
| **CSP allows `'unsafe-inline'` scripts** (owner decision, 15 Oct 2026) | Every page uses Next.js Partial Prerendering. Its static shells contain inline bootstrap scripts and can't carry a per-request nonce; Next.js documents nonce-based CSP as incompatible with PPR. Removing `'unsafe-inline'` would mean rendering every page on each request. | No `'unsafe-eval'` in production; `script-src`, `frame-src` and `connect-src` allow only this site plus `https://challenges.cloudflare.com`, so an injected script couldn't load code from or send data (e.g. the IndexedDB device token) to anywhere else; `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`; React escapes all rendered text; no user-supplied HTML is ever rendered. | Next.js supports hashes/nonces with PPR, or an XSS finding |
| Honest users locked after clearing data or switching browsers | Agreed BRD policy | Warnings on login/set-password, lock reason shown, unlock request form, fast admin queue | Lock rate on Overview rises |
| Residential/mobile proxies may pass | No provider catches all | IPQualityScore with fraud score ≥ 75 | False negatives reported |

## Owner decisions (15 Oct 2026)

| Decision | Choice | Where |
| --- | --- | --- |
| IP intelligence | IPQualityScore | `IP_PROVIDER=ipqs` (`.env.production.example`) |
| Email | Resend, `noreply@<domain>` | `MAIL_DRIVER=resend`, `MAIL_FROM` |
| CAPTCHA | Cloudflare Turnstile | `CAPTCHA_PROVIDER=turnstile`, `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` |
| Show lock reason | Yes: reason, device type and time, never IPs; only after a correct password | `SHOW_LOCK_REASON=true`; `src/lib/lock-info.ts`, `/locked` "What happened", lock email |
| Ban policy | Flag at the 3rd lock; admin confirms | `BAN_FLAG_AFTER_LOCKS=3`; `BAN_SUGGESTED` audit event, red flag + "Ban" pre-selected in the lock queue, Overview count |
| Support email | `support@<domain>` | `SUPPORT_EMAIL`, shown on `/locked`, `/blocked` and in emails (read at request time) |
| Hosting | VPS + Nginx + Cloudflare | `docker-compose.prod.yml`, `deploy/`, `DEPLOY.md`. Nginx accepts only Cloudflare IPs, takes `CF-Connecting-IP` from them and sends `X-Real-IP`; the app trusts only Nginx (`TRUSTED_IP_HEADER=x-real-ip`, `TRUSTED_PROXY_CIDRS=172.28.0.10/32`) |
| Strict CSP | Keep `'unsafe-inline'` | Accepted risk above |

Production also refuses to start with any dev-only setting (mock CAPTCHA, console mail, mock IP
provider, http `APP_URL`, example.com addresses) or a missing key (`server/prod-env.mjs`).

## Security fixes after manual testing (15 Oct 2026)

| # | Finding | Fix | Tests |
| --- | --- | --- | --- |
| 1 | **Critical: client IP spoofing.** A client-sent `X-Forwarded-For` was trusted, giving fresh rate-limit buckets and a way around the VPN block. | New `server.mjs` + `server/client-ip.mjs` resolve the IP before Next.js: socket address when `TRUSTED_IP_HEADER` is unset; otherwise only that header's last (proxy-written) entry, optionally only from `TRUSTED_PROXY_CIDRS`. Every other forwarding header is deleted from the request. Production exits with a clear error if `TRUSTED_IP_HEADER` is missing. Plain `next start` fails closed. | unit: `tests/unit/client-ip.test.ts` (5). integration: `tests/integration/security.test.ts`, startup refusal, spoofed headers don't change the IP, don't bypass the IP rate limit, don't bypass the VPN/Tor block (both modes) |
| 2 | CSP blocked Cloudflare Turnstile. | `https://challenges.cloudflare.com` added to `script-src`, `frame-src`, `connect-src` (only that host). | integration: header check |
| 3 | Production headers. | No `'unsafe-eval'` in production (dev server only); HSTS exactly `max-age=31536000; includeSubDomains`. **Not changed:** `'unsafe-inline'` stays, because every page uses Partial Prerendering and Next.js documents nonce-based CSP as incompatible with it (static shells can't carry a per-request nonce). Moving to nonces means rendering every page per request, which needs the owner's decision. | integration: production-build header check |
| 4 | FR-50: no CAPTCHA after 8 wrong passwords. The per-account counter was keyed by user ID, so unknown emails were never counted (and that difference revealed which emails exist). | Counter keyed by the hashed login ID (a username maps to its account's email), counted whether or not the account exists. | unit: rate-limit tests. integration: 8 wrong attempts give byte-identical responses for a real and a made-up email, CAPTCHA from the 5th; the limit follows the email across IPs |

## Files

- **New:** `server.mjs`, `server/client-ip.mjs`, `docker-compose.yml`, `db/migrations/001_init.sql`, `scripts/{migrate,create-admin,cleanup}.mjs`,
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

## Still open

1. Production secrets and domain to be entered in `.env.production` (DEPLOY.md §3).
2. Mobile OTP stays off until an SMS provider is chosen.
3. Push alerting (email/pager) for lock spikes and provider errors.
4. DPDP Act review of `/privacy`.
5. The production image hasn't been built on this Mac (too little free disk); the Dockerfile passes
   `docker build --check`, the compose file validates, and the Nginx config passes `nginx -t` and was
   checked to refuse non-Cloudflare traffic. Build it on the server (DEPLOY.md §6).
