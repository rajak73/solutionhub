import "server-only";
import { db } from "./db";

/**
 * FR-26: every email lands in the outbox table (visible in the admin panel).
 * If RESEND_API_KEY and MAIL_FROM are set, it is also sent through Resend.
 */
export function sendEmail(to: string, subject: string, body: string) {
  const { lastInsertRowid } = db
    .prepare("INSERT INTO email_outbox (to_email, subject, body, created_at) VALUES (?, ?, ?, ?)")
    .run(to, subject, body, Date.now());
  const id = Number(lastInsertRowid);

  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) {
    console.info(`[mail] outbox #${id} → ${to}: ${subject}`);
    return;
  }

  // Fire and forget: a slow mail provider must never block login.
  fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, text: body }),
  })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
      db.prepare("UPDATE email_outbox SET sent_at = ? WHERE id = ?").run(Date.now(), id);
    })
    .catch((err: Error) => {
      db.prepare("UPDATE email_outbox SET error = ? WHERE id = ?").run(err.message.slice(0, 500), id);
    });
}
