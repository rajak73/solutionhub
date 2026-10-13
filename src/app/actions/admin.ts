"use server";

import { revalidatePath } from "next/cache";
import { getAdminGate, requireAdmin } from "@/lib/admin";
import {
  addIpRule as addRule,
  removeIpRule as removeRule,
  resetDevice,
  resolveLock as resolve,
  unlockUser as unlock,
  verifyAdminCode,
  type Resolution,
} from "@/lib/admin-service";
import { getClientIp } from "@/lib/client-ip";
import { ServiceError } from "@/lib/errors";
import {
  approveAccessRequest,
  createAccount as create,
  rejectAccessRequest,
  resendSetupLink,
} from "@/lib/provisioning";

// Thin wrappers over the same services the /api/admin/* endpoints use.

export type AdminActionState =
  | { ok: true; message: string }
  | { ok: false; error: string; fields?: Record<string, string | string[]> }
  | undefined;

function field(formData: FormData, key: string) {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

async function run(fn: (adminId: number, ip: string) => Promise<string>): Promise<AdminActionState> {
  try {
    const admin = await requireAdmin();
    const message = await fn(admin.uid, await getClientIp());
    revalidatePath("/admin");
    return { ok: true, message };
  } catch (err) {
    if (err instanceof ServiceError) return { ok: false, error: err.message, fields: err.fields };
    console.error("[admin action]", err);
    return { ok: false, error: "Something went wrong." };
  }
}

// ---------- 2FA ----------

export async function verifyTotp(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const gate = await getAdminGate();
  if (gate.state !== "needs-setup" && gate.state !== "needs-mfa") return { ok: false, error: "Nothing to verify." };
  try {
    await verifyAdminCode(gate.admin, field(formData, "code"), await getClientIp());
    revalidatePath("/admin");
    return { ok: true, message: "Verified." };
  } catch (err) {
    return { ok: false, error: err instanceof ServiceError ? err.message : "Something went wrong." };
  }
}

// ---------- access requests (FR-64..67) ----------

export async function approveRequest(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await approveAccessRequest(Number(field(formData, "requestId")), adminId, field(formData, "note"), ip);
    return `Approved. Account created for ${r.email}; set-password link sent.`;
  });
}

export async function rejectRequest(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    await rejectAccessRequest(Number(field(formData, "requestId")), adminId, field(formData, "note"), ip, formData.get("notify") === "on");
    return "Request rejected.";
  });
}

export async function createAccount(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await create(
      {
        fullName: field(formData, "fullName"),
        email: field(formData, "email"),
        dialCode: field(formData, "dialCode"),
        phone: field(formData, "phone"),
        username: field(formData, "username"),
        note: field(formData, "note"),
      },
      adminId,
      ip,
    );
    return `Account created for ${r.email}; set-password link sent.`;
  });
}

export async function resendSetup(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    await resendSetupLink(Number(field(formData, "userId")), adminId, field(formData, "note"), ip);
    return "New set-password link sent; the old one no longer works.";
  });
}

// ---------- locks and users (FR-30..33) ----------

export async function resolveLock(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await resolve(Number(field(formData, "lockId")), field(formData, "action") as Resolution, field(formData, "note"), adminId, ip);
    const label = { UNLOCK: "Unlocked", UNLOCK_RESET: "Unlocked and device reset", KEEP: "Kept locked", BAN: "Banned" }[r.action];
    return `${label}: ${r.email}`;
  });
}

export async function resetUserDevice(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await resetDevice(Number(field(formData, "userId")), field(formData, "note"), adminId, ip);
    return r.removed ? `Device reset for ${r.email}.` : `${r.email} had no bound device; sessions ended.`;
  });
}

export async function unlockUser(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await unlock(Number(field(formData, "userId")), field(formData, "note"), adminId, ip);
    return `Unlocked ${r.email}.`;
  });
}

// ---------- IP rules (FR-35) ----------

export async function addIpRule(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await addRule(field(formData, "cidr"), field(formData, "type"), field(formData, "note"), adminId, ip);
    return `${r.type === "BLOCK" ? "Blocked" : "Allowed"} ${r.cidr}.`;
  });
}

export async function removeIpRule(_prev: AdminActionState, formData: FormData) {
  return run(async (adminId, ip) => {
    const r = await removeRule(Number(field(formData, "ruleId")), field(formData, "note"), adminId, ip);
    return `Removed ${r.type.toLowerCase()} rule ${r.cidr}.`;
  });
}
