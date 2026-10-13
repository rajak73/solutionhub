import { pool } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { randomToken } from "@/lib/tokens";
import type { DeviceContext } from "@/lib/device-binding";

let seq = 0;
export function uniqueEmail(tag = "user") {
  return `${tag}.${Date.now().toString(36)}.${++seq}@example.com`;
}
function uniquePhone() {
  return `+919${String(Date.now() % 1e5).padStart(5, "0")}${String(++seq).padStart(4, "0")}`;
}

export const PASSWORD = "golden-Solution-42";

export async function createUser(opts: { email?: string; password?: string | null; status?: string; role?: string } = {}) {
  const email = opts.email ?? uniqueEmail();
  const hash = opts.password === null ? null : await hashPassword(opts.password ?? PASSWORD);
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (email, full_name, phone, password_hash, must_set_password, status, role)
     VALUES ($1, 'Test Person', $2, $3, $4, $5, $6) RETURNING id`,
    [email, uniquePhone(), hash, hash === null, opts.status ?? "ACTIVE", opts.role ?? "USER"],
  );
  return { id: rows[0].id, email, full_name: "Test Person" };
}

const FP_A = "a".repeat(64);
export function ctx(over: Partial<DeviceContext> = {}): DeviceContext {
  return { ip: "10.1.1.1", userAgent: "Mozilla/5.0 (Macintosh) Chrome/140", presentedToken: null, fingerprint: FP_A, ...over };
}
export { randomToken };

export async function count(sql: string, params: unknown[] = []) {
  return Number((await pool.query<{ n: string }>(sql, params)).rows[0].n);
}
