import "server-only";
import pg from "pg";
import { config } from "./config";

// BIGINT ids come back as numbers (they stay far below 2^53).
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

const g = globalThis as unknown as { pgPool?: pg.Pool };
export const pool =
  g.pgPool ??
  new pg.Pool({
    connectionString: config.databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
  });
if (!config.isProd) g.pgPool = pool; // survive hot reloads in development

export type Queryable = pg.Pool | pg.PoolClient;

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  client: Queryable = pool,
): Promise<T[]> {
  return (await client.query<T>(text, params)).rows;
}

export async function one<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  client: Queryable = pool,
): Promise<T | undefined> {
  return (await client.query<T>(text, params)).rows[0];
}

/** Runs fn in a transaction; rolls back on any error. */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(err: unknown, constraint?: string) {
  const e = err as { code?: string; constraint?: string };
  return e?.code === "23505" && (!constraint || e.constraint === constraint);
}

export type UserStatus = "ACTIVE" | "LOCKED" | "BANNED";
export type UserRole = "USER" | "ADMIN";

export type UserRow = {
  id: number;
  email: string;
  username: string | null;
  full_name: string;
  phone: string;
  password_hash: string | null;
  must_set_password: boolean;
  status: UserStatus;
  locked_at: Date | null;
  lock_reason: string | null;
  role: UserRole;
  totp_secret: string | null;
  totp_enabled: boolean;
  created_by: number | null;
  created_at: Date;
};

export type DeviceRow = {
  id: number;
  user_id: number;
  token_hash: string;
  fingerprint_hash: string;
  user_agent: string;
  first_ip: string;
  bound_at: Date;
  last_seen_at: Date;
};
