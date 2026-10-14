# BRD: Single-Device Account Lock System

Oct 14, 2026 · Raja

## 1. Document control

This BRD defines a login system where each account is bound to one device, any second-device attempt locks the account, and proxy/VPN traffic is blocked before login.

| Field | Value |
| --- | --- |
| Document | Business Requirements Document (BRD) |
| System | Single-Device Account Lock (SDAL) |
| Version | 1.2 (Draft) |
| Author | Raja |
| Intended reader | Product owner, coding agent, QA |
| Platforms | Web browsers on desktop/laptop and tablet |

| Version | Date | Change |
| --- | --- | --- |
| 1.2 | 14 Oct 2026 | AI-assisted task workspace for experts (section 7H): Task ID entry, prompt templates, Claude generation with effort levels, response review by a second model, task history, cost controls |
| 1.1 | 14 Oct 2026 | Admin-provisioned accounts: no self-signup, no social login; access-request form; set-password link |
| 1.0 | 14 Oct 2026 | First draft |

## 2. Executive summary and objectives

The system stops account sharing. The first device that logs in becomes the account's only trusted device. A login from any other device ends every session on the account and locks it until the website owner (admin) approves an unlock.

**Problem.** Users share credentials with others, so one paid or restricted account is used by several people at once.

**Objectives**

1. Bind each account to exactly one device at first successful login.
2. Detect any login from a different device, including the same machine with a different browser or cleared storage.
3. On detection, terminate all active sessions and lock the account immediately.
4. Allow unlock only through an admin action, with an optional device reset.
5. Block login and signup traffic from proxies, VPNs, Tor and hosting/datacenter IPs before credentials are checked.
6. Keep a full audit trail of every binding, block, lock and unlock.

**Success measures**

- 100% of second-device login attempts produce a lock and a logout of all sessions.
- Lock-to-logout propagation under 5 seconds for an open session.
- Known proxy/VPN/Tor IPs blocked before the password check.

## 3. Stakeholders and roles

| Stakeholder | Role | Interest |
| --- | --- | --- |
| Website owner | Approver, final sign-off | Stop account sharing; control unlocks |
| Admin / support staff | Operates the admin panel | Review locks, unlock, reset devices |
| End user | Account holder | Reliable access on their one device; clear path when locked |
| Developer / coding agent | Builds the system | Unambiguous requirements and API contracts |
| QA | Verifies | Testable acceptance criteria |

## 4. Scope

**In scope**

- Login, logout and session handling for web browsers on desktop, laptop and tablet (iPad, Android tablets).
- Device binding using a device token plus a browser fingerprint.
- Second-device detection, global logout and account lock.
- Admin-provisioned accounts only: public "Request access" form, admin approval queue, admin direct account creation, one-time set-password link.
- Proxy, VPN, Tor and datacenter-IP blocking on login, access-request, OTP, set-password and password-reset endpoints.
- Admin panel: locked-account queue, unlock, device reset, IP block/allow lists, audit log.
- Email notification to the user on lock and on unlock.
- AI-assisted task workspace for logged-in experts (section 7H).

**Out of scope (v1)**

- Native mobile or tablet apps (browser only).
- Self-service device change by the user (every change goes through the admin).
- Self-signup of any kind, and social or third-party login ("Continue with Google/Gmail", Apple, Facebook, etc.). These must not exist in the product.
- Payments and subscription billing.
- Multi-account detection (one person holding several accounts).

## 5. Definitions

| Term | Meaning |
| --- | --- |
| Device | One browser profile on one machine. A different browser, an incognito window or cleared site data counts as a new device. |
| Device token | Random 256-bit value issued by the server at binding, stored in a secure HttpOnly cookie and mirrored in localStorage/IndexedDB. Server stores only its hash. |
| Fingerprint | Hash of stable browser signals (user agent, platform, screen, timezone, language, hardware concurrency, canvas/WebGL hash). Used as a second check, never alone. |
| Bound device | The single device record attached to an account. |
| Lock | Account state in which every login is refused until an admin unlocks it. |
| Device reset | Admin action that deletes the bound device so the next login binds a new one. |
| Anonymizing IP | An IP flagged as proxy, VPN, Tor exit node or hosting/datacenter range. |

## 6. User flows

```mermaid
flowchart TD
    A[Login request with device token] --> B{Proxy, VPN or Tor IP?}
    B -- yes --> B1[Block with 403 before password check]
    B -- no --> C{Password correct?}
    C -- no --> C1[Reject; rate limit only, never lock]
    C -- yes --> D{Account locked?}
    D -- yes --> D1[Refuse: account is locked]
    D -- no --> E{Device already bound?}
    E -- no --> E1[Bind this device, start session]
    E -- yes --> F{Device token matches?}
    F -- yes --> F1[Log in, end any older session]
    F -- no --> G[Lock the account:<br/>revoke sessions, force logout, email owner]
    G --> H[Admin reviews the lock queue]
    H --> H1[Unlock, keep same device]
    H --> H2[Unlock and reset device]
    H --> H3[Keep locked or ban]
```

Only a correct password from an unknown device locks the account. A flagged network or a wrong password is refused without locking, so nobody can lock someone else's account just by knowing the username.

## 7. Functional requirements

Every requirement is mandatory for v1 unless marked Should.

**A. Network check (runs first on every auth request)**

| ID | Requirement |
| --- | --- |
| FR-01 | Before reading credentials, look up the client IP against an IP-intelligence provider and the local block/allow lists. |
| FR-02 | Refuse the request with HTTP 403 and a generic message ("Login is not allowed from this network") when the IP is a proxy, VPN, Tor exit node or hosting/datacenter range. |
| FR-03 | Apply FR-01/02 to login, access request, OTP, set-password, password reset and token refresh endpoints. |
| FR-04 | Re-check the IP on each authenticated request at most every 15 minutes; if it becomes anonymizing, end that session (not a lock). |
| FR-05 | Admin allow-list overrides the provider verdict (e.g. an office IP wrongly flagged). |
| FR-06 | Cache provider results per IP for 24 hours; if the provider is down, fail closed for unknown IPs (configurable). |

**B. Device binding**

| ID | Requirement |
| --- | --- |
| FR-10 | On the first successful login of an account with no bound device, create a device record, issue a device token, and store its hash and the fingerprint hash. |
| FR-11 | The device token is set as a `Secure; HttpOnly; SameSite=Strict` cookie with a 400-day expiry and mirrored in IndexedDB so the client can restore the cookie if only the cookie is lost. |
| FR-12 | On every later login, the client sends the device token and a fresh fingerprint. The device matches only when the token hash matches the bound device. |
| FR-13 | A token match with a changed fingerprint (e.g. browser update) is accepted and the stored fingerprint is updated, but logged as `FINGERPRINT_DRIFT`. |

**C. Second-device detection and lock**

| ID | Requirement |
| --- | --- |
| FR-20 | A second-device event fires only when the password (and OTP, if enabled) is correct AND the device token is missing or does not match the bound device. |
| FR-21 | A wrong password from any device never locks the account. It follows normal rate limiting (FR-50). This stops strangers from locking accounts by typing a username. |
| FR-22 | On a second-device event: set account status to `LOCKED`, revoke every session and refresh token of the account, and refuse the new login. |
| FR-23 | Open sessions on the bound device are pushed a `force_logout` message over WebSocket/SSE and redirected to an "Account locked" page within 5 seconds. Clients without a live connection are logged out on their next request. |
| FR-24 | While `LOCKED`, every login attempt from any device (including the bound one) returns "Account locked. Contact support." and is logged. |
| FR-25 | Store the lock reason, time, both devices' fingerprints, IPs, approximate location and user agents for admin review. |
| FR-26 | Email the account owner that the account was locked and how to request an unlock. |

**D. Admin unlock and device reset**

| ID | Requirement |
| --- | --- |
| FR-30 | Admin panel lists locked accounts, newest first, with the evidence from FR-25. |
| FR-31 | Admin actions: Unlock (keep bound device), Unlock and reset device (next login binds a new device), Keep locked, Ban account. |
| FR-32 | Every admin action requires a reason note and is written to the audit log with the admin's ID. |
| FR-33 | Admin can reset a bound device on an unlocked account (planned device change requested by the user). |
| FR-34 | Should: a "Request unlock" form on the locked page that creates a ticket in the admin queue. |
| FR-35 | Admin can add or remove IPs/CIDR ranges on the block and allow lists. |

**E. Sessions**

| ID | Requirement |
| --- | --- |
| FR-40 | Only one active session per account at a time, and only on the bound device. A new login from the bound device ends the older session (e.g. a second tab login replaces, it does not lock). |
| FR-41 | Access token lifetime 15 minutes; refresh token 7 days, rotated on every use, bound to the device record. |
| FR-42 | Each refresh re-checks account status; a `LOCKED` account cannot refresh. |

**F. Abuse protection and audit**

| ID | Requirement |
| --- | --- |
| FR-50 | Rate limit login: 5 failures per account per 15 minutes, 20 per IP per 15 minutes; then CAPTCHA, then temporary block. |
| FR-51 | Audit log events: `BIND`, `LOGIN_OK`, `LOGIN_FAIL`, `IP_BLOCKED`, `SECOND_DEVICE`, `LOCK`, `UNLOCK`, `DEVICE_RESET`, `FINGERPRINT_DRIFT`, `FORCE_LOGOUT`, `ADMIN_ACTION`. |
| FR-52 | Audit log is append-only and kept 12 months. |

**G. Account provisioning (no self-signup)**

The public site has only two entry points: Login and Request access. Every account is created by an admin.

| ID | Requirement |
| --- | --- |
| FR-60 | The login page has username/email and password fields only. No "Sign up" link and no social or third-party login buttons. |
| FR-61 | Public "Request access" form fields: full name (required), email (required), mobile number (required, Indian format by default), organisation/reason (optional). Protected by CAPTCHA, rate limit (3 requests per IP per hour) and the network check (FR-01). |
| FR-62 | Email ownership is verified with a 6-digit OTP (10-minute expiry, 5 attempts) before the request is saved. Mobile OTP is a Should (configurable). |
| FR-63 | Only one open request per email and per mobile number. A repeat submission shows "A request is already pending". An email that already has an account is told to use Login or Forgot password, without confirming whether the account exists. |
| FR-64 | Admin panel shows an access-request queue (newest first) with Approve and Reject, each with a note. Every action is audited. |
| FR-65 | On Approve, the system creates the account (status `ACTIVE`, no password, no device, `must_set_password = true`) and emails a one-time set-password link. Optional: a rejection email on Reject. |
| FR-66 | Admin can also create an account directly (name, email, mobile) without a request; the same set-password email is sent. |
| FR-67 | Set-password link: random 256-bit token, stored only as a hash, single use, expires in 24 hours. Admin can resend it, which invalidates the previous link. Admin never sees or sets the user's password. |
| FR-68 | The set-password page enforces the password policy (min 10 characters, not in a breached/common list). After setting it, the user is logged in and that browser becomes the bound device (FR-10). |
| FR-69 | Forgot password: emails a one-time reset link (same rules as FR-67, 1-hour expiry). A reset changes only the password, never the bound device. Logging in after a reset from a different device still triggers the lock (FR-22). Reset is refused while the account is `LOCKED`. |
| FR-70 | Usernames: the user's email is the login ID by default; an admin-chosen username is a Should. |

**H. AI-assisted task workspace (experts)**

After logging in, an expert works on tasks together with AI. The expert enters a Task ID, the server runs a saved prompt through Claude at a set effort level, the expert pastes or writes their response, and a second model reviews it. The expert stays in control: every output is a draft the expert reviews and edits.

```mermaid
flowchart LR
    A["+ New task: enter Task ID, pick template"] --> B[Queue job]
    B --> C[Claude generates with template prompt + effort]
    C --> D[Output streams to page; status AWAITING_RESPONSE]
    D --> E[Expert pastes or writes response]
    E --> F[Review model analyses response]
    F --> G[READY: output, response and review saved in history]
```

| ID | Requirement |
| --- | --- |
| FR-80 | Logged-in dashboard shows a "+ New task" button and the expert's task history (Task ID, template, status, created/updated time), newest first, searchable by Task ID. Only the logged-in expert's own tasks are visible. |
| FR-81 | "+ New task" asks for a Task ID (trimmed, 3 to 64 characters, letters, digits, `-` and `_` only) and a template (dropdown of active templates). |
| FR-82 | Prompt templates are stored in the database and managed by admins: system prompt, user prompt with `{{task_id}}` and other placeholders, generation model, effort level, max output tokens, review model and review prompt. Templates are versioned; a task records the version it used. Prompts are never sent to the browser. |
| FR-83 | Generation runs as a background job. The server calls Claude through the Anthropic API with the template's model and effort setting, and streams the output to the page over SSE. On completion the status becomes `AWAITING_RESPONSE`. |
| FR-84 | When generation ends, the page shows the output and asks the expert to paste or write their response in a text area (max 100,000 characters). |
| FR-85 | Submitting the response queues a review job using the template's review model and prompt. The review appears beside the response; status becomes `READY`. The expert can submit a revised response, which creates a new review (all kept). |
| FR-86 | Expert can add private notes, copy any output, regenerate (new version, earlier versions kept) and cancel a running job. |
| FR-87 | Each expert has one record per Task ID. Opening an existing Task ID shows its history instead of creating a duplicate. |
| FR-88 | Limits: a daily task limit per expert (default 20, admin-configurable per user) and a global monthly AI budget (amount in INR or USD). At 80% of budget the admin is alerted; at 100% new tasks are refused. Checks happen before any AI call. |
| FR-89 | Every AI call is logged in `ai_calls` (model, effort, tokens, estimated cost, latency, status). Admin sees usage by expert, model and day. |
| FR-90 | Failures: up to 3 retries with backoff; then `FAILED` with a readable message and a Retry button. Failed calls do not count toward the expert's daily limit. |
| FR-91 | The task workspace requires a valid session on the bound device (sections 7B to 7E apply unchanged). A lock or force logout stops the expert's open task pages too; running jobs finish and are saved. |
| FR-92 | Provider adapters: Anthropic for generation; the review model is configurable per template (Anthropic or another paid provider) behind the same interface, with a mock adapter for tests. |

## 8. Technical design

All device and lock decisions are made on the server; the browser only carries the device token and fingerprint. Nothing on the client is trusted on its own.

**8.1 Components**

| Component | Responsibility |
| --- | --- |
| Web client | Login page, fingerprint collection (e.g. FingerprintJS open-source), token storage, WebSocket listener for `force_logout` |
| Auth API | IP check, credential check, device match, session issue, lock |
| IP intelligence service | Wrapper over a provider (IPQualityScore, IPinfo privacy detection or MaxMind GeoIP2 Anonymous IP) + local lists + Tor exit list, with Redis cache |
| Session store (Redis) | Active sessions, refresh tokens, revocation, pub/sub for force logout |
| Database (PostgreSQL) | Users, devices, locks, audit log, IP lists |
| Realtime gateway | WebSocket/SSE channel per session; receives revoke events from Redis pub/sub |
| Admin panel | Locked queue, unlock/reset, IP lists, audit viewer (admin role + 2FA required) |
| Mailer | Lock and unlock emails |

**8.2 Data model**

| Table | Key columns |
| --- | --- |
| `users` | id, email (unique), full_name, phone, password_hash (argon2id, nullable until set), must_set_password, status (`ACTIVE`, `LOCKED`, `BANNED`), locked_at, lock_reason, created_by (admin id), created_at |
| `access_requests` | id, full_name, email, phone, organisation, reason, email_verified_at, ip, status (`PENDING`, `APPROVED`, `REJECTED`), reviewed_by, reviewed_at, note, user_id (after approval), created_at |
| `otp_codes` | id, target (email/phone), code_hash, purpose, attempts, expires_at, used_at |
| `password_tokens` | id, user_id, token_hash, purpose (`SET`, `RESET`), expires_at, used_at, created_by |
| `devices` | id, user_id (unique), token_hash (SHA-256), fingerprint_hash, user_agent, first_ip, bound_at, last_seen_at |
| `sessions` | id, user_id, device_id, refresh_token_hash, ip, created_at, expires_at, revoked_at |
| `lock_events` | id, user_id, bound_device_id, attempt_fingerprint_hash, attempt_user_agent, attempt_ip, attempt_geo, created_at, resolved_by, resolved_at, resolution, note |
| `ip_rules` | id, cidr, type (`BLOCK`, `ALLOW`), note, created_by, created_at |
| `ip_cache` | ip, verdict, provider_payload, checked_at (or Redis key with 24 h TTL) |
| `audit_log` | id, user_id, actor_id, event, ip, details (JSON), created_at |

`devices.user_id` is UNIQUE, so the database itself enforces one bound device per account.

**8.2a Data model for the task workspace (section 7H)**

| Table | Key columns |
| --- | --- |
| `prompt_templates` | id, name, task_type, system_prompt, user_prompt_template, generation_model, effort (`low`, `medium`, `high`), max_output_tokens, review_model, review_prompt, version, is_active, created_by, updated_at |
| `tasks` | id, user_id, task_id (the ID the expert typed), template_id, template_version, status (`QUEUED`, `GENERATING`, `AWAITING_RESPONSE`, `REVIEWING`, `READY`, `FAILED`, `CANCELLED`), generated_output, expert_notes, created_at, updated_at |
| `task_responses` | id, task_id, pasted_text, review_output, review_model, created_at |
| `ai_calls` | id, task_id, user_id, purpose (`GENERATE`, `REVIEW`), provider, model, effort, input_tokens, output_tokens, cost_estimate, latency_ms, status, error_code, created_at |
| `usage_limits` | scope (`USER`, `GLOBAL`), user_id, daily_task_limit, monthly_budget, spent_this_month |

Unique index on (`user_id`, `task_id`) so each expert has one record per Task ID; re-runs create a new version inside that record.

**8.3 Login algorithm**

```
POST /auth/login {email, password, deviceToken?, fingerprint}
1. ip = real client IP (from trusted proxy header only, e.g. CF-Connecting-IP)
2. if ipIsAnonymizing(ip) -> 403 IP_BLOCKED, audit, stop
3. rate-limit check -> 429 if exceeded
4. user = find by email; verify password (constant time)
   wrong -> 401, audit LOGIN_FAIL, stop (never lock)
5. if user.status == LOCKED or BANNED -> 423 ACCOUNT_LOCKED, audit, stop
6. BEGIN TRANSACTION; SELECT device FOR UPDATE WHERE user_id = user.id
7. if no device:
      create device(token, fingerprint) -> audit BIND
8. else if hash(deviceToken) == device.token_hash:
      update fingerprint if changed (audit FINGERPRINT_DRIFT)
9. else:
      user.status = LOCKED; insert lock_event
      revoke all sessions; publish force_logout(user.id)
      COMMIT; send lock email; audit SECOND_DEVICE + LOCK
      return 423 ACCOUNT_LOCKED
10. revoke older sessions of this user (single session)
11. issue access + refresh tokens bound to device.id; COMMIT; 200
```

The row lock in step 6 stops two simultaneous first logins from both binding.

**8.4 API endpoints**

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/login` | Login per 8.3 |
| POST | `/auth/refresh` | Rotate refresh token; checks status, device, IP |
| POST | `/auth/logout` | End current session |
| GET | `/auth/ws` | WebSocket for `force_logout` |
| POST | `/auth/unlock-request` | Locked user submits a request (Should) |
| POST | `/access-requests/otp` | Send email (and optional mobile) OTP |
| POST | `/access-requests` | Submit request with verified OTP |
| POST | `/auth/set-password` | Body: token, password, fingerprint; sets password, binds device, logs in |
| POST | `/auth/forgot-password` | Send reset link (always returns the same generic response) |
| POST | `/auth/reset-password` | Body: token, password |
| GET | `/admin/access-requests?status=pending` | Request queue |
| POST | `/admin/access-requests/{id}/approve` | Create account and send set-password link |
| POST | `/admin/access-requests/{id}/reject` | Reject with note |
| POST | `/admin/users` | Admin creates an account directly |
| POST | `/admin/users/{id}/resend-setup` | Resend set-password link |
| GET | `/admin/locks?status=open` | Locked-account queue |
| POST | `/admin/locks/{id}/resolve` | Body: action (`UNLOCK`, `UNLOCK_RESET`, `KEEP`, `BAN`), note |
| POST | `/admin/users/{id}/reset-device` | Remove bound device |
| GET/POST/DELETE | `/admin/ip-rules` | Manage block/allow lists |
| GET | `/admin/audit?userId=` | Audit viewer |
| GET | `/api/tasks` | Expert's own task history (paged, newest first, search by Task ID) |
| POST | `/api/tasks` | Body: taskId, templateId; validates, checks limits, queues generation; returns record id |
| GET | `/api/tasks/{id}` | Task detail: status, generated output, responses, reviews |
| GET | `/api/tasks/{id}/events` | SSE stream of status changes and streamed output |
| POST | `/api/tasks/{id}/responses` | Body: pastedText; queues the review |
| POST | `/api/tasks/{id}/regenerate` | Re-run generation (counts toward limits) |
| POST | `/api/tasks/{id}/cancel` | Cancel a queued or running job |
| GET/POST/PUT | `/admin/prompt-templates` | Manage templates (versioned) |
| GET | `/admin/ai-usage` | Spend and token usage by user, model and day |
| PUT | `/admin/usage-limits` | Set per-user and global limits |

**8.5 Proxy and VPN detection layers**

1. Local allow list (admin), then local block list.
2. Tor exit node list, refreshed hourly.
3. Provider verdict: proxy, VPN, Tor, hosting/datacenter ASN, fraud score above threshold (configurable, start at 75).
4. Optional signals (Should): browser timezone vs IP country mismatch, WebRTC local-IP leak, `Via`/`X-Forwarded-For` headers from untrusted sources. These raise risk and log, but do not block alone.

**8.6 Account states**

- `ACTIVE` with no device → first valid login binds → `ACTIVE` with device.
- `ACTIVE` with device → valid login from other device → `LOCKED`.
- `LOCKED` → admin Unlock → `ACTIVE` with same device; admin Unlock and reset → `ACTIVE` with no device; admin Ban → `BANNED`.
- `ACTIVE` with device → admin device reset → `ACTIVE` with no device.

## 9. Non-functional requirements

| ID | Area | Requirement |
| --- | --- | --- |
| NFR-01 | Security | HTTPS only, HSTS; passwords hashed with argon2id; device and refresh tokens stored only as SHA-256 hashes. |
| NFR-02 | Security | Client IP read only from the trusted edge header (CDN/load balancer); raw `X-Forwarded-For` from the client is ignored. |
| NFR-03 | Security | Admin panel behind role check + mandatory 2FA; admin actions rate limited and audited. |
| NFR-04 | Security | CSRF protection on all cookie-authenticated POSTs; CSP to block injected scripts reading IndexedDB. |
| NFR-05 | Performance | Login p95 under 800 ms including IP lookup (cache hit under 300 ms). |
| NFR-06 | Performance | Force logout reaches open sessions within 5 seconds. |
| NFR-07 | Availability | 99.9% monthly for auth API; IP provider outage handled per FR-06. |
| NFR-08 | Scalability | Stateless API servers; sessions and pub/sub in Redis so any node can revoke. |
| NFR-09 | Privacy | Comply with India's Digital Personal Data Protection Act 2023: privacy notice explains device fingerprinting and IP checks; fingerprints stored hashed; data kept only as long as needed (audit 12 months). |
| NFR-10 | Usability | Locked and blocked pages state what happened and what to do next, without revealing detection rules. |
| NFR-11 | Compatibility | Latest two versions of Chrome, Edge, Firefox, Safari on desktop; Safari on iPadOS; Chrome on Android tablets. |
| NFR-13 | AI security | All AI provider keys live only on the server in env vars or a secrets manager; never sent to the browser or logged. |
| NFR-14 | AI reliability | Generation and review run as background jobs (Redis queue, e.g. BullMQ) with retries (3, exponential backoff), a 10-minute job timeout and a dead-letter state `FAILED`. No HTTP request waits for a model call. |
| NFR-15 | AI privacy | Paid API tiers only, with no training on submitted data; privacy notice names the AI providers that receive expert input (DPDP Act). |
| NFR-12 | Observability | Metrics: logins, binds, locks, IP blocks, provider latency/errors; alert on lock spike above 3x daily average. |

## 10. Edge cases

| Case | Handling |
| --- | --- |
| User clears cookies or site data on the bound device | IndexedDB copy restores the token if present. If both are gone, it is treated as a new device and the account locks (agreed policy). |
| User opens a different browser on the same laptop | New device; account locks (agreed policy). |
| Incognito / private window | No stored token; account locks. Login page should warn: "Use only your registered browser. Logging in elsewhere will lock your account." |
| Safari deletes script storage after 7 days of no visits (ITP) | HttpOnly cookie set by the server survives; IndexedDB copy may not. Document the risk; monitor locks from Safari users. |
| Two tabs on the bound device | Same device token; second login replaces the first session (FR-40), no lock. |
| Browser update changes fingerprint | Token still matches; accepted with `FINGERPRINT_DRIFT` log (FR-13). |
| Stolen device token copied to another machine | Token alone matches. Mitigation: fingerprint change plus IP/country change in the same window raises a risk flag for admin review (Should). |
| Attacker types correct username, wrong password | No lock (FR-21); rate limit only. |
| Someone else opens the set-password link first (e.g. forwarded email) | They become the bound device. Mitigation: link is single-use with 24-hour expiry; a "your account is now active on this device" email goes to the owner, who can report it to the admin for a device reset. |
| Set-password link expires before use | Link page says it expired; user asks the admin, who resends (FR-67). |
| User forgets password and resets from a different device | Password changes, then the login from the new device locks the account (FR-69). |
| Mobile network or CGNAT IP flagged as proxy | Admin allow-list; tune provider threshold; monitor false positives. |
| User travels and changes ISP/country | Same device token, so no lock; only blocked if the new IP is anonymizing. |
| Admin resets device while user is logged in | Current session revoked; next login binds the device it is made from. |

## 11. Risks, assumptions and dependencies

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Honest users get locked often (cleared cookies, new browser) | Support load, user frustration | Clear warning on login page; fast admin queue; track lock rate per week |
| Residential and mobile proxies are not detected | Some proxy users get through | Accept as residual risk; use a paid provider with residential-proxy detection; review high-risk logins |
| False proxy flags on genuine users | Lost logins | Allow-list, threshold tuning, "Report a problem" link on the blocked page |
| Determined user shares the device itself (remote desktop, same laptop) | Sharing not prevented | Out of scope; device-level control cannot stop shared hardware |
| IP provider outage or cost | Login down or bill spikes | 24 h cache, fail-closed setting, budget alert |

**Assumptions**

- Users access the product only through a web browser in v1.
- The website owner or an assigned admin reviews the lock queue at least once a day.
- Every account has a verified email address.

**Dependencies**

- IP intelligence provider account (paid tier recommended).
- Redis and PostgreSQL hosting.
- Transactional email service (e.g. SES, SendGrid, Resend).
- CDN/load balancer that passes a trusted client-IP header.

## 12. Acceptance criteria

| ID | Given | When | Then |
| --- | --- | --- | --- |
| AC-01 | New account, no device | User logs in from Chrome on laptop | Login succeeds; one `devices` row exists; `BIND` logged |
| AC-02 | Account bound to Chrome on laptop | Same browser logs in again | Login succeeds; no lock |
| AC-03 | Account bound, session open on laptop | Correct password from a tablet | Tablet gets "Account locked"; laptop session redirected to locked page within 5 s; status `LOCKED`; lock email sent |
| AC-04 | Account bound | Firefox on the same laptop logs in with correct password | Account locks (as AC-03) |
| AC-05 | Account bound | Correct password from an incognito window | Account locks |
| AC-06 | Account bound | Wrong password from another device, 5 times | No lock; rate limit / CAPTCHA triggers |
| AC-07 | Account `LOCKED` | Bound device tries to log in | Refused with "Account locked" |
| AC-08 | Account `LOCKED` | Admin chooses Unlock | Status `ACTIVE`; original device can log in; other device still locks it again |
| AC-09 | Account `LOCKED` | Admin chooses Unlock and reset | Next valid login from any device binds that device |
| AC-10 | Any account | Login from a known VPN or Tor IP | 403 before password check; `IP_BLOCKED` logged; no lock |
| AC-11 | IP on admin allow list but flagged by provider | Login | Allowed through the network check |
| AC-12 | Two first logins sent at the same instant from two devices | Both reach the server | Exactly one device bound; the other triggers a lock |
| AC-13 | Any admin action | Performed | Audit row with admin ID, action and note |
| AC-14 | Session active | User's IP switches to a VPN mid-session | Session ends within 15 minutes; no lock |
| AC-15 | Public site | Visitor looks for a way to sign up or log in with Google | No signup page, no signup route, no social login button exists |
| AC-16 | Visitor on Request access | Submits the form with a verified email OTP | Request saved as `PENDING`; appears in the admin queue |
| AC-17 | Pending request exists for an email | Same email submits again | Refused with "A request is already pending" |
| AC-18 | Admin approves a request | Approval saved | Account created with no password; set-password email sent; audit row written |
| AC-19 | User opens the set-password link | Sets a valid password | Logged in; this browser is the bound device; link cannot be used again |
| AC-20 | Set-password link older than 24 hours | User opens it | Shown as expired; no account change |
| AC-21 | Bound account | User resets password from a different device and logs in there | Password changes; the login locks the account |
| AC-22 | Logged-in expert | Clicks "+ New task", enters a valid Task ID, picks a template | Record created as `QUEUED`; appears at the top of task history |
| AC-23 | Task queued | Worker runs | Claude is called with the template's model and effort; output streams to the page; status ends `AWAITING_RESPONSE` |
| AC-24 | Task `AWAITING_RESPONSE` | Expert pastes a response | Review model runs; review shown beside the response; status `READY` |
| AC-25 | Generation takes over 100 seconds | Expert keeps the page open or reloads | No timeout error; page reconnects to the SSE stream and shows the result when done |
| AC-26 | Expert at daily limit | Creates another task | Refused with a clear limit message; no AI call made |
| AC-27 | Global monthly budget reached | Any expert creates a task | Refused; admin alerted; no AI call made |
| AC-28 | Expert A | Opens Expert B's task URL | 404; no data leaked |
| AC-29 | Any AI call | Completes or fails | `ai_calls` row with model, effort, tokens, cost, latency, status |
| AC-30 | Admin edits a template | Saves | New version stored; existing tasks keep the version they used |
| AC-31 | Provider returns an error | Worker retries 3 times and fails | Status `FAILED` with a readable message; "Retry" button works; failed calls are not charged to the expert's daily limit |
| AC-32 | Browser network tab | Any page or API response | No provider API key or raw system prompt appears |

## 13. Implementation phases and sign-off

1. **Phase 1, core auth and provisioning:** users, sessions, login/logout, rate limiting, audit log, access-request form with OTP, admin approve/reject and direct create, set-password and reset links, removal of any signup or social login.
2. **Phase 2, device binding and lock:** device token, fingerprint, login algorithm 8.3, global revoke, lock email.
3. **Phase 3, network check:** IP provider integration, Tor list, cache, block/allow lists.
4. **Phase 4, admin panel:** lock queue, unlock/reset/ban, IP lists, audit viewer, 2FA for admins.
5. **Phase 5, realtime and hardening:** WebSocket force logout, unlock-request form, metrics and alerts, full AC test pass.
6. **Phase 6, task workspace:** templates, job queue, Claude generation with effort, SSE streaming, response review, history, limits, admin usage page, AC-22 to AC-32.

Each phase ships only after its acceptance criteria pass.

**Open questions**

- Which IP intelligence provider and budget per month?
- Should a locked user be able to see the lock reason (e.g. "login from a new device on 14 Oct")?
- Ban policy: after how many locks does an account get banned?
- Task workspace: what format is a Task ID (e.g. `TSK-12345`, free text, or from an external system), and is there a list of valid IDs to check against?
- Task workspace: which templates are needed at launch, and which model and effort for each?
- Task workspace: which model does the review step (e.g. a cheaper Claude model or another provider)?
- Task workspace: daily task limit per expert and monthly AI budget.

**Sign-off**

| Role | Name | Decision | Date |
| --- | --- | --- | --- |
| Website owner | | | |
| Technical lead | | | |
| QA lead | | | |
