// Creates the first admin (or promotes an existing account) and prints a one-time
// set-password link. The admin's password is never typed into the CLI (FR-67).
//
//   npm run create-admin -- --email you@example.com --name "Your Name" --phone +919876543210
import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import pg from "pg";

try {
  process.loadEnvFile(".env.local");
} catch {}

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    phone: { type: "string" },
    username: { type: "string" },
  },
});
const email = (values.email ?? "").trim().toLowerCase();
if (!email.includes("@")) {
  console.error('Usage: npm run create-admin -- --email you@example.com --name "Your Name" --phone +919876543210');
  process.exit(1);
}

const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
const ttlHours = Number(process.env.SET_PASSWORD_TTL_HOURS || 24);
const client = new pg.Client({ connectionString: process.env.DATABASE_URL || "postgres://sdal:sdal@localhost:54329/sdal" });
await client.connect();

try {
  await client.query("BEGIN");
  let user = (await client.query("SELECT id, role, must_set_password FROM users WHERE email = $1 FOR UPDATE", [email])).rows[0];

  if (!user) {
    const name = (values.name ?? "").trim();
    const phone = (values.phone ?? "").replace(/[\s-]/g, "");
    if (name.length < 2 || !/^\+\d{8,15}$/.test(phone)) {
      throw new Error('New admin needs --name and --phone in international form, e.g. --phone +919876543210');
    }
    user = (
      await client.query(
        `INSERT INTO users (email, full_name, phone, username, role, must_set_password)
         VALUES ($1, $2, $3, $4, 'ADMIN', TRUE) RETURNING id, role, must_set_password`,
        [email, name, phone, values.username?.toLowerCase() || null],
      )
    ).rows[0];
    console.log(`✓ Created admin account ${email}`);
  } else if (user.role !== "ADMIN") {
    await client.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [user.id]);
    console.log(`✓ Promoted ${email} to admin`);
  } else {
    console.log(`${email} is already an admin.`);
  }

  await client.query(
    "INSERT INTO audit_log (user_id, event, details) VALUES ($1, 'ADMIN_ACTION', $2)",
    [user.id, JSON.stringify({ action: "CREATE_ADMIN", via: "cli" })],
  );

  if (user.must_set_password) {
    await client.query(
      "UPDATE password_tokens SET expires_at = LEAST(expires_at, now()) WHERE user_id = $1 AND purpose = 'SET' AND used_at IS NULL",
      [user.id],
    );
    const token = randomBytes(32).toString("base64url");
    await client.query(
      `INSERT INTO password_tokens (user_id, token_hash, purpose, expires_at)
       VALUES ($1, $2, 'SET', now() + $3 * interval '1 hour')`,
      [user.id, createHash("sha256").update(token).digest("hex"), ttlHours],
    );
    await client.query("COMMIT");
    console.log(`\nOpen this link in the browser you'll use for admin work (valid ${ttlHours} h, works once):\n`);
    console.log(`  ${appUrl}/set-password?token=${token}\n`);
    console.log("That browser becomes this account's only device. Then open /admin to set up 2FA.");
  } else {
    await client.query("COMMIT");
    console.log("Log in as usual and open /admin.");
  }
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
