// npm run dev: the web server (server.mjs --dev) and the AI worker side by side.
import { spawn } from "node:child_process";

const procs = [
  ["web", process.execPath, ["server.mjs", "--dev", ...process.argv.slice(2)]],
  ["worker", process.execPath, ["--conditions=react-server", "--import", "tsx", "--watch", "src/worker/main.ts"]],
].map(([name, cmd, args]) => {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const tag = name === "web" ? "\x1b[36m[web]\x1b[0m " : "\x1b[35m[worker]\x1b[0m ";
  const pipe = (src, dst) => src.on("data", (d) => dst.write(String(d).replace(/^(?=.)/gm, tag)));
  pipe(p.stdout, process.stdout);
  pipe(p.stderr, process.stderr);
  p.on("exit", (code) => {
    console.log(`${tag}exited with ${code}`);
    shutdown(code ?? 0);
  });
  return p;
});

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) p.kill("SIGTERM");
  setTimeout(() => process.exit(code), 3000).unref();
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
