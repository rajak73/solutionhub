// Every tunable value, read once from the environment with the defaults from .env.example.

function str(name: string, fallback = "") {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}
function num(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && process.env[name] !== "" && process.env[name] !== undefined ? n : fallback;
}
function bool(name: string, fallback: boolean) {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  return v === "true" || v === "1";
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const config = {
  appUrl: str("APP_URL", "http://localhost:3000").replace(/\/$/, ""),
  databaseUrl: str("DATABASE_URL", "postgres://sdal:sdal@localhost:54329/sdal"),
  redisUrl: str("REDIS_URL", "redis://localhost:63799/0"),
  trustedIpHeader: str("TRUSTED_IP_HEADER").toLowerCase(),
  isProd: process.env.NODE_ENV === "production",

  accessTtlMs: num("ACCESS_TOKEN_TTL_MIN", 15) * MIN,
  refreshTtlMs: num("REFRESH_TOKEN_TTL_DAYS", 7) * DAY,
  setPasswordTtlMs: num("SET_PASSWORD_TTL_HOURS", 24) * HOUR,
  resetPasswordTtlMs: num("RESET_PASSWORD_TTL_MIN", 60) * MIN,
  otpTtlMs: num("OTP_TTL_MIN", 10) * MIN,
  otpMaxAttempts: num("OTP_MAX_ATTEMPTS", 5),
  ipRecheckMs: 15 * MIN, // FR-04
  refreshGraceMs: num("REFRESH_REUSE_GRACE_MS", 30_000), // parallel requests may reuse a just-rotated token

  rl: {
    windowMs: num("RL_WINDOW_MIN", 15) * MIN,
    accountCaptcha: num("RL_LOGIN_ACCOUNT_CAPTCHA", 5),
    ipCaptcha: num("RL_LOGIN_IP_CAPTCHA", 20),
    accountBlock: num("RL_LOGIN_ACCOUNT_BLOCK", 10),
    ipBlock: num("RL_LOGIN_IP_BLOCK", 40),
    accessRequestPerIpHour: num("RL_ACCESS_REQUEST_PER_IP_HOUR", 3),
    otpPerTargetHour: num("RL_OTP_PER_TARGET_HOUR", 5),
    otpPerIpHour: num("RL_OTP_PER_IP_HOUR", 10),
    forgotPerIpHour: num("RL_FORGOT_PER_IP_HOUR", 10),
  },

  ip: {
    provider: str("IP_PROVIDER", "ip-api").toLowerCase() as "ipqs" | "ip-api" | "mock" | "none",
    ipqsKey: str("IPQS_API_KEY"),
    fraudThreshold: num("IPQS_FRAUD_THRESHOLD", 75),
    cacheTtlMs: num("IP_CACHE_TTL_HOURS", 24) * HOUR,
    failClosed: bool("IP_FAIL_CLOSED", true),
    allowPrivate: bool("ALLOW_PRIVATE_IPS", true),
    torEnabled: bool("TOR_LIST_ENABLED", true),
    mockAnonymizing: str("IP_MOCK_ANONYMIZING", "203.0.113.0/24,198.51.100.0/24")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  },

  mail: {
    driver: str("MAIL_DRIVER", "console") as "console" | "resend" | "smtp",
    from: str("MAIL_FROM", "SolutionHub <no-reply@example.com>"),
    resendKey: str("RESEND_API_KEY"),
    smtpUrl: str("SMTP_URL"),
  },
  mobileOtpEnabled: bool("MOBILE_OTP_ENABLED", false),

  captcha: {
    provider: str("CAPTCHA_PROVIDER", "mock") as "turnstile" | "mock",
    siteKey: str("TURNSTILE_SITE_KEY"),
    secretKey: str("TURNSTILE_SECRET_KEY"),
  },

  password: {
    minLength: num("PASSWORD_MIN_LENGTH", 10),
    breachCheck: str("PASSWORD_BREACH_CHECK", "off") as "off" | "hibp",
  },

  // Owner decisions (15 Oct 2026)
  showLockReason: bool("SHOW_LOCK_REASON", true), // locked users see the reason, device type and time (never IPs)
  banFlagAfterLocks: num("BAN_FLAG_AFTER_LOCKS", 3), // flag an account for ban at its Nth lock; an admin confirms
  supportEmail: str("SUPPORT_EMAIL", "support@example.com"),

  // Section 7H: AI task workspace. Keys stay on the server (NFR-13).
  ai: {
    anthropicKey: str("ANTHROPIC_API_KEY"),
    reviewProvider: str("REVIEW_PROVIDER", "anthropic").toLowerCase(), // provider for review calls (FR-92)
    reviewApiKey: str("REVIEW_API_KEY"), // only for a non-Anthropic review provider
    mock: bool("AI_MOCK", false), // every call goes to the mock adapter (tests/CI/dev without a key)
    refusalFallback: bool("AI_REFUSAL_FALLBACK", true), // server-side fallbacks on supported models
    retries: num("AI_JOB_RETRIES", 3), // NFR-14: 3 retries after the first attempt
    retryBackoffMs: num("AI_RETRY_BACKOFF_MS", 5000), // exponential: 5 s, 10 s, 20 s
    jobTimeoutMs: num("AI_JOB_TIMEOUT_MS", 10 * MIN), // NFR-14: 10 minutes
    workerConcurrency: num("AI_WORKER_CONCURRENCY", 4),
    reviewEffort: str("AI_REVIEW_EFFORT", "medium") as "low" | "medium" | "high",
    dailyTaskLimit: num("AI_DAILY_TASK_LIMIT", 20), // FR-88 default per expert
    monthlyBudget: num("AI_MONTHLY_BUDGET", 100), // FR-88 default global budget
    budgetCurrency: (str("AI_BUDGET_CURRENCY", "USD").toUpperCase() === "INR" ? "INR" : "USD") as "USD" | "INR",
    usdToInr: num("AI_USD_TO_INR", 84),
    limitTimeZone: str("AI_LIMIT_TIMEZONE", "Asia/Kolkata"), // "today" for the daily limit
    taskCreatePerMin: num("RL_TASK_CREATE_PER_MIN", 10),
    pricingJson: str("AI_PRICING_JSON"), // optional overrides: {"model": {"in": 4, "out": 20}}
    defaults: {
      generationModel: str("AI_DEFAULT_GENERATION_MODEL", "claude-opus-5-5"),
      reviewModel: str("AI_DEFAULT_REVIEW_MODEL", "claude-sonnet-5-5"),
      effort: str("AI_DEFAULT_EFFORT", "high") as "low" | "medium" | "high",
      maxOutputTokens: num("AI_DEFAULT_MAX_OUTPUT_TOKENS", 64000),
    },
  },

  admin: {
    issuer: str("ADMIN_2FA_ISSUER", "SolutionHub"),
    mfaValidMs: num("ADMIN_MFA_VALID_HOURS", 12) * HOUR,
    actionsPerMin: num("ADMIN_ACTIONS_PER_MIN", 30),
  },
} as const;
