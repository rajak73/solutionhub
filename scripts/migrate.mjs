// Applies db/migrations/*.sql in order, once each. Usage: npm run db:migrate
// Uses DATABASE_URL (from the environment or .env.local).
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

try {
  process.loadEnvFile(".env.local");
} catch {}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env.local first.");
  process.exit(1);
}

const dir = path.join(process.cwd(), "db", "migrations");
const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  // One migrator at a time, even if several processes start together.
  await client.query("SELECT pg_advisory_lock(72417001)");
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));

  let applied = 0;
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      console.log(`✓ ${file}`);
      applied++;
    } catch (err) {
      await client.query("ROLLBACK");
      console.error(`✗ ${file}: ${err.message}`);
      process.exitCode = 1;
      break;
    }
  }
  if (!applied && !process.exitCode) console.log("Database is up to date.");
} finally {
  await client.query("SELECT pg_advisory_unlock(72417001)").catch(() => {});
  await client.end();
}
