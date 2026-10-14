// Go-live guard: in production, refuse to start with a missing key or a dev-only setting.
// Returns a list of problems (empty = OK). Used by server.mjs and the tests.

export function productionEnvProblems(env) {
  const problems = [];
  const v = (k) => String(env[k] ?? "").trim();
  // Automated suites run the production build locally with mock providers; they must say so explicitly.
  const testMode = v("SDAL_TEST_MODE") === "true";

  if (!v("TRUSTED_IP_HEADER")) problems.push("TRUSTED_IP_HEADER is not set (e.g. x-real-ip behind Nginx). See DEPLOY.md.");
  for (const k of ["DATABASE_URL", "REDIS_URL", "APP_URL", "MAIL_FROM", "SUPPORT_EMAIL"]) {
    if (!v(k)) problems.push(`${k} is not set.`);
  }
  if (testMode) return problems;

  if (v("APP_URL") && !v("APP_URL").startsWith("https://")) problems.push("APP_URL must start with https:// (links in emails).");

  const ip = v("IP_PROVIDER") || "ip-api";
  if (ip === "ipqs" && !v("IPQS_API_KEY")) problems.push("IP_PROVIDER=ipqs but IPQS_API_KEY is empty.");
  if (ip === "mock" || ip === "none") problems.push(`IP_PROVIDER=${ip} is for development only; use ipqs.`);

  const mail = v("MAIL_DRIVER") || "console";
  if (mail === "console") problems.push("MAIL_DRIVER=console doesn't deliver email; use resend.");
  if (mail === "resend" && !v("RESEND_API_KEY")) problems.push("MAIL_DRIVER=resend but RESEND_API_KEY is empty.");
  if (mail === "smtp" && !v("SMTP_URL")) problems.push("MAIL_DRIVER=smtp but SMTP_URL is empty.");

  const captcha = v("CAPTCHA_PROVIDER") || "mock";
  if (captcha === "mock") problems.push("CAPTCHA_PROVIDER=mock is a plain checkbox; use turnstile.");
  if (captcha === "turnstile" && (!v("TURNSTILE_SITE_KEY") || !v("TURNSTILE_SECRET_KEY"))) {
    problems.push("CAPTCHA_PROVIDER=turnstile needs TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY.");
  }
  // Section 7H (NFR-13): the AI key lives only in server env; mock AI is for tests.
  if (v("AI_MOCK") === "true") problems.push("AI_MOCK=true is for development and tests only.");
  if (!v("ANTHROPIC_API_KEY")) problems.push("ANTHROPIC_API_KEY is not set (task workspace).");
  const review = (v("REVIEW_PROVIDER") || "anthropic").toLowerCase();
  if (review !== "anthropic") problems.push(`REVIEW_PROVIDER=${review} has no adapter installed yet; use anthropic.`);
  if (v("SUPPORT_EMAIL").endsWith("@example.com") || v("MAIL_FROM").includes("example.com")) {
    problems.push("SUPPORT_EMAIL / MAIL_FROM still use example.com.");
  }
  return problems;
}
