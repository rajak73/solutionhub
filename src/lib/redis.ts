import "server-only";
import { Redis } from "ioredis";
import { config } from "./config";

const g = globalThis as unknown as {
  redis?: Redis;
  redisSub?: Redis;
  redisHandlers?: Map<string, Set<(message: string) => void>>;
};

function connect() {
  return new Redis(config.redisUrl, { maxRetriesPerRequest: 2, enableReadyCheck: true });
}

/** Commands: access tokens, session liveness, rate limits, caches, publish. */
export const redis = g.redis ?? connect();
if (!config.isProd) g.redis = redis;

// ---------- pub/sub (force_logout fan-out across every app node) ----------

const handlers: Map<string, Set<(message: string) => void>> = (g.redisHandlers ??= new Map());

function subscriber() {
  if (!g.redisSub) {
    g.redisSub = connect();
    g.redisSub.on("message", (channel: string, message: string) => {
      handlers.get(channel)?.forEach((fn) => fn(message));
    });
  }
  return g.redisSub;
}

/** Subscribe to a channel; returns an unsubscribe function. */
export async function subscribe(channel: string, fn: (message: string) => void): Promise<() => void> {
  const sub = subscriber();
  let set = handlers.get(channel);
  if (!set) {
    set = new Set();
    handlers.set(channel, set);
    await sub.subscribe(channel);
  }
  set.add(fn);
  return () => {
    const s = handlers.get(channel);
    if (!s) return;
    s.delete(fn);
    if (s.size === 0) {
      handlers.delete(channel);
      sub.unsubscribe(channel).catch(() => {});
    }
  };
}

export function publish(channel: string, message: string) {
  return redis.publish(channel, message);
}
