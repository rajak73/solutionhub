import "server-only";
import { config } from "./config";
import { redis } from "./redis";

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

export type LoginGate = { state: "ok" } | { state: "captcha" } | { state: "blocked"; minutes: number };

export async function loginGate(ip: string, userId: number | null): Promise<LoginGate> {
  const { rl } = config;
  const ipFails = await count(`login-fail:ip:${ip}`);
  const acctFails = userId === null ? 0 : await count(`login-fail:acct:${userId}`);

  if (ipFails >= rl.ipBlock || acctFails >= rl.accountBlock) {
    const waits = [await ttl(`login-fail:ip:${ip}`)];
    if (userId !== null && acctFails >= rl.accountBlock) waits.push(await ttl(`login-fail:acct:${userId}`));
    return { state: "blocked", minutes: Math.max(1, Math.ceil(Math.max(...waits) / 60_000)) };
  }
  if (ipFails >= rl.ipCaptcha || acctFails >= rl.accountCaptcha) return { state: "captcha" };
  return { state: "ok" };
}

export async function recordLoginFailure(ip: string, userId: number | null) {
  await hit(`login-fail:ip:${ip}`, config.rl.windowMs);
  if (userId !== null) await hit(`login-fail:acct:${userId}`, config.rl.windowMs);
}

export async function clearLoginFailures(userId: number) {
  await reset(`login-fail:acct:${userId}`);
}
