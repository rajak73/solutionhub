import { connection } from "next/server";
import { pool } from "@/lib/db";
import { redis } from "@/lib/redis";

/** GET /api/health: liveness for Docker/Nginx. 200 when Postgres and Redis answer, else 503. */
export async function GET() {
  await connection();
  const checks = await Promise.allSettled([pool.query("SELECT 1"), redis.ping()]);
  const ok = checks.every((c) => c.status === "fulfilled");
  return Response.json(
    { ok, postgres: checks[0].status === "fulfilled", redis: checks[1].status === "fulfilled" },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
