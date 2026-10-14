# SDAL v1.2: final report

Implementation of *BRD: Single-Device Account Lock System* v1.2 ([`BRD-Single-Device-Account-Lock.md`](BRD-Single-Device-Account-Lock.md)).
v1.2 adds section 7H, the task workspace (FR-80..92, NFR-13..15, AC-22..32), built in Phase 6.
Build decisions and deviations: [`sdal-implementation-plan.md`](sdal-implementation-plan.md).

**Test results (all passing):** 78 unit/service tests (+2 live Cloudflare Turnstile checks,
opt-in with `RUN_NETWORK_TESTS=1`) · 66 HTTP integration tests (every API endpoint plus security
and production checks, against the production server and a real AI worker with real Postgres + Redis) ·
32 Playwright end-to-end tests covering AC-01..AC-32 in Chrome. Every AI call in tests goes to
the mock adapter; no paid API is called.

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

### Section 7H: task workspace (Phase 6)

| ID | Status | Where / notes |
| --- | --- | --- |
| FR-80 | Done | `/tasks` dashboard: "+ New task", history (Task ID, template, status, created/updated), newest first, search by Task ID, paging; owner-only queries (`src/lib/tasks/service.ts` `listTasks`). "My tasks" in the user menu; login lands here |
| FR-81 | Done | `<dialog>` with Task ID (trimmed, `^[A-Za-z0-9_-]{3,64}$`, checked on client and server) and a dropdown of active templates |
| FR-82 | Done | `prompt_templates`: system prompt, user prompt with `{{task_id}}`, `{{expert_name}}`, `{{date}}`, `{{template_name}}`, generation model, effort, max output tokens, review model, review prompt. Every change is a new immutable version (DB trigger); tasks keep the version they started with. Admin → Prompt templates, note required, `TEMPLATE_CHANGED` audited |
| FR-83 | Done | BullMQ job → worker → Anthropic SDK (`client.beta.messages.stream`, template model, `output_config.effort`) → Redis pub/sub → SSE `GET /api/tasks/{id}/events`. Ends `AWAITING_RESPONSE` |
| FR-84 | Done | Draft panel + response textarea (100,000 chars, enforced by API and DB) |
| FR-85 | Done | Review job with the template's review model/prompt; review beside the response; `READY`; "Submit revised response" adds a new review, all kept |
| FR-86 | Done | Private notes (autosave), copy buttons on every output, Regenerate (new version tab, older kept), Cancel (stops the stream within ~0.5 s, partial output kept) |
| FR-87 | Done | Unique (expert, lower(Task ID)); an existing Task ID opens the existing record ("You already have this task") |
| FR-88 | Done | Daily limit 20 (`usage_limits`, per-user override in Admin → AI usage); global monthly budget in USD or INR; 80% → banner + one email to every admin; 100% → refused. Checked inside the create transaction (advisory lock, no race) and again by the worker before each call |
| FR-89 | Done | `ai_calls` row per attempt: purpose, provider, model, effort, input/output/cache tokens, estimated cost, latency, status, error code. Admin → AI usage: by day, expert and model, plus failed calls |
| FR-90 | Done | 3 retries with exponential backoff (BullMQ), then `FAILED` with a readable message and Retry. Daily usage counts generations that didn't end `FAILED`, so failures don't use up the expert's limit. The monthly budget counts real spend, including tokens a failed call used before it failed |
| FR-91 | Done | Task pages and APIs need a live session on the bound device (proxy + `expertRequest`). The task SSE stream carries `force_logout`, so a lock/logout closes open task pages at once; the worker keeps going and saves the result |
| FR-92 | Partial | Provider interface (`src/lib/ai/types.ts`) with Anthropic and mock adapters; review model per template. **The second paid review provider is a slot only**: `REVIEW_PROVIDER` accepts just `anthropic` until a provider is chosen (production refuses anything else) |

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
| NFR-13 | Done | Keys only in server env (`src/lib/config.ts`, read only by server code and the worker); never in props, API responses, logs or error messages; AC-32 e2e scans every page and API response for the key and the system prompt |
| NFR-14 | Done | BullMQ on Redis, separate `worker` process/service, 3 retries, exponential backoff, 10-min timeout (AbortSignal), `FAILED` dead-letter state; every task API returns 202 at once |
| NFR-15 | Partial | `/privacy` names Anthropic (and the review provider) and states paid API plans only, no training. **Needs legal review** with the rest of the notice; the paid plan itself is an account setting at console.anthropic.com |
| NFR-12 | Partial | admin Overview: logins, binds, locks, IP blocks, provider p95 latency and errors, lock-spike banner, ban-flagged accounts; `/api/health` for uptime monitors. **No push alerting** (email/pager) yet; DEPLOY.md §12 suggests an uptime monitor |

## Acceptance criteria

AC-01..21 pass in `tests/e2e/sdal.spec.ts`; AC-22..32 in `tests/e2e/tasks.spec.ts` (and the integration
suite `tests/integration/tasks.test.ts`).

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
| AC-11 allow list | Done | | AC-22 new task → QUEUED, top of history | Done |
| AC-23 streams → AWAITING_RESPONSE | Done | | AC-24 response → review → READY | Done |
| AC-25 2-minute generation survives reload | Done | | AC-26 daily limit, no AI call | Done |
| AC-27 budget reached, admin alerted | Done | | AC-28 other expert's task → 404 | Done |
| AC-29 ai_calls row per call | Done | | AC-30 template edit → new version | Done |
| AC-31 3 retries → FAILED → Retry | Done | | AC-32 no key / system prompt leaked | Done |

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

### Phase 6 defaults for the BRD's open questions (all configurable)

| Question | Default | Change with |
| --- | --- | --- |
| Task ID validation | Format only (3–64 chars, letters, digits, `-`, `_`); no lookup against an external task system | code (`TASK_ID_RE`) |
| Starting template | "General task – v1", seeded from env defaults | Admin → Prompt templates |
| Generation model | `claude-opus-5-5`, effort `high`, 64,000 max output tokens | template, or `AI_DEFAULT_*` before seeding |
| Review model | `claude-sonnet-5-5` (Anthropic) | template; `REVIEW_PROVIDER` |
| Review effort | `medium` from env: the BRD's template has one effort field, used for generation | `AI_REVIEW_EFFORT` |
| Daily limit | 20 tasks per expert per day (Asia/Kolkata day) | Admin → AI usage, `AI_DAILY_TASK_LIMIT`, `AI_LIMIT_TIMEZONE` |
| Monthly budget | `AI_MONTHLY_BUDGET` (100 USD in dev); INR converted at `AI_USD_TO_INR` (84) | Admin → AI usage |
| What counts toward the daily limit | New tasks and regenerations that didn't fail; reviews don't count | code |
| Regenerate | Uses the template version the task started with, not the newest | code |
| Who sees prompts | Admins only (template pages); experts never receive system or user prompts | n/a |
| Task creation rate | 10 per minute per expert | `RL_TASK_CREATE_PER_MIN` |
| Prices for cost estimates | Built-in USD per-million-token table; unknown models priced as the most expensive | `AI_PRICING_JSON` |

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

7. **AI cost estimates are estimates.** They use list prices per token; the Anthropic invoice is the
   real figure. Set a spend limit in the Anthropic console as a backstop.
8. **AI output is a draft.** Experts paste their own response; the review is advisory.

## Still open

1. Production secrets and domain to be entered in `.env.production` (DEPLOY.md §3).
2. Mobile OTP stays off until an SMS provider is chosen.
3. Push alerting (email/pager) for lock spikes and provider errors.
4. DPDP Act review of `/privacy`.
5. The production image hasn't been built on this Mac (too little free disk); the Dockerfile passes
   `docker build --check`, the compose file validates, and the Nginx config passes `nginx -t` and was
   checked to refuse non-Cloudflare traffic. Build it on the server (DEPLOY.md §6).
6. A second paid review provider (FR-92): choose one, then add its adapter in `src/lib/ai/`.
7. The real `ANTHROPIC_API_KEY` and monthly budget amount for production.
