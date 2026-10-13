// App server: Next.js behind a thin HTTP layer that resolves the client IP (NFR-02).
//   npm run dev                      → node server.mjs --dev
//   npm start (NODE_ENV=production)  → node server.mjs
// Options: -p/--port <n> (or PORT), -H/--hostname <host> (or HOSTNAME).
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import nextEnv from "@next/env";
import next from "next";
import { CLIENT_IP_HEADER, FORWARDING_HEADERS, parseTrustedProxies, resolveClientIp } from "./server/client-ip.mjs";
import { productionEnvProblems } from "./server/prod-env.mjs";

const { values } = parseArgs({
  options: {
    dev: { type: "boolean", default: false },
    port: { type: "string", short: "p" },
    hostname: { type: "string", short: "H" },
  },
});
const dev = values.dev;
nextEnv.loadEnvConfig(process.cwd(), dev);

const trustedHeader = (process.env.TRUSTED_IP_HEADER ?? "").trim().toLowerCase();
if (process.env.NODE_ENV === "production") {
  const problems = productionEnvProblems(process.env);
  if (problems.length) {
    const ipMissing = problems.some((p) => p.startsWith("TRUSTED_IP_HEADER"));
    console.error(
      [
        ipMissing ? "✗ Refusing to start: TRUSTED_IP_HEADER is not set." : "✗ Refusing to start: production settings are incomplete.",
        ...problems.map((p) => `  - ${p}`),
        "  The app must sit behind a proxy that writes the real client IP into a header (see DEPLOY.md and .env.production.example).",
      ].join("\n"),
    );
    process.exit(1);
  }
  if (process.env.SDAL_TEST_MODE === "true") {
    console.warn("⚠ SDAL_TEST_MODE=true: mock IP provider / CAPTCHA / console mail are allowed. Never use this in production.");
  }
}
const trustedProxies = parseTrustedProxies(process.env.TRUSTED_PROXY_CIDRS);

const port = Number(values.port ?? process.env.PORT ?? 3000);
const hostname = values.hostname ?? process.env.HOSTNAME ?? "0.0.0.0";

const server = createServer((req, res) => {
  const ip = resolveClientIp({ remoteAddress: req.socket.remoteAddress, headers: req.headers, trustedHeader, trustedProxies });
  // Drop every client-supplied forwarding header so nothing downstream can read a spoofed value.
  for (const h of FORWARDING_HEADERS) if (h !== trustedHeader) delete req.headers[h];
  req.headers[CLIENT_IP_HEADER] = ip;
  handle(req, res);
});

const app = next({ dev, hostname, port, httpServer: server });
const handle = app.getRequestHandler();
await app.prepare();
server.listen(port, hostname, () => {
  console.log(
    `> Ready on http://localhost:${port} (${dev ? "development" : process.env.NODE_ENV ?? "production"}) · ` +
      `client IP from ${trustedHeader ? `"${trustedHeader}"${trustedProxies ? " (trusted proxies only)" : ""}` : "socket address"}`,
  );
});
