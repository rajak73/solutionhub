import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { Suspense } from "react";
import {
  addIpRule,
  approveRequest,
  createAccount,
  rejectRequest,
  removeIpRule,
  resendSetup,
  resetUserDevice,
  resolveLock,
  unlockUser,
} from "@/app/actions/admin";
import { PhoneInput } from "@/components/form";
import { getAdminGate } from "@/lib/admin";
import {
  auditEvents,
  listAccessRequests,
  listAudit,
  listIpRules,
  listLocks,
  listOutbox,
  listUnlockRequests,
  listUsers,
  overviewMetrics,
} from "@/lib/admin-queries";
import { ensureTotpSecret } from "@/lib/admin-service";
import { config } from "@/lib/config";
import { totpUri } from "@/lib/totp";
import { describeUserAgent } from "@/lib/ua";
import { ActionForm } from "./action-form";
import { AiUsage, BudgetBanner, Templates, WorkerHealthCard } from "./ai-sections";
import { TotpCodeForm } from "./mfa-forms";

export const metadata: Metadata = { title: "Admin" };

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "requests", label: "Access requests" },
  { id: "create", label: "Add account" },
  { id: "locks", label: "Locked accounts" },
  { id: "users", label: "Users" },
  { id: "templates", label: "Prompt templates" },
  { id: "ai", label: "AI usage" },
  { id: "ip", label: "IP rules" },
  { id: "audit", label: "Audit log" },
  { id: "outbox", label: "Email outbox" },
] as const;
type TabId = (typeof TABS)[number]["id"];

type Search = { tab?: string; q?: string; userId?: string; event?: string };

export default function AdminPage(props: PageProps<"/admin">) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
      <Suspense fallback={<p className="text-muted">Loading admin panel…</p>}>
        <AdminContent searchParams={props.searchParams as Promise<Search>} />
      </Suspense>
    </div>
  );
}

async function AdminContent({ searchParams }: { searchParams: Promise<Search> }) {
  const gate = await getAdminGate();
  if (gate.state === "anonymous") redirect("/login");
  if (gate.state === "forbidden") {
    return <Centered title="Admins only" body="Your account doesn't have access to this page." />;
  }
  if (gate.state === "needs-setup") return <TotpSetup userId={gate.admin.uid} email={gate.admin.email} />;
  if (gate.state === "needs-mfa") {
    return (
      <Centered title="Confirm it's you" body="Enter the code from your authenticator app to open the admin panel.">
        <TotpCodeForm mode="verify" />
      </Centered>
    );
  }

  const sp = await searchParams;
  const tab: TabId = TABS.some((t) => t.id === sp.tab) ? (sp.tab as TabId) : "overview";
  const m = await overviewMetrics();
  const badges: Partial<Record<TabId, number>> = { requests: m.pending_requests, locks: m.open_locks };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-violet">Admin panel</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">Accounts &amp; protection</h1>
        </div>
        <p className="text-sm text-muted">Signed in as {gate.admin.email} · 2FA verified</p>
      </div>

      <BudgetBanner />

      <nav className="mt-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="Admin sections">
        {TABS.map((t) => (
          <Link
            key={t.id}
            href={`/admin?tab=${t.id}`}
            aria-current={tab === t.id ? "page" : undefined}
            className={`-mb-px shrink-0 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors ${
              tab === t.id ? "border-foreground text-foreground" : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            {t.label}
            {!!badges[t.id] && (
              <span className="ml-1.5 rounded-full bg-danger px-1.5 py-0.5 text-[11px] font-bold text-white">{badges[t.id]}</span>
            )}
          </Link>
        ))}
      </nav>

      <div className="mt-8">
        {tab === "overview" && <Overview m={m} />}
        {tab === "requests" && <Requests />}
        {tab === "create" && <CreateAccount />}
        {tab === "locks" && <Locks />}
        {tab === "users" && <Users q={sp.q ?? ""} />}
        {tab === "ip" && <IpRules />}
        {tab === "audit" && <Audit userId={sp.userId ?? ""} event={sp.event ?? ""} />}
        {tab === "outbox" && <Outbox />}
        {tab === "templates" && <Templates />}
        {tab === "ai" && <AiUsage />}
      </div>
    </>
  );
}

// ---------- 2FA setup (NFR-03) ----------

async function TotpSetup({ userId, email }: { userId: number; email: string }) {
  const secret = await ensureTotpSecret(userId);
  const qr = await QRCode.toDataURL(totpUri(secret, email, config.admin.issuer), { margin: 1, width: 220 });
  return (
    <Centered
      title="Set up two-factor authentication"
      body="The admin panel requires 2FA. Scan this QR code with Google Authenticator, Microsoft Authenticator or Authy, then enter the 6-digit code."
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL */}
      <img src={qr} alt="QR code for your authenticator app" width={220} height={220} className="mx-auto rounded-xl border border-border bg-white p-2" />
      <p className="mt-3 text-center text-xs text-muted">
        Can&apos;t scan? Enter this key: <code className="font-mono break-all text-foreground">{secret}</code>
      </p>
      <div className="mt-6">
        <TotpCodeForm mode="setup" />
      </div>
    </Centered>
  );
}

// ---------- overview (NFR-12) ----------

function Overview({ m }: { m: Awaited<ReturnType<typeof overviewMetrics>> }) {
  const stats = [
    { label: "Logins", value: m.logins, tone: "bg-mint-soft" },
    { label: "New device binds", value: m.binds, tone: "bg-sky-soft" },
    { label: "Accounts locked", value: m.locks, tone: "bg-pink-soft" },
    { label: "Network blocks", value: m.ip_blocks, tone: "bg-violet-soft" },
    { label: "Failed logins", value: m.login_fails, tone: "bg-gold-soft" },
    { label: "Access requests", value: m.requests, tone: "bg-subtle" },
  ];
  return (
    <div className="space-y-6">
      {m.lockSpike && (
        <Alert tone="danger">
          🚨 Lock spike: {m.locks} accounts locked in the last 24 h, more than 3× the recent daily average (
          {m.dailyAvg.toFixed(1)}). Check for false positives.
        </Alert>
      )}
      {m.provider.errorsLastHour > 0 && (
        <Alert tone="gold">
          ⚠️ The IP provider failed {m.provider.errorsLastHour} time(s) in the last hour.{" "}
          {config.ip.failClosed ? "Unknown IPs were refused (fail-closed)." : "Unknown IPs were let through (fail-open)."}
        </Alert>
      )}
      <div className="flex flex-wrap gap-3">
        <Link href="/admin?tab=requests" className="rounded-xl border-2 border-foreground bg-card px-4 py-2 text-sm font-semibold">
          📥 {m.pending_requests} pending request{m.pending_requests === 1 ? "" : "s"}
        </Link>
        <Link href="/admin?tab=locks" className="rounded-xl border-2 border-foreground bg-card px-4 py-2 text-sm font-semibold">
          🔒 {m.open_locks} open lock{m.open_locks === 1 ? "" : "s"}
        </Link>
        {m.ban_flagged > 0 && (
          <Link href="/admin?tab=locks" className="rounded-xl border-2 border-danger bg-danger-soft px-4 py-2 text-sm font-semibold text-danger">
            🚩 {m.ban_flagged} flagged for ban
          </Link>
        )}
      </div>
      <WorkerHealthCard />
      <p className="text-sm text-muted">Last 24 hours</p>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        {stats.map((s) => (
          <div key={s.label} className={`rounded-2xl border-2 border-foreground p-5 ${s.tone}`}>
            <p className="text-sm font-medium text-foreground/70">{s.label}</p>
            <p className="mt-1 text-4xl font-bold tabular-nums">{s.value}</p>
          </div>
        ))}
      </div>
      <p className="text-sm text-muted">
        {m.users} accounts · {m.locked} locked · {m.banned} banned · IP provider <strong>{m.provider.name}</strong>
        {m.provider.p95LatencyMs !== null && <> · p95 lookup {m.provider.p95LatencyMs} ms ({m.provider.samples} samples)</>}
      </p>
    </div>
  );
}

// ---------- access requests (FR-64/65) ----------

async function Requests() {
  const pending = await listAccessRequests("PENDING");
  const reviewed = await listAccessRequests("REVIEWED", 20);
  return (
    <div className="space-y-10">
      <section>
        <h2 className="text-xl font-bold">Pending ({pending.length})</h2>
        {pending.length === 0 && <Empty>No pending requests.</Empty>}
        <div className="mt-4 space-y-5">
          {pending.map((r) => (
            <article key={r.id} className="rounded-2xl border-2 border-foreground bg-card p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold">{r.full_name}</p>
                  <p className="text-sm text-muted">
                    {r.email} <span className="text-mint">✓ verified</span> · {r.phone}
                    {r.phone_verified_at && <span className="text-mint"> ✓</span>}
                  </p>
                </div>
                <p className="text-sm text-muted">Requested {fmt(r.created_at)}</p>
              </div>
              {(r.organisation || r.reason) && (
                <dl className="mt-4 grid gap-2 rounded-xl bg-subtle p-4 text-sm sm:grid-cols-[8rem_1fr]">
                  {r.organisation && (
                    <>
                      <dt className="text-muted">Organisation</dt>
                      <dd>{r.organisation}</dd>
                    </>
                  )}
                  {r.reason && (
                    <>
                      <dt className="text-muted">Reason</dt>
                      <dd className="whitespace-pre-wrap">{r.reason}</dd>
                    </>
                  )}
                </dl>
              )}
              <p className="mt-3 text-xs text-muted">From IP {r.ip}</p>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <ActionForm action={approveRequest} submitLabel="Approve" tone="mint" notePlaceholder="Note, e.g. verified student">
                  <input type="hidden" name="requestId" value={r.id} />
                </ActionForm>
                <ActionForm action={rejectRequest} submitLabel="Reject" tone="danger" notePlaceholder="Reason for rejecting">
                  <input type="hidden" name="requestId" value={r.id} />
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <input type="checkbox" name="notify" defaultChecked /> Email the requester
                  </label>
                </ActionForm>
              </div>
            </article>
          ))}
        </div>
      </section>
      <section>
        <h2 className="text-xl font-bold">Recently reviewed</h2>
        {reviewed.length === 0 ? (
          <Empty>Nothing reviewed yet.</Empty>
        ) : (
          <Table
            head={["Name", "Email", "Decision", "By", "When", "Note"]}
            rows={reviewed.map((r) => [r.full_name, r.email, r.status, r.reviewer ?? "", r.reviewed_at ? fmt(r.reviewed_at) : "", r.note ?? ""])}
          />
        )}
      </section>
    </div>
  );
}

// ---------- direct create (FR-66) ----------

function CreateAccount() {
  const input = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-gold";
  return (
    <section className="max-w-xl rounded-2xl border border-border bg-card p-6">
      <h2 className="text-lg font-semibold">Create an account</h2>
      <p className="mt-1 text-sm text-muted">
        The person gets a one-time link (valid {config.setPasswordTtlMs / 3_600_000} h) to set their own password. You never see or set
        it.
      </p>
      <ActionForm action={createAccount} submitLabel="Create account" className="mt-5" notePlaceholder="Reason, e.g. new batch student">
        <div className="space-y-3">
          <label className="block text-sm font-medium">
            Full name
            <input name="fullName" required className={`mt-1 ${input}`} />
          </label>
          <label className="block text-sm font-medium">
            Email
            <input name="email" type="email" required className={`mt-1 ${input}`} />
          </label>
          <div className="text-sm font-medium">
            Mobile
            <div className="mt-1">
              <PhoneInput />
            </div>
          </div>
          <label className="block text-sm font-medium">
            Username <span className="font-normal text-muted">(optional, can be used to log in)</span>
            <input name="username" pattern="[a-z0-9][a-z0-9._\-]{2,29}" className={`mt-1 ${input}`} />
          </label>
        </div>
      </ActionForm>
    </section>
  );
}

// ---------- locks (FR-30/31) ----------

async function Locks() {
  const [open, resolved, requests] = await Promise.all([listLocks(true), listLocks(false, 20), listUnlockRequests()]);
  return (
    <div className="space-y-10">
      <section>
        <h2 className="text-xl font-bold">Open locks ({open.length})</h2>
        {open.length === 0 && <Empty>No locked accounts waiting. 🎉</Empty>}
        <div className="mt-4 space-y-5">
          {open.map((l) => (
            <article key={l.id} className="rounded-2xl border-2 border-foreground bg-card p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold">{l.full_name}</p>
                  <p className="text-sm text-muted">
                    {l.email} · {l.phone}
                  </p>
                </div>
                <div className="text-right text-sm">
                  <StatusBadge status={l.status} />
                  <p className="mt-1 text-muted">Locked {fmt(l.created_at)}</p>
                </div>
              </div>
              <div className="mt-5 grid gap-4 md:grid-cols-2">
                <Evidence
                  title="Registered device"
                  tone="bg-mint-soft"
                  rows={[
                    ["Browser", describeUserAgent(l.bound_user_agent)],
                    ["Last IP", l.bound_ip ?? "—"],
                    ["Fingerprint", short(l.bound_fingerprint_hash)],
                  ]}
                  ua={l.bound_user_agent}
                />
                <Evidence
                  title="Login attempt that caused the lock"
                  tone="bg-pink-soft"
                  rows={[
                    ["Browser", describeUserAgent(l.attempt_user_agent)],
                    ["IP", l.attempt_ip],
                    ["Location", l.attempt_geo || "Unknown"],
                    ["Fingerprint", short(l.attempt_fingerprint_hash)],
                  ]}
                  ua={l.attempt_user_agent}
                />
              </div>
              {l.lock_count >= config.banFlagAfterLocks && (
                <p role="alert" className="mt-4 rounded-xl border-2 border-danger bg-danger-soft p-3 text-sm font-semibold text-danger">
                  🚩 Flagged for ban: lock #{l.lock_count} for this account (policy: ban after {config.banFlagAfterLocks}). &quot;Ban
                  account&quot; is pre-selected; you still decide.
                </p>
              )}
              {l.bound_fingerprint_hash === l.attempt_fingerprint_hash && (
                <p className="mt-4 rounded-xl bg-sky-soft p-3 text-sm">
                  💡 Both fingerprints match: this was probably the <strong>same browser</strong> after clearing cookies/site
                  data, not a different person.
                </p>
              )}
              {requests
                .filter((r) => r.user_id === l.user_id)
                .map((r, i) => (
                  <blockquote key={i} className="mt-4 rounded-xl border-l-4 border-gold bg-gold-soft p-3 text-sm">
                    <p className="font-semibold">Unlock request · {fmt(r.created_at)}</p>
                    <p className="mt-1 whitespace-pre-wrap">{r.message}</p>
                  </blockquote>
                ))}
              <ActionForm action={resolveLock} submitLabel="Apply" className="mt-5">
                <input type="hidden" name="lockId" value={l.id} />
                <fieldset className="flex flex-wrap gap-2">
                  <legend className="sr-only">Action</legend>
                  {[
                    ["UNLOCK", "Unlock (keep device)"],
                    ["UNLOCK_RESET", "Unlock + reset device"],
                    ["KEEP", "Keep locked"],
                    ["BAN", "Ban account"],
                  ].map(([value, label], i) => (
                    <label
                      key={value}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-foreground has-[:checked]:bg-subtle"
                    >
                      <input
                        type="radio"
                        name="action"
                        value={value}
                        defaultChecked={l.lock_count >= config.banFlagAfterLocks ? value === "BAN" : i === 0}
                        required
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
              </ActionForm>
            </article>
          ))}
        </div>
      </section>
      <section>
        <h2 className="text-xl font-bold">Recently resolved</h2>
        {resolved.length === 0 ? (
          <Empty>Nothing resolved yet.</Empty>
        ) : (
          <Table
            head={["Account", "Locked", "Resolution", "By", "Note"]}
            rows={resolved.map((l) => [l.email, fmt(l.created_at), l.resolution ?? "", l.resolver ?? "", l.note ?? ""])}
          />
        )}
      </section>
    </div>
  );
}

function Evidence({ title, tone, rows, ua }: { title: string; tone: string; rows: [string, string][]; ua: string | null }) {
  return (
    <div className={`rounded-xl p-4 ${tone}`}>
      <p className="text-sm font-semibold">{title}</p>
      <dl className="mt-2 grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-foreground/60">{k}</dt>
            <dd className="min-w-0 font-medium break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {ua && <p className="mt-2 font-mono text-[11px] break-all text-foreground/50">{ua}</p>}
    </div>
  );
}

// ---------- users (FR-33, FR-67) ----------

async function Users({ q }: { q: string }) {
  const users = await listUsers(q);
  return (
    <div className="space-y-5">
      <form className="flex gap-2" action="/admin">
        <input type="hidden" name="tab" value="users" />
        <input
          name="q"
          defaultValue={q}
          placeholder="Search name, email, username or phone"
          aria-label="Search users"
          className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3.5 py-2.5 outline-none focus:border-gold"
        />
        <button className="rounded-xl bg-foreground px-4 text-sm font-semibold text-background">Search</button>
      </form>
      {users.length === 0 && <Empty>No users found.</Empty>}
      {users.map((u) => (
        <article key={u.id} className="rounded-2xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">
                {u.full_name} {u.role === "ADMIN" && <span className="ml-1 text-xs font-bold text-violet">ADMIN</span>}
              </p>
              <p className="text-sm text-muted">
                {u.email}
                {u.username && <> · @{u.username}</>} · {u.phone}
              </p>
            </div>
            <div className="flex gap-2">
              {u.must_set_password && (
                <span className="rounded-full bg-gold-soft px-2.5 py-0.5 text-xs font-bold text-gold">SETUP PENDING</span>
              )}
              <StatusBadge status={u.status} />
            </div>
          </div>
          <p className="mt-3 text-sm">
            <span className="text-muted">Bound device: </span>
            {u.device_ua ? (
              <>
                <strong>{describeUserAgent(u.device_ua)}</strong>
                <span className="text-muted">
                  {" "}
                  · bound {fmt(u.bound_at!)} · last seen {fmt(u.last_seen_at!)}
                </span>
              </>
            ) : (
              <span className="text-muted">none (next login binds a device)</span>
            )}
          </p>
          {u.must_set_password && (
            <p className="mt-1 text-sm text-muted">
              Set-password link:{" "}
              {u.setup_link_expires && u.setup_link_expires > new Date(0) ? `expires ${fmt(u.setup_link_expires)}` : "none active"}
            </p>
          )}
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {u.must_set_password ? (
              <ActionForm action={resendSetup} submitLabel="Resend setup link" notePlaceholder="Reason, e.g. link expired">
                <input type="hidden" name="userId" value={u.id} />
              </ActionForm>
            ) : (
              <ActionForm action={resetUserDevice} submitLabel="Reset device" notePlaceholder="Reason, e.g. user got a new laptop">
                <input type="hidden" name="userId" value={u.id} />
              </ActionForm>
            )}
            {u.status !== "ACTIVE" && (
              <ActionForm action={unlockUser} submitLabel="Unlock" tone="mint">
                <input type="hidden" name="userId" value={u.id} />
              </ActionForm>
            )}
          </div>
          <Link href={`/admin?tab=audit&userId=${u.id}`} className="mt-3 inline-block text-sm font-medium underline underline-offset-2">
            View audit trail →
          </Link>
        </article>
      ))}
    </div>
  );
}

// ---------- IP rules (FR-35) ----------

async function IpRules() {
  const rules = await listIpRules();
  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <h2 className="text-lg font-semibold">Add a rule</h2>
        <p className="mt-1 text-sm text-muted">
          Allow rules override everything (e.g. an office IP wrongly flagged as a proxy). Block rules refuse an IP or range
          before the password check.
        </p>
        <ActionForm action={addIpRule} submitLabel="Add rule" className="mt-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              name="cidr"
              required
              placeholder="203.0.113.7 or 203.0.113.0/24"
              aria-label="IP or CIDR range"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-gold"
            />
            <select name="type" aria-label="Rule type" className="rounded-lg border border-border bg-background px-3 py-2 text-sm" defaultValue="BLOCK">
              <option value="BLOCK">Block</option>
              <option value="ALLOW">Allow</option>
            </select>
          </div>
        </ActionForm>
      </section>
      <section>
        <h2 className="text-lg font-semibold">Rules ({rules.length})</h2>
        {rules.length === 0 && <Empty>No rules yet.</Empty>}
        <div className="mt-3 space-y-3">
          {rules.map((r) => (
            <div key={r.id} className="rounded-xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${r.type === "BLOCK" ? "bg-danger-soft text-danger" : "bg-mint-soft text-mint"}`}>
                  {r.type}
                </span>
                <code className="font-mono font-semibold">{r.cidr}</code>
                <span className="text-sm text-muted">
                  {r.note} · {r.creator ?? "system"} · {fmt(r.created_at)}
                </span>
              </div>
              <ActionForm action={removeIpRule} submitLabel="Remove" tone="danger" className="mt-3">
                <input type="hidden" name="ruleId" value={r.id} />
              </ActionForm>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

// ---------- audit (FR-51) ----------

async function Audit({ userId, event }: { userId: string; event: string }) {
  const filter = {
    userId: /^\d+$/.test(userId) ? Number(userId) : undefined,
    event: /^[A-Z_0-9]+$/.test(event) ? event : undefined,
  };
  const [rows, events] = await Promise.all([listAudit(filter), auditEvents()]);
  return (
    <div className="space-y-4">
      <form action="/admin" className="flex flex-wrap gap-2">
        <input type="hidden" name="tab" value="audit" />
        <input name="userId" defaultValue={userId} placeholder="User ID" aria-label="Filter by user ID" className="w-28 rounded-xl border border-border bg-background px-3 py-2 text-sm" />
        <select name="event" defaultValue={event} aria-label="Filter by event" className="rounded-xl border border-border bg-background px-3 py-2 text-sm">
          <option value="">All events</option>
          {events.map((e) => (
            <option key={e}>{e}</option>
          ))}
        </select>
        <button className="rounded-xl bg-foreground px-4 py-2 text-sm font-semibold text-background">Filter</button>
      </form>
      <p className="text-xs text-muted">Append-only. Newest first, up to 200 rows. Kept for 12 months.</p>
      {rows.length === 0 ? (
        <Empty>No audit events.</Empty>
      ) : (
        <Table
          head={["Time", "Event", "User", "Actor", "IP", "Details"]}
          rows={rows.map((r) => [
            fmt(r.created_at),
            r.event,
            r.user_email ?? "—",
            r.actor_email ?? "—",
            r.ip || "—",
            Object.keys(r.details).length ? JSON.stringify(r.details) : "",
          ])}
          mono={[1, 4, 5]}
        />
      )}
    </div>
  );
}

// ---------- outbox ----------

async function Outbox() {
  const mails = await listOutbox();
  const isConsole = config.mail.driver === "console";
  return (
    <div className="space-y-4">
      {isConsole ? (
        <Alert tone="gold">
          Mail driver is <strong>console</strong> (development): emails are only saved here, not delivered. Set MAIL_DRIVER=resend
          or smtp to send them.
        </Alert>
      ) : (
        <p className="text-sm text-muted">Bodies aren&apos;t stored for real deliveries, so links and codes never sit in the database.</p>
      )}
      {mails.length === 0 && <Empty>No emails yet.</Empty>}
      {mails.map((m) => (
        <details key={m.id} className="rounded-xl border border-border bg-card p-4">
          <summary className="cursor-pointer text-sm">
            <strong>{m.subject}</strong>{" "}
            <span className="text-muted">
              → {m.to_email} · {fmt(m.created_at)} · {m.kind}
            </span>{" "}
            {m.sent_at ? <span className="text-mint">sent</span> : m.error ? <span className="text-danger">failed</span> : <span className="text-muted">queued</span>}
          </summary>
          {m.body ? <pre className="mt-3 font-sans text-sm whitespace-pre-wrap">{m.body}</pre> : <p className="mt-3 text-sm text-muted">Body not stored.</p>}
          {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
        </details>
      ))}
    </div>
  );
}

// ---------- small pieces ----------

function fmt(d: Date) {
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
}

function short(hash: string | null) {
  return hash ? `${hash.slice(0, 10)}…` : "—";
}

function StatusBadge({ status }: { status: string }) {
  const tone = status === "ACTIVE" ? "bg-mint-soft text-mint" : status === "LOCKED" ? "bg-pink-soft text-pink" : "bg-danger-soft text-danger";
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${tone}`}>{status}</span>;
}

function Alert({ tone, children }: { tone: "danger" | "gold"; children: React.ReactNode }) {
  const cls = tone === "danger" ? "border-danger/40 bg-danger-soft text-danger" : "border-gold/40 bg-gold-soft";
  return <div className={`rounded-xl border p-4 text-sm font-medium ${cls}`}>{children}</div>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 rounded-xl border border-dashed border-border p-6 text-center text-muted">{children}</p>;
}

function Table({ head, rows, mono = [] }: { head: string[]; rows: string[][]; mono?: number[] }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-xl border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-subtle text-xs text-muted uppercase">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-semibold whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border align-top">
              {r.map((c, j) => (
                <td key={j} className={`px-3 py-2 ${mono.includes(j) ? "font-mono text-xs break-all" : ""} ${j === 0 ? "whitespace-nowrap" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Centered({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-md py-8 text-center">
      <span aria-hidden="true" className="text-5xl">
        🛡️
      </span>
      <h1 className="mt-4 text-2xl font-bold tracking-tight">{title}</h1>
      <p className="mt-2 text-muted">{body}</p>
      {children && <div className="mt-8 rounded-2xl border border-border bg-card p-6 text-left">{children}</div>}
    </div>
  );
}
