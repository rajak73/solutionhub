import "server-only";
import { config } from "./config";
import { redis } from "./redis";
import { sha256 } from "./tokens";

/** Fixed-window counter: increments and returns the new count. */
export async function hit(key: string, windowMs: number): Promise<number> {
  const k = `rl:${key}`;
  const [[, count]] = (await redis.multi().incr(k).pexpire(k, windowMs, "NX").exec()) as [[null, number]];
  return count;
}

export async function count(key: string): Promise<number> {
  return Number((await redis.get(`rl:${key}`)) ?? 0);
}

/** Milliseconds until the window for this key resets (0 if no window). */
export async function ttl(key: string): Promise<number> {
  return Math.max(0, await redis.pttl(`rl:${key}`));
}

export async function reset(key: string) {
  await redis.del(`rl:${key}`);
}

// ---------- FR-50: login failures → CAPTCHA → temporary block ----------
//
// The per-account counter is keyed by the login ID (the email; a username maps to its account's
// email), hashed, and counted whether or not an account exists. So an unknown email behaves
// exactly like a real one and responses can't be used to discover accounts.


export function accountKey(loginId: string) {
  return sha256(loginId.trim().toLowerCase());
}

export type LoginGate = { state: "ok" } | { state: "captcha" } | { state: "blocked"; minutes: number };

export async function loginGate(ip: string, account: string): Promise<LoginGate> {
  const { rl } = config;
  const ipKey = `login-fail:ip:${ip}`;
  const acctKey = `login-fail:acct:${account}`;
  const [ipFails, acctFails] = await Promise.all([count(ipKey), count(acctKey)]);

  if (ipFails >= rl.ipBlock || acctFails >= rl.accountBlock) {
    const waits = [ipFails >= rl.ipBlock ? await ttl(ipKey) : 0, acctFails >= rl.accountBlock ? await ttl(acctKey) : 0];
    return { state: "blocked", minutes: Math.max(1, Math.ceil(Math.max(...waits) / 60_000)) };
  }
  if (ipFails >= rl.ipCaptcha || acctFails >= rl.accountCaptcha) return { state: "captcha" };
  return { state: "ok" };
}

export async function recordLoginFailure(ip: string, account: string) {
  await hit(`login-fail:ip:${ip}`, config.rl.windowMs);
  await hit(`login-fail:acct:${account}`, config.rl.windowMs);
}

export async function clearLoginFailures(account: string) {
  await reset(`login-fail:acct:${account}`);
}
