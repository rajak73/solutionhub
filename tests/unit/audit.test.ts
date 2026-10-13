import { describe, expect, it } from "vitest";
import { audit } from "@/lib/audit";
import { pool } from "@/lib/db";

describe("audit log (FR-51/52)", () => {
  it("is append-only: rows can't be edited", async () => {
    await audit("LOGIN_OK", { ip: "10.0.0.1" });
    await expect(pool.query("UPDATE audit_log SET event = 'X'")).rejects.toThrow(/append-only/);
  });
  it("rows younger than 12 months can't be deleted; older ones can (retention cleanup)", async () => {
    await audit("LOGIN_OK", { ip: "10.0.0.2" });
    await expect(pool.query("DELETE FROM audit_log WHERE ip = '10.0.0.2'")).rejects.toThrow(/12 months/);
    await pool.query("INSERT INTO audit_log (event, ip, created_at) VALUES ('LOGIN_OK', '10.0.0.3', now() - interval '13 months')");
    const { rowCount } = await pool.query("DELETE FROM audit_log WHERE created_at < now() - interval '12 months'");
    expect(rowCount).toBe(1);
  });
  it("can't be truncated", async () => {
    await expect(pool.query("TRUNCATE audit_log")).rejects.toThrow(/truncated/);
  });
});
