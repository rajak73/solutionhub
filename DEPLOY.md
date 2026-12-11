# Deploying SolutionHub

Target: one Linux VPS running Docker, **Cloudflare → Nginx → app → Postgres + Redis**.

```
Browser ──HTTPS──▶ Cloudflare ──HTTPS (origin cert)──▶ Nginx :443 ──▶ app :3000 ──▶ Postgres, Redis
                                                       │ only accepts Cloudflare IPs      (internal network,
                                                       │ CF-Connecting-IP → X-Real-IP      no internet)
                                                       ▼
                                                   scheduler (daily db:cleanup) · backup (daily pg_dump)
                                                   worker (AI jobs: Redis queue → Anthropic API)
```

Decisions this setup is built for (15 Oct 2026): IPQualityScore for IP checks, Resend for email,
Cloudflare Turnstile for CAPTCHA, locked users see the lock reason, accounts are flagged for ban
at their 3rd lock (an admin confirms). All of them are settings in `.env.production`.

---

## 1. Before you start

| You need | Notes |
| --- | --- |
| A VPS | Ubuntu 24.04, 2 vCPU / 4 GB RAM / 40 GB disk is plenty to start. Any provider (Hetzner, DigitalOcean, AWS Lightsail, …) |
| A domain on Cloudflare | DNS managed by Cloudflare (free plan is fine) |
| IPQualityScore account | API key: ipqualityscore.com → Account Settings → API Key |
| Resend account | API key + your domain verified (Resend → Domains, add the DNS records it shows, in Cloudflare) |
| Turnstile widget | Cloudflare dashboard → Turnstile → Add widget for your domain → site key + secret key |
| An authenticator app | For the admin 2FA (Google Authenticator, Microsoft Authenticator, Authy) |
| Anthropic API key | console.anthropic.com → API keys, on a **paid plan** (NFR-15: paid tiers don't train on your data). Set a spend limit there too, as a backstop to `AI_MONTHLY_BUDGET` |

## 2. Prepare the server

```bash
# as root on the VPS
apt-get update && apt-get -y upgrade
curl -fsSL https://get.docker.com | sh          # Docker Engine + compose plugin
adduser --disabled-password deploy && usermod -aG docker deploy
# SSH keys only, no passwords
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config && systemctl reload ssh
# firewall: SSH, HTTP, HTTPS
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
```

> Docker publishes ports past `ufw`, so the real "Cloudflare only" gate is in Nginx (step 5) and,
> optionally, Authenticated Origin Pulls (step 4).

## 3. Get the code and configure it

```bash
su - deploy
git clone <your-repo-url> solutionhub && cd solutionhub
cp .env.production.example .env.production && chmod 600 .env.production
openssl rand -hex 24   # run twice: POSTGRES_PASSWORD and REDIS_PASSWORD
nano .env.production   # fill every <...>
```

Must-fill values: `SDAL_DOMAIN`, `APP_URL`, `SUPPORT_EMAIL`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`,
`IPQS_API_KEY`, `RESEND_API_KEY`, `MAIL_FROM`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`.

The app **refuses to start** if anything production needs is missing or left on a development value,
and prints the list. Don't set `SDAL_TEST_MODE` in production: it is refused unless `APP_URL` is a
localhost address. `TRUSTED_PROXY_CIDRS` is required too (`docker-compose.prod.yml` sets it to Nginx's address).

## 4. Cloudflare

1. **DNS**: an `A` record for your domain → the VPS IP, **Proxied** (orange cloud). Same for `www` if used.
2. **SSL/TLS → Overview**: mode **Full (strict)**.
3. **SSL/TLS → Origin Server → Create Certificate** (RSA, 15 years, your domain + `*.yourdomain`). Save:
   ```bash
   mkdir -p deploy/nginx/certs
   nano deploy/nginx/certs/origin.pem   # paste the certificate
   nano deploy/nginx/certs/origin.key   # paste the private key
   chmod 600 deploy/nginx/certs/origin.key
   ```
4. **SSL/TLS → Edge Certificates**: Always Use HTTPS **on**, Minimum TLS 1.2, HSTS can stay off
   in Cloudflare (the app sends its own).
5. **Recommended: Authenticated Origin Pulls** (SSL/TLS → Origin Server → on). Then put Cloudflare's
   origin-pull CA in `deploy/nginx/certs/cloudflare-origin-pull-ca.pem` and uncomment the two
   `ssl_client_certificate` / `ssl_verify_client` lines in `deploy/nginx/templates/default.conf.template`.
6. **Caching**: Rules → Cache Rules → bypass cache for `/api/*`, `/admin*`, `/login`,
   `/set-password*`, `/reset-password*` (they're per-user; Cloudflare doesn't cache HTML by default anyway).
7. **Don't** enable "Rocket Loader" (it rewrites scripts and fights the CSP).

## 5. Nginx and the real client IP

Nothing to edit. Here's what it does, so you can trust the IP checks:

- `deploy/nginx/snippets/` lists Cloudflare's IP ranges. Nginx believes `CF-Connecting-IP` **only**
  from those addresses and answers **403 to everyone else**. A direct hit on the server's IP can't
  fake a client IP.
- Nginx passes the verified IP to the app as `X-Real-IP`. The app (`TRUSTED_IP_HEADER=x-real-ip`)
  only accepts it from Nginx's fixed address `172.28.0.10` (`TRUSTED_PROXY_CIDRS`).
- `/api/auth/ws` (the instant force-logout channel) is unbuffered with a 1 h timeout.

Refresh Cloudflare's ranges monthly: `deploy/nginx/update-cloudflare-ips.sh && deploy/compose.sh exec nginx nginx -s reload`.

## 6. Build and start

```bash
deploy/compose.sh build                 # builds solutionhub-app:latest (~3–5 min)
deploy/compose.sh up -d                 # postgres, redis → migrate (+ seed template) → app, worker → nginx, scheduler, backup
deploy/compose.sh ps                    # everything "running"/"healthy"; migrate "exited (0)"
deploy/compose.sh logs -f app           # "> Ready on … client IP from "x-real-ip" (trusted proxies only)"
curl -fsS https://<yourdomain>/api/health   # {"ok":true,"postgres":true,"redis":true}
```

If the app exits at start, read the "Refusing to start" list in `deploy/compose.sh logs app`.

## 7. First admin

```bash
deploy/compose.sh run --rm app node scripts/create-admin.mjs \
  --email you@yourdomain.com --name "Your Name" --phone +919876543210
```

Open the printed link **in the browser you'll use for admin work** (it becomes the account's only
device), set a password, then go to `/admin` and scan the QR code with your authenticator app.

### AI worker (task workspace, §7H)

The `worker` service runs generation and review jobs from the Redis queue (BullMQ): 3 retries with
exponential backoff, a 10-minute timeout per job, then `FAILED`. It is on the `edge` network because
it needs the internet to reach the Anthropic API; Postgres and Redis stay internal.

- `deploy/compose.sh logs -f worker` shows `[worker] ready · queue sdal-ai · concurrency 4`.
- **Admin → Overview** shows the worker heartbeat; red means no worker is running and tasks stay `QUEUED`.
- More throughput: raise `AI_WORKER_CONCURRENCY`, or `deploy/compose.sh up -d --scale worker=2`.
- On stop or update it lets running jobs finish and save (`stop_grace_period: 11m`), so a
  `docker compose up -d` after a release can take up to 11 minutes while a long generation finishes.
- Settings: `ANTHROPIC_API_KEY` (required), `REVIEW_PROVIDER=anthropic` (the only adapter so far),
  `AI_DEFAULT_GENERATION_MODEL` / `AI_DEFAULT_REVIEW_MODEL` / `AI_DEFAULT_EFFORT` (used only for the
  seeded template; templates carry their own models afterwards), `AI_DAILY_TASK_LIMIT`,
  `AI_MONTHLY_BUDGET` + `AI_BUDGET_CURRENCY` (starting values, editable in **Admin → AI usage**).

## 8. Smoke test (10 minutes)

1. `/request-access` from your phone on mobile data: the email code arrives (Resend), the Turnstile widget shows.
2. Approve it in **Admin → Access requests**: the set-password email arrives; open it, set a password.
3. Log in to that account from a second browser: the first is pushed to "Account locked" within seconds,
   the second shows "What happened: Safari on iPhone …", the owner gets a lock email.
4. **Admin → Locked accounts**: the lock is there with evidence; unlock it.
5. Turn on a VPN and open `/login`: "Login is not allowed from this network".
6. **Admin → Audit log** shows all of the above.
7. Log in as an expert, **My tasks → + New task**, Task ID `SMOKE-1`: the draft streams in; paste a
   response, the review appears beside it. **Admin → AI usage** shows both calls and their cost.

## 9. Backups and restore

- The `backup` service runs `pg_dump` daily at `BACKUP_HOUR_UTC` (default 21 UTC = 02:30 IST) into
  `./backups/sdal-<timestamp>.dump`, checks each dump is readable, and keeps `BACKUP_KEEP_DAYS` (14).
- **Copy backups off the server.** Set `BACKUP_UPLOAD_CMD` (e.g. rclone/S3) or sync `./backups`
  from elsewhere. A backup that lives only on the same disk isn't a backup.
- Backup now: `deploy/compose.sh exec backup sh /backup/backup.sh --now`
- Restore (stops the app, replaces all data, asks for confirmation):
  `deploy/backup/restore.sh backups/sdal-<timestamp>.dump`
- Redis holds sessions, rate limits and caches only. Its data persists in a volume (AOF); if lost,
  people simply log in again. No separate backup is needed.
- **Test a restore** on a spare machine before go-live, then every quarter.

## 10. Scheduled jobs

| Job | Where | When |
| --- | --- | --- |
| `db:cleanup`: audit rows > 12 months (FR-52), expired codes/links/sessions | `scheduler` service | daily at `CLEANUP_AT_UTC` (21:30 UTC) |
| Postgres backup | `backup` service | daily at `BACKUP_HOUR_UTC` |
| Cloudflare IP ranges refresh | manual / host cron | monthly |
| Tor exit list | inside the app | hourly, automatic |
| AI generation / review jobs | `worker` service | continuously, from the Redis queue |

Check: `deploy/compose.sh logs scheduler | tail` shows "next cleanup at …".

## 11. Updating

```bash
git pull
deploy/compose.sh build
deploy/compose.sh up -d          # runs new migrations first, then restarts the app
```

Take a backup first (`… backup.sh --now`) when a release contains a new file in `db/migrations/`.

## 12. Monitoring

- **Admin → Overview**: logins, binds, locks, network blocks, IP-provider latency/errors, a red
  banner on a lock spike (> 3× daily average) and accounts flagged for ban.
- Point an uptime monitor (UptimeRobot, Better Stack, …) at `https://<yourdomain>/api/health`.
- **Admin → AI usage**: calls, tokens and cost by day, expert and model, failed calls, budget. At 80%
  of the monthly budget a banner appears and every admin gets one email; at 100% new tasks and
  reviews are refused until next month or until an admin raises the budget.
- `deploy/compose.sh logs --since 1h app` (and `worker`) for errors; logs rotate at 5 × 20 MB per container.

---

## Go-live checklist

**Configuration**
- [ ] `.env.production` filled; no `<...>` left; `chmod 600`; not in git
- [ ] `IP_PROVIDER=ipqs` with a valid key; IPQS plan covers the expected lookups/month
- [ ] `MAIL_DRIVER=resend`; domain verified in Resend (SPF/DKIM green); `MAIL_FROM` uses that domain
- [ ] `CAPTCHA_PROVIDER=turnstile` with the production site/secret keys
- [ ] `SUPPORT_EMAIL` is a real, monitored inbox
- [ ] `ANTHROPIC_API_KEY` set (paid plan); `AI_MOCK` not set; `AI_MONTHLY_BUDGET` agreed with the owner
- [ ] Worker running (Admin → Overview heartbeat green); smoke test step 7 passed
- [ ] `SDAL_TEST_MODE` not set; app starts without a "Refusing to start" message

**Network and TLS**
- [ ] Cloudflare DNS proxied (orange), SSL **Full (strict)**, origin certificate installed
- [ ] `curl -I https://<server-ip> -k` straight to the server returns **403** (only Cloudflare gets in)
- [ ] Logs show `client IP from "x-real-ip" (trusted proxies only)`; Admin → Audit log shows real visitor IPs, not 172.28.x.x
- [ ] Authenticated Origin Pulls on (recommended)
- [ ] Response headers include `Strict-Transport-Security: max-age=31536000; includeSubDomains` and the CSP

**Accounts and security**
- [ ] First admin created, 2FA set up, recovery plan for a lost authenticator (a second admin)
- [ ] Smoke test (section 8) passed end to end, including the lock email and "What happened"
- [ ] Privacy notice (`/privacy`) reviewed for the DPDP Act 2023; support address correct
- [ ] Someone owns the admin lock queue daily (BRD assumption)

**Data**
- [ ] First backup taken and **copied off the server**
- [ ] A restore tested on another machine
- [ ] `scheduler` logs show the next cleanup time

**Accepted risks (see `docs/sdal-final-report.md`)**
- [ ] CSP keeps `'unsafe-inline'` for scripts (needed by Partial Prerendering)
- [ ] Honest users who clear data or switch browsers will be locked (agreed policy)
