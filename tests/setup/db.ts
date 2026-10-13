import { execFileSync } from "node:child_process";
import pg from "pg";
import { Redis } from "ioredis";

/** Drops and recreates a database's schema, runs migrations, and flushes its Redis db. */
export async function resetStores(env: { DATABASE_URL: string; REDIS_URL: string }) {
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

  const redis = new Redis(env.REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}
