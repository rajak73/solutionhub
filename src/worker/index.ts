import { Worker } from "bullmq";
import { config } from "@/lib/config";
import { redis } from "@/lib/redis";
import { AI_QUEUE, bullConnection, type AiJob } from "@/lib/tasks/queue";
import { RetryJob, runJob } from "@/lib/tasks/runner";

// NFR-14 worker: runs generation and review jobs outside the web process.
const HEARTBEAT_KEY = "worker:heartbeat";

const worker = new Worker<AiJob>(
  AI_QUEUE,
  async (job) => {
    const attempts = job.opts.attempts ?? 1;
    const attempt = job.attemptsMade + 1;
    try {
      await runJob(job.data, { attempt, attempts });
    } catch (err) {
      if (err instanceof RetryJob) throw err; // BullMQ retries with exponential backoff
      // Unexpected bug: log without job data (it may contain user text) and let BullMQ retry.
      console.error(`[worker] job ${job.id} (${job.name}) crashed:`, (err as Error).message);
      throw err;
    }
  },
  {
    connection: bullConnection(),
    concurrency: config.ai.workerConcurrency,
    lockDuration: 60_000, // renewed automatically while a long stream runs
    maxStalledCount: 2,
  },
);

worker.on("ready", () => console.log(`[worker] ready · queue ${AI_QUEUE} · concurrency ${config.ai.workerConcurrency}${config.ai.mock ? " · MOCK AI" : ""}`));
worker.on("failed", (job, err) => {
  if (job && job.attemptsMade < (job.opts.attempts ?? 1)) {
    console.warn(`[worker] job ${job.id} attempt ${job.attemptsMade} failed, will retry: ${err.message}`);
  }
});
worker.on("error", (err) => console.error("[worker] error:", err.message));

// Liveness for the admin overview.
const beat = () => redis.set(HEARTBEAT_KEY, String(Date.now()), "EX", 60).catch(() => {});
void beat();
const heartbeat = setInterval(beat, 15_000);

// On shutdown, let running jobs finish and save (FR-91), then exit.
async function shutdown(signal: string) {
  console.log(`[worker] ${signal}: finishing running jobs…`);
  clearInterval(heartbeat);
  await worker.close();
  await redis.quit().catch(() => {});
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
