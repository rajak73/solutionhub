import "server-only";
import nodemailer from "nodemailer";
import { config } from "./config";
import { pool } from "./db";

export type MailKind = "OTP" | "SET_PASSWORD" | "RESET_PASSWORD" | "LOCK" | "UNLOCK" | "NOTICE" | "GENERAL";

type Driver = { name: string; send(to: string, subject: string, text: string): Promise<void> };

const drivers: Record<string, () => Driver> = {
  // Dev/tests: prints the email and keeps the full body in the outbox.
  console: () => ({
    name: "console",
    async send(to, subject) {
      console.info(`[mail] → ${to}: ${subject}`);
    },
  }),
  resend: () => ({
    name: "resend",
    async send(to, subject, text) {
      if (!config.mail.resendKey) throw new Error("RESEND_API_KEY is not set");
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${config.mail.resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: config.mail.from, to, subject, text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
    },
  }),
  smtp: () => {
    const transport = nodemailer.createTransport(config.mail.smtpUrl);
    return {
      name: "smtp",
      async send(to, subject, text) {
        await transport.sendMail({ from: config.mail.from, to, subject, text });
      },
    };
  },
};

const g = globalThis as unknown as { mailDriver?: Driver };
function driver() {
  return (g.mailDriver ??= (drivers[config.mail.driver] ?? drivers.console)());
}

/**
 * Sends an email and records it in the outbox. Only the console driver keeps the
 * body: real drivers store metadata only, so set/reset links and OTPs never sit in
 * the database in plain text (rule 10). Never throws: a mail outage must not break auth.
 */
export async function sendEmail(to: string, subject: string, body: string, kind: MailKind = "GENERAL") {
  const d = driver();
  const keepBody = d.name === "console";
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO email_outbox (to_email, subject, body, kind, driver) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [to, subject, keepBody ? body : null, kind, d.name],
  );
  const id = rows[0].id;
  try {
    await d.send(to, subject, body);
    await pool.query("UPDATE email_outbox SET sent_at = now() WHERE id = $1", [id]);
  } catch (err) {
    console.error("[mail] send failed:", (err as Error).message);
    await pool.query("UPDATE email_outbox SET error = $2 WHERE id = $1", [id, (err as Error).message.slice(0, 500)]);
  }
}

/** FR-62 Should: mobile OTP. Console-only until an SMS provider is chosen. */
export async function sendSms(to: string, text: string) {
  console.info(`[sms] → ${to}: ${text}`);
}
