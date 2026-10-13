"use server";

import { revalidatePath } from "next/cache";
import { getAdminGate, requireAdmin } from "@/lib/admin";
import { audit } from "@/lib/audit";
import { getClientIp } from "@/lib/client-ip";
import { db } from "@/lib/db";
import { parseCidr } from "@/lib/ip-intel";
import { sendEmail } from "@/lib/mailer";
import { recordFailure, rateLimitWait } from "@/lib/rate-limit";
import { revokeAllSessions, setSessionMfa } from "@/lib/session";
import { SITE_NAME } from "@/lib/site";
import { verifyTotp } from "@/lib/totp";

function field(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export type AdminActionState = { ok: true; message: string } | { ok: false; error: string } | undefined;

async function run(fn: () => Promise<string> | string): Promise<AdminActionState> {
  try {
    const message = await fn();
    revalidatePath("/admin");
    return { ok: true, message };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function requireNote(formData: FormData) {
  const note = field(formData, "note");
  if (note.length < 3) throw new Error("Add a short reason note (FR-32).");
  return note.slice(0, 500);
}

// ---------- 2FA ----------

export async function enableAdminTotp(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const gate = await getAdminGate();
  if (gate.state !== "needs-setup") return { ok: false, error: "2FA is already set up." };
  return checkCode(gate.admin.id, gate.admin.sessionId, field(formData, "code"), true);
}

export async function verifyAdminTotp(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const gate = await getAdminGate();
  if (gate.state !== "needs-mfa") return { ok: false, error: "Nothing to verify." };
  return checkCode(gate.admin.id, gate.admin.sessionId, field(formData, "code"), false);
}

async function checkCode(adminId: number, sessionId: string, code: string, enabling: boolean): Promise<AdminActionState> {
  const ip = await getClientIp();
  if (rateLimitWait(ip, adminId) > 0) return { ok: false, error: "Too many attempts. Try again later." };
  const { totp_secret } = db.prepare("SELECT totp_secret FROM users WHERE id = ?").get(adminId) as {
    totp_secret: string | null;
  };
  if (!totp_secret || !verifyTotp(totp_secret, code)) {
    recordFailure(ip, adminId);
    return { ok: false, error: "That code didn't match. Check your authenticator app and try again." };
  }
  if (enabling) db.prepare("UPDATE users SET totp_enabled = 1 WHERE id = ?").run(adminId);
  setSessionMfa(sessionId);
  audit("ADMIN_2FA", { userId: adminId, actorId: adminId, ip, details: { enabled: enabling } });
  revalidatePath("/admin");
  return { ok: true, message: "Verified." };
}

// ---------- locks (FR-30/31/32) ----------

type Resolution = "UNLOCK" | "UNLOCK_RESET" | "KEEP" | "BAN";
const RESOLUTIONS: Resolution[] = ["UNLOCK", "UNLOCK_RESET", "KEEP", "BAN"];

export async function resolveLock(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(async () => {
    const admin = await requireAdmin();
    const ip = await getClientIp();
    const lockId = Number(field(formData, "lockId"));
    const action = field(formData, "action") as Resolution;
    if (!RESOLUTIONS.includes(action)) throw new Error("Unknown action.");
    const note = requireNote(formData);

    const lock = db.prepare("SELECT id, user_id, resolved_at FROM lock_events WHERE id = ?").get(lockId) as
      | { id: number; user_id: number; resolved_at: number | null }
      | undefined;
    if (!lock) throw new Error("Lock not found.");
    if (lock.resolved_at) throw new Error("This lock was already resolved.");
    const user = db.prepare("SELECT id, name, email FROM users WHERE id = ?").get(lock.user_id) as {
      id: number;
      name: string;
      email: string;
    };

    const now = Date.now();
    db.transaction(() => {
      // Resolve every open lock event for the account, not just this one.
      db.prepare(
        "UPDATE lock_events SET resolved_by = ?, resolved_at = ?, resolution = ?, note = ? WHERE user_id = ? AND resolved_at IS NULL",
      ).run(admin.id, now, action, note, user.id);

      if (action === "UNLOCK" || action === "UNLOCK_RESET") {
        db.prepare("UPDATE users SET status = 'ACTIVE', locked_at = NULL, lock_reason = NULL WHERE id = ?").run(user.id);
        audit("UNLOCK", { userId: user.id, actorId: admin.id, ip, details: { resetDevice: action === "UNLOCK_RESET" } });
      }
      if (action === "UNLOCK_RESET") {
        db.prepare("DELETE FROM devices WHERE user_id = ?").run(user.id);
        audit("DEVICE_RESET", { userId: user.id, actorId: admin.id, ip, details: { via: "unlock" } });
      }
      if (action === "BAN") {
        db.prepare("UPDATE users SET status = 'BANNED' WHERE id = ?").run(user.id);
        revokeAllSessions(user.id, "BANNED");
      }
      db.prepare("DELETE FROM unlock_requests WHERE user_id = ?").run(user.id);
      audit("ADMIN_ACTION", { userId: user.id, actorId: admin.id, ip, details: { action, lockId, note } });
    }).immediate();

    if (action === "UNLOCK" || action === "UNLOCK_RESET") {
      sendEmail(
        user.email,
        `Your ${SITE_NAME} account is unlocked`,
        [
          `Hi ${user.name},`,
          "",
          "Your account has been unlocked by our team.",
          action === "UNLOCK_RESET"
            ? "Your registered device was also reset: the next browser you log in from becomes your only device."
            : "Log in again from your registered browser only. Logging in from another device will lock it again.",
        ].join("\n"),
      );
    }
    const label = { UNLOCK: "Unlocked", UNLOCK_RESET: "Unlocked and device reset", KEEP: "Kept locked", BAN: "Banned" };
    return `${label[action]}: ${user.email}`;
  });
}

// ---------- users (FR-33) ----------

export async function resetUserDevice(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(async () => {
    const admin = await requireAdmin();
    const ip = await getClientIp();
    const userId = Number(field(formData, "userId"));
    const note = requireNote(formData);
    const user = db.prepare("SELECT id, email FROM users WHERE id = ?").get(userId) as
      | { id: number; email: string }
      | undefined;
    if (!user) throw new Error("User not found.");

    const removed = db.transaction(() => {
      const { changes } = db.prepare("DELETE FROM devices WHERE user_id = ?").run(user.id);
      revokeAllSessions(user.id, "DEVICE_RESET"); // BRD §10: current session is revoked
      audit("DEVICE_RESET", { userId: user.id, actorId: admin.id, ip, details: { note } });
      audit("ADMIN_ACTION", { userId: user.id, actorId: admin.id, ip, details: { action: "RESET_DEVICE", note } });
      return changes;
    }).immediate();
    return removed ? `Device reset for ${user.email}.` : `${user.email} had no bound device; sessions ended.`;
  });
}

export async function unlockUser(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(async () => {
    const admin = await requireAdmin();
    const ip = await getClientIp();
    const userId = Number(field(formData, "userId"));
    const note = requireNote(formData);
    const user = db.prepare("SELECT id, email, status FROM users WHERE id = ?").get(userId) as
      | { id: number; email: string; status: string }
      | undefined;
    if (!user) throw new Error("User not found.");
    if (user.status === "ACTIVE") throw new Error("Account is already active.");
    db.transaction(() => {
      db.prepare("UPDATE users SET status = 'ACTIVE', locked_at = NULL, lock_reason = NULL WHERE id = ?").run(user.id);
      db.prepare(
        "UPDATE lock_events SET resolved_by = ?, resolved_at = ?, resolution = 'UNLOCK', note = ? WHERE user_id = ? AND resolved_at IS NULL",
      ).run(admin.id, Date.now(), note, user.id);
      audit("UNLOCK", { userId: user.id, actorId: admin.id, ip, details: { from: user.status } });
      audit("ADMIN_ACTION", { userId: user.id, actorId: admin.id, ip, details: { action: "UNLOCK", note } });
    }).immediate();
    return `Unlocked ${user.email}.`;
  });
}

// ---------- IP rules (FR-35) ----------

export async function addIpRule(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(async () => {
    const admin = await requireAdmin();
    const ip = await getClientIp();
    const cidr = field(formData, "cidr");
    const type = field(formData, "type");
    const note = requireNote(formData);
    const parsed = parseCidr(cidr);
    if (!parsed) throw new Error("Enter a valid IP or CIDR range, e.g. 203.0.113.7 or 203.0.113.0/24.");
    if (type !== "BLOCK" && type !== "ALLOW") throw new Error("Choose block or allow.");
    const normalized = `${parsed.address}/${parsed.prefix}`;
    db.prepare("INSERT INTO ip_rules (cidr, type, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(
      normalized,
      type,
      note,
      admin.id,
      Date.now(),
    );
    audit("ADMIN_ACTION", { actorId: admin.id, ip, details: { action: "IP_RULE_ADD", cidr: normalized, type, note } });
    return `${type === "BLOCK" ? "Blocked" : "Allowed"} ${normalized}.`;
  });
}

export async function removeIpRule(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(async () => {
    const admin = await requireAdmin();
    const ip = await getClientIp();
    const id = Number(field(formData, "ruleId"));
    const note = requireNote(formData);
    const rule = db.prepare("SELECT cidr, type FROM ip_rules WHERE id = ?").get(id) as
      | { cidr: string; type: string }
      | undefined;
    if (!rule) throw new Error("Rule not found.");
    db.prepare("DELETE FROM ip_rules WHERE id = ?").run(id);
    audit("ADMIN_ACTION", { actorId: admin.id, ip, details: { action: "IP_RULE_REMOVE", ...rule, note } });
    return `Removed ${rule.type.toLowerCase()} rule ${rule.cidr}.`;
  });
}
