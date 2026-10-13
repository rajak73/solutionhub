// Daily housekeeping (run from cron): npm run db:cleanup
// - FR-52: audit rows older than 12 months (the table refuses to delete anything younger)
// - expired OTPs, set/reset links, sessions and old resolved unlock requests
import pg from "pg";

try {
  process.loadEnvFile(".env.local");
} catch {}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL || "postgres://sdal:sdal@localhost:54329/sdal" });
await client.connect();
try {
  const jobs = [
    ["audit_log (> 12 months)", "DELETE FROM audit_log WHERE created_at < now() - interval '12 months'"],
    ["otp_codes", "DELETE FROM otp_codes WHERE expires_at < now() - interval '1 day'"],
    ["password_tokens", "DELETE FROM password_tokens WHERE expires_at < now() - interval '30 days'"],
    ["sessions", "DELETE FROM sessions WHERE expires_at < now() - interval '30 days'"],
    ["email_outbox", "DELETE FROM email_outbox WHERE created_at < now() - interval '90 days'"],
  ];
  for (const [name, sql] of jobs) {
    const { rowCount } = await client.query(sql);
    console.log(`${name}: removed ${rowCount}`);
  }
} finally {
  await client.end();
}
