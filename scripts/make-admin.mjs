// Usage: npm run make-admin -- you@example.com
// Promotes an existing account to ADMIN. They set up 2FA on first visit to /admin.
import path from "node:path";
import Database from "better-sqlite3";

const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!email) {
  console.error("Usage: npm run make-admin -- <email>");
  process.exit(1);
}

const db = new Database(path.join(process.cwd(), "data", "app.db"));
const user = db.prepare("SELECT id, role FROM users WHERE email = ?").get(email);
if (!user) {
  console.error(`No account with email ${email}. Sign up on the website first.`);
  process.exit(1);
}
if (user.role === "ADMIN") {
  console.log(`${email} is already an admin.`);
  process.exit(0);
}
db.prepare("UPDATE users SET role = 'ADMIN' WHERE id = ?").run(user.id);
db.prepare(
  "INSERT INTO audit_log (user_id, actor_id, event, ip, details, created_at) VALUES (?, NULL, 'ADMIN_ACTION', '', ?, ?)",
).run(user.id, JSON.stringify({ action: "PROMOTE_ADMIN", via: "cli" }), Date.now());
console.log(`✓ ${email} is now an admin. Open /admin to set up 2FA.`);
