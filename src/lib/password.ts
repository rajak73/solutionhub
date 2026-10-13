import "server-only";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { hash as argonHash, verify as argonVerify } from "@node-rs/argon2";
import { config } from "./config";

// NFR-01: argon2id (the library default) with OWASP-recommended cost.
const ARGON_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return argonHash(password, ARGON_OPTIONS);
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored?.startsWith("$argon2")) return false;
  try {
    return await argonVerify(stored, password);
  } catch {
    return false;
  }
}

// Used when no user matches, so a failed lookup takes as long as a wrong password.
let dummyHash: Promise<string> | null = null;
export async function burnPasswordCheck(password: string) {
  dummyHash ??= hashPassword("dummy-password-for-timing");
  await verifyPassword(password, await dummyHash);
}

// ---------- FR-68 policy ----------

let common: Set<string> | null = null;
function commonPasswords() {
  if (!common) {
    try {
      const file = path.join(process.cwd(), "src", "lib", "data", "common-passwords.txt");
      common = new Set(fs.readFileSync(file, "utf8").split("\n").map((l) => l.trim().toLowerCase()).filter(Boolean));
    } catch {
      common = new Set(); // list missing in this deployment: length rule still applies
    }
  }
  return common;
}

/** Have I Been Pwned range API (k-anonymity: only the first 5 hash chars leave the server). */
async function isBreached(password: string): Promise<boolean> {
  const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, {
      headers: { "Add-Padding": "true" },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false;
    const suffix = sha1.slice(5);
    return (await res.text()).split("\n").some((line) => line.startsWith(suffix) && !line.endsWith(":0"));
  } catch {
    return false; // service unreachable: don't block the user on it
  }
}

/** Returns the problems with a new password (empty = OK). */
export async function checkPasswordPolicy(password: string, context: { email?: string; name?: string } = {}) {
  const errors: string[] = [];
  const min = config.password.minLength;
  if (password.length < min) errors.push(`Use at least ${min} characters.`);
  if (password.length > 128) errors.push("Use at most 128 characters.");

  const lower = password.toLowerCase();
  const local = context.email?.split("@")[0]?.toLowerCase() ?? "";
  if (commonPasswords().has(lower) || /^(.)\1+$/.test(password) || /^(0123456789|1234567890|abcdefghij)/i.test(password)) {
    errors.push("This password is too common. Choose something less predictable.");
  } else if (local.length >= 4 && lower.includes(local)) {
    errors.push("Don't use your email address in your password.");
  } else if (errors.length === 0 && config.password.breachCheck === "hibp" && (await isBreached(password))) {
    errors.push("This password has appeared in a data breach. Choose a different one.");
  }
  return errors;
}
