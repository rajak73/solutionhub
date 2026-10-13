// Runs `npm run db:cleanup` once a day at CLEANUP_AT_UTC (default 21:30 UTC = 03:00 IST).
// In production this is its own container (see docker-compose.prod.yml). Logs go to stdout.
import { spawn } from "node:child_process";
import { nextDailyRun } from "../server/schedule.mjs";

try {
  process.loadEnvFile(".env.local");
} catch {}

const at = process.env.CLEANUP_AT_UTC || "21:30";
const runOnce = () =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ["scripts/cleanup.mjs"], { stdio: "inherit", env: process.env });
    child.on("exit", (code) => {
      console.log(`[scheduler] cleanup finished with code ${code} at ${new Date().toISOString()}`);
      resolve(code);
    });
  });

if (process.argv.includes("--now")) {
  process.exit(await runOnce());
}

for (;;) {
  const next = nextDailyRun(new Date(), at);
  console.log(`[scheduler] next cleanup at ${next.toISOString()}`);
  // Sleep in chunks so clock changes and container pauses don't cause a missed run.
  while (Date.now() < next.getTime()) {
    await new Promise((r) => setTimeout(r, Math.min(next.getTime() - Date.now(), 60 * 60 * 1000)));
  }
  await runOnce();
}
