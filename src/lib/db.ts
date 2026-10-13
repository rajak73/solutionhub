import "server-only";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "app.db");

const AUDIT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000; // FR-52: keep 12 months

function open() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("busy_timeout = 5000"); // wait, don't fail, if another process holds the lock
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT    NOT NULL,
      email         TEXT    NOT NULL UNIQUE,
      phone         TEXT    NOT NULL UNIQUE,
      password_hash TEXT    NOT NULL,
      created_at    INTEGER NOT NULL
    );

    -- One bound device per account; UNIQUE(user_id) enforces it in the database itself.
    -- token_hash is the hash of the browser's device token. Several accounts may bind
    -- to the same browser, so it is not unique.
    CREATE TABLE IF NOT EXISTS devices (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id          INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      token_hash       TEXT    NOT NULL,
      fingerprint_hash TEXT    NOT NULL,
      user_agent       TEXT    NOT NULL,
      first_ip         TEXT    NOT NULL,
      bound_at         INTEGER NOT NULL,
      last_seen_at     INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id            TEXT    PRIMARY KEY,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS lock_events (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id                  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bound_device_id          INTEGER,
      bound_user_agent         TEXT,
      bound_fingerprint_hash   TEXT,
      bound_ip                 TEXT,
      attempt_fingerprint_hash TEXT NOT NULL,
      attempt_user_agent       TEXT NOT NULL,
      attempt_ip               TEXT NOT NULL,
      attempt_geo              TEXT NOT NULL,
      created_at               INTEGER NOT NULL,
      resolved_by              INTEGER REFERENCES users(id),
      resolved_at              INTEGER,
      resolution               TEXT,
      note                     TEXT
    );
    CREATE INDEX IF NOT EXISTS lock_events_open ON lock_events(resolved_at, created_at);

    CREATE TABLE IF NOT EXISTS ip_rules (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      cidr       TEXT    NOT NULL,
      type       TEXT    NOT NULL CHECK (type IN ('BLOCK', 'ALLOW')),
      note       TEXT    NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ip_cache (
      ip         TEXT    PRIMARY KEY,
      verdict    TEXT    NOT NULL,
      reason     TEXT    NOT NULL,
      geo        TEXT    NOT NULL DEFAULT '',
      checked_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER,
      actor_id   INTEGER,
      event      TEXT    NOT NULL,
      ip         TEXT    NOT NULL DEFAULT '',
      details    TEXT    NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_user ON audit_log(user_id, created_at);

    -- FR-52: append-only. Rows can never be edited, and only rows past retention can be deleted.
    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_early_delete BEFORE DELETE ON audit_log
    WHEN OLD.created_at > (CAST(strftime('%s','now') AS INTEGER) * 1000 - ${AUDIT_RETENTION_MS})
    BEGIN SELECT RAISE(ABORT, 'audit_log rows are kept for 12 months'); END;

    -- FR-50: failed login attempts, keyed by "acct:<id>" or "ip:<ip>".
    CREATE TABLE IF NOT EXISTS auth_failures (
      key        TEXT    NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_failures_key ON auth_failures(key, created_at);

    CREATE TABLE IF NOT EXISTS unlock_requests (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message    TEXT    NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_outbox (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      to_email   TEXT    NOT NULL,
      subject    TEXT    NOT NULL,
      body       TEXT    NOT NULL,
      created_at INTEGER NOT NULL,
      sent_at    INTEGER,
      error      TEXT
    );

    DROP TABLE IF EXISTS login_tickets;
  `);

  // Columns added after the first release; older databases get them here.
  // Runs under a write lock so parallel processes (e.g. build workers) don't race.
  const addColumns: Record<string, [string, string][]> = {
    users: [
      ["status", "TEXT NOT NULL DEFAULT 'ACTIVE'"], // ACTIVE | LOCKED | BANNED
      ["locked_at", "INTEGER"],
      ["lock_reason", "TEXT"],
      ["role", "TEXT NOT NULL DEFAULT 'USER'"], // USER | ADMIN
      ["totp_secret", "TEXT"],
      ["totp_enabled", "INTEGER NOT NULL DEFAULT 0"],
    ],
    sessions: [
      ["device_id", "INTEGER"],
      ["ip", "TEXT NOT NULL DEFAULT ''"],
      ["ip_checked_at", "INTEGER NOT NULL DEFAULT 0"],
      ["created_at", "INTEGER NOT NULL DEFAULT 0"],
      ["revoked_at", "INTEGER"],
      ["revoke_reason", "TEXT"],
      ["mfa_at", "INTEGER"], // when an admin passed 2FA in this session
    ],
  };
  db.transaction(() => {
    for (const [table, cols] of Object.entries(addColumns)) {
      const existing = new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
      );
      for (const [name, type] of cols) {
        if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
    }
    db.prepare("DELETE FROM audit_log WHERE created_at < ?").run(Date.now() - AUDIT_RETENTION_MS);
  }).immediate();

  return db;
}

// Reuse one connection across hot reloads in development.
const globalForDb = globalThis as unknown as { db?: Database.Database };
export const db = globalForDb.db ?? open();
if (process.env.NODE_ENV !== "production") globalForDb.db = db;

export type UserStatus = "ACTIVE" | "LOCKED" | "BANNED";
export type UserRole = "USER" | "ADMIN";

export type UserRow = {
  id: number;
  name: string;
  email: string;
  phone: string;
  password_hash: string;
  created_at: number;
  status: UserStatus;
  locked_at: number | null;
  lock_reason: string | null;
  role: UserRole;
  totp_secret: string | null;
  totp_enabled: number;
};

export type DeviceRow = {
  id: number;
  user_id: number;
  token_hash: string;
  fingerprint_hash: string;
  user_agent: string;
  first_ip: string;
  bound_at: number;
  last_seen_at: number;
};
