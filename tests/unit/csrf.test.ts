import { describe, expect, it } from "vitest";
import { checkOrigin } from "@/lib/api";

const req = (headers: Record<string, string>) => new Request("http://localhost/api/x", { method: "POST", headers });

describe("CSRF origin check (NFR-04)", () => {
  it("accepts a same-site Origin and refuses a foreign or missing one", () => {
    expect(checkOrigin(req({ origin: "https://app.example.in", host: "app.example.in" }))).toBeNull();
    expect(checkOrigin(req({ origin: "https://evil.test", host: "app.example.in" }))?.status).toBe(403);
    expect(checkOrigin(req({ host: "app.example.in" }))?.status).toBe(403);
  });
  it("uses the first X-Forwarded-Host entry when several proxies append to it", () => {
    const headers = { origin: "https://app.example.in", "x-forwarded-host": "app.example.in, internal:3000", host: "internal:3000" };
    expect(checkOrigin(req(headers))).toBeNull();
    expect(checkOrigin(req({ ...headers, "x-forwarded-host": "evil.test, app.example.in" }))?.status).toBe(403);
  });
});
