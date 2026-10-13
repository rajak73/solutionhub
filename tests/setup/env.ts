// Settings shared by every automated suite: no paid APIs, no real email (master prompt: testing).
const base = {
  IP_PROVIDER: "mock",
  IP_MOCK_ANONYMIZING: "203.0.113.0/24,198.51.100.0/24",
  TOR_LIST_ENABLED: "false",
  IP_FAIL_CLOSED: "true",
  ALLOW_PRIVATE_IPS: "true",
  CAPTCHA_PROVIDER: "mock",
  MAIL_DRIVER: "console",
  MOBILE_OTP_ENABLED: "false",
  PASSWORD_BREACH_CHECK: "off",
  TRUSTED_IP_HEADER: "x-test-client-ip",
  REFRESH_REUSE_GRACE_MS: "1500",
  ADMIN_ACTIONS_PER_MIN: "1000", // suites run dozens of admin actions in seconds
  SDAL_TEST_MODE: "true", // the production build runs locally with mock providers
  SHOW_LOCK_REASON: "true",
  BAN_FLAG_AFTER_LOCKS: "3",
  SUPPORT_EMAIL: "help@sdal.test",
  MAIL_FROM: "SolutionHub <no-reply@sdal.test>",
};

export const UNIT_ENV = {
  ...base,
  DATABASE_URL: "postgres://sdal:sdal@localhost:54329/sdal_unit",
  REDIS_URL: "redis://localhost:63799/2",
  APP_URL: "http://localhost:3299",
};

export const INTEGRATION_PORT = 3200;
export const INTEGRATION_ENV = {
  ...base,
  DATABASE_URL: "postgres://sdal:sdal@localhost:54329/sdal_test",
  REDIS_URL: "redis://localhost:63799/1",
  APP_URL: `http://localhost:${INTEGRATION_PORT}`,
};

export const E2E_PORT = 3300;
export const E2E_ENV = {
  ...base,
  DATABASE_URL: "postgres://sdal:sdal@localhost:54329/sdal_e2e",
  REDIS_URL: "redis://localhost:63799/3",
  APP_URL: `http://localhost:${E2E_PORT}`,
};
