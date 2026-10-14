import { execFileSync, spawn } from "node:child_process";
import pg from "pg";
import { Redis } from "ioredis";

/** Drops and recreates a database's schema, runs migrations, and flushes its Redis db. */
export async function resetStores(env: Record<string, string> & { DATABASE_URL: string; REDIS_URL: string }) {
  const url = new URL(env.DATABASE_URL);
  const dbName = url.pathname.slice(1);

  const admin = new pg.Client({ connectionString: env.DATABASE_URL.replace(`/${dbName}`, "/sdal") });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await client.end();
  execFileSync("node", ["scripts/migrate.mjs"], { env: { ...process.env, DATABASE_URL: env.DATABASE_URL }, stdio: "pipe" });
  execFileSync("node", ["scripts/seed.mjs"], { env: { ...process.env, ...env }, stdio: "pipe" });

  const redis = new Redis(env.REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}

/** Starts the AI worker (src/worker) with the given env; returns a stop function. */
export function startWorker(env: Record<string, string>) {
  const child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", "src/worker/main.ts"], {
    env: { ...process.env, ...env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout?.on("data", (d) => (log += d));
  child.stderr?.on("data", (d) => (log += d));
  return { stop: () => child.kill("SIGTERM"), log: () => log };
}
