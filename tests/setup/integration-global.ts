import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { INTEGRATION_ENV, INTEGRATION_PORT } from "./env";
import { resetStores, startWorker } from "./db";

/** Fresh database + the production server (server.mjs) with test settings. Run `next build` first. */
export default async function setup() {
  if (!fs.existsSync(".next/BUILD_ID")) throw new Error("Run `npm run build` before the integration tests.");
  await resetStores(INTEGRATION_ENV);
  const worker = startWorker(INTEGRATION_ENV);

  const server: ChildProcess = spawn("node", ["server.mjs", "-p", String(INTEGRATION_PORT)], {
    env: { ...process.env, ...INTEGRATION_ENV, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout?.on("data", (d) => (log += d));
  server.stderr?.on("data", (d) => (log += d));

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`http://localhost:${INTEGRATION_PORT}/`);
      if (res.ok) break;
    } catch {}
    if (Date.now() > deadline) {
      server.kill();
      throw new Error(`Server didn't start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  return () => {
    server.kill();
    worker.stop();
    if (process.env.SHOW_SERVER_LOG) console.log(log, worker.log());
  };
}
