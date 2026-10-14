import { spawn } from "node:child_process";
import fs from "node:fs";
import { E2E_ENV, E2E_PORT } from "../setup/env";
import { resetStores, startWorker } from "../setup/db";

/** Fresh e2e database + the production server (server.mjs) with test settings. Run `npm run build` first. */
export default async function globalSetup() {
  if (!fs.existsSync(".next/BUILD_ID")) throw new Error("Run `npm run build` before the e2e tests.");
  await resetStores(E2E_ENV);
  const worker = startWorker(E2E_ENV);
  const server = spawn("node", ["server.mjs", "-p", String(E2E_PORT)], {
    env: { ...process.env, ...E2E_ENV, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout?.on("data", (d) => (log += d));
  server.stderr?.on("data", (d) => (log += d));
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`http://localhost:${E2E_PORT}/`)).ok) break;
    } catch {}
    if (Date.now() > deadline) {
      server.kill();
      throw new Error(`Server didn't start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return async () => {
    server.kill();
    worker.stop();
    if (process.env.SHOW_SERVER_LOG) console.log(log, worker.log());
  };
}
