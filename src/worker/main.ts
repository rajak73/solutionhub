// Entry point: load env files the same way Next.js does, then start the worker.
//   node --conditions=react-server --import tsx src/worker/main.ts
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");
import("./index").catch((err) => {
  console.error("[worker] failed to start:", err);
  process.exit(1);
});
