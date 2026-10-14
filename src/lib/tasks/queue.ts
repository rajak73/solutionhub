import "server-only";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { config } from "../config";

// NFR-14: generation and review run as background jobs; no HTTP request waits for a model call.
export const AI_QUEUE = "sdal-ai";

export type AiJob =
  | { kind: "generate"; taskId: string; generationId: number; run: number }
  | { kind: "review"; taskId: string; responseId: number; run: number };

export function bullConnection() {
  // BullMQ needs maxRetriesPerRequest: null on its connections.
  return new Redis(config.redisUrl, { maxRetriesPerRequest: null });
}

const g = globalThis as unknown as { aiQueue?: Queue<AiJob> };
export function aiQueue() {
  return (g.aiQueue ??= new Queue<AiJob>(AI_QUEUE, { connection: bullConnection() }));
}

export function jobIdFor(job: AiJob) {
  return job.kind === "generate" ? `gen-${job.generationId}-r${job.run}` : `rev-${job.responseId}-r${job.run}`;
}

export async function enqueue(job: AiJob) {
  const jobId = jobIdFor(job);
  await aiQueue().add(job.kind, job, {
    jobId,
    attempts: config.ai.retries + 1, // first try + 3 retries
    backoff: { type: "exponential", delay: config.ai.retryBackoffMs },
    removeOnComplete: { age: 7 * 24 * 3600, count: 5000 },
    removeOnFail: { age: 30 * 24 * 3600 },
  });
  return jobId;
}

/** Removes a job that hasn't started yet (cancel). Returns false if it's already running or gone. */
export async function removeIfWaiting(jobId: string | null) {
  if (!jobId) return false;
  const job = await aiQueue().getJob(jobId);
  if (!job) return false;
  const state = await job.getState();
  if (state === "waiting" || state === "delayed" || state === "prioritized") {
    await job.remove();
    return true;
  }
  return false;
}

/** Ops: queue depth for the admin overview. */
export async function queueCounts() {
  return aiQueue().getJobCounts("waiting", "active", "delayed", "failed");
}
