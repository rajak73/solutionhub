import "server-only";
import { publish, redis } from "../redis";

/**
 * Live task updates (FR-83). The worker appends streamed text to a Redis buffer and publishes
 * small events; the SSE endpoint sends a snapshot of the buffer on (re)connect, then forwards
 * events. A reload or reconnect therefore never loses output (AC-25).
 */
export type TaskEvent =
  | { type: "delta"; kind: "generation" | "review"; itemId: number; o: number; t: string }
  | { type: "reset"; kind: "generation" | "review"; itemId: number }
  | { type: "status"; status: string; message?: string };

export const channel = (taskId: string) => `task-events:${taskId}`;
const metaKey = (taskId: string) => `task-live:${taskId}`;
const textKey = (taskId: string) => `task-live-text:${taskId}`;
const BUFFER_TTL_S = 24 * 60 * 60;

export async function publishTaskEvent(taskId: string, e: TaskEvent) {
  await publish(channel(taskId), JSON.stringify(e));
}

/** Starts a fresh live buffer for a generation or review attempt. */
export async function resetLive(taskId: string, kind: "generation" | "review", itemId: number) {
  await redis
    .multi()
    .del(metaKey(taskId), textKey(taskId))
    .hset(metaKey(taskId), { kind, itemId: String(itemId) })
    .expire(metaKey(taskId), BUFFER_TTL_S)
    .exec();
  await publishTaskEvent(taskId, { type: "reset", kind, itemId });
}

/** Appends streamed text; returns the event to publish (offset lets clients dedupe after a snapshot). */
export async function appendLive(taskId: string, kind: "generation" | "review", itemId: number, text: string) {
  const [[, length]] = (await redis.multi().append(textKey(taskId), text).expire(textKey(taskId), BUFFER_TTL_S).exec()) as [
    [null, number],
  ];
  await publishTaskEvent(taskId, { type: "delta", kind, itemId, o: length - text.length, t: text });
}

export async function liveSnapshot(taskId: string) {
  const [h, text] = await Promise.all([redis.hgetall(metaKey(taskId)), redis.get(textKey(taskId))]);
  if (!h || !h.kind) return null;
  return { kind: h.kind as "generation" | "review", itemId: Number(h.itemId), text: text ?? "" };
}

export async function clearLive(taskId: string) {
  await redis.del(metaKey(taskId), textKey(taskId));
}
