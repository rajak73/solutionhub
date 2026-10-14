import type { NextConfig } from "next";

// 'unsafe-eval' is only for the dev server (React Refresh); production never gets it.
const isProd = process.env.NODE_ENV === "production";
// Cloudflare Turnstile (CAPTCHA): its script, iframe and API, and nothing else from outside.
const TURNSTILE = "https://challenges.cloudflare.com";

// NFR-04: no third-party scripts, and the page may only talk to its own origin,
// so an injected script couldn't ship the IndexedDB device token anywhere.
const csp = [
  "default-src 'self'",
  // 'unsafe-inline' stays: Partial Prerendering serves static shells with inline bootstrap scripts,
  // and Next.js documents nonce-based CSP as incompatible with PPR.
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"} ${TURNSTILE}`,
  `frame-src 'self' ${TURNSTILE}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${TURNSTILE}${isProd ? "" : " ws: wss:"}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  // NFR-01: HTTPS only. Browsers ignore HSTS over plain http (e.g. localhost).
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  // BullMQ loads its Lua scripts from disk; keep it (and its Redis client) out of the bundle.
  serverExternalPackages: ["bullmq", "ioredis"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
