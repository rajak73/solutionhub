-- BRD v1.1 §8.2 data model (PostgreSQL 16).
-- Secrets are stored only as hashes (rule 10): passwords (argon2id), device tokens,
-- refresh tokens, set/reset tokens and OTP codes (SHA-256).

CREATE TABLE users (
  id                BIGSERIAL PRIMARY KEY,
  email             TEXT        NOT NULL UNIQUE CHECK (email = lower(email)),
  username          TEXT        UNIQUE CHECK (username = lower(username)),   -- FR-70 (Should)
  full_name         TEXT        NOT NULL,
  phone             TEXT        NOT NULL UNIQUE,
  password_hash     TEXT,                                                   -- NULL until set (FR-65)
  must_set_password BOOLEAN     NOT NULL DEFAULT TRUE,
  status            TEXT        NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'LOCKED', 'BANNED')),
  locked_at         TIMESTAMPTZ,
  lock_reason       TEXT,
  role              TEXT        NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
  totp_secret       TEXT,
  totp_enabled      BOOLEAN     NOT NULL DEFAULT FALSE,
  created_by        BIGINT      REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE access_requests (
  id                BIGSERIAL PRIMARY KEY,
  full_name         TEXT        NOT NULL,
  email             TEXT        NOT NULL CHECK (email = lower(email)),
  phone             TEXT        NOT NULL,
  organisation      TEXT        NOT NULL DEFAULT '',
  reason            TEXT        NOT NULL DEFAULT '',
  email_verified_at TIMESTAMPTZ NOT NULL,
  phone_verified_at TIMESTAMPTZ,
  ip                TEXT        NOT NULL,
  status            TEXT        NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by       BIGINT      REFERENCES users(id),
  reviewed_at       TIMESTAMPTZ,
  note              TEXT,
  user_id           BIGINT      REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- FR-63: only one open request per email and per mobile number, enforced by the database.
CREATE UNIQUE INDEX access_requests_pending_email ON access_requests (email) WHERE status = 'PENDING';
CREATE UNIQUE INDEX access_requests_pending_phone ON access_requests (phone) WHERE status = 'PENDING';
CREATE INDEX access_requests_queue ON access_requests (status, created_at DESC);

CREATE TABLE otp_codes (
  id         BIGSERIAL PRIMARY KEY,
  target     TEXT        NOT NULL,                       -- email address or E.164 phone
  channel    TEXT        NOT NULL CHECK (channel IN ('EMAIL', 'SMS')),
  purpose    TEXT        NOT NULL,                       -- e.g. ACCESS_REQUEST
  code_hash  TEXT        NOT NULL,
  attempts   INTEGER     NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX otp_codes_lookup ON otp_codes (target, purpose, created_at DESC);

CREATE TABLE password_tokens (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT        NOT NULL UNIQUE,
  purpose    TEXT        NOT NULL CHECK (purpose IN ('SET', 'RESET')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_by BIGINT      REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX password_tokens_user ON password_tokens (user_id, purpose);

-- One bound device per account: UNIQUE(user_id) is the database-level guarantee.
CREATE TABLE devices (
  id               BIGSERIAL PRIMARY KEY,
  user_id          BIGINT      NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  token_hash       TEXT        NOT NULL,
  fingerprint_hash TEXT        NOT NULL,
  user_agent       TEXT        NOT NULL,
  first_ip         TEXT        NOT NULL,
  bound_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id          BIGINT      REFERENCES devices(id) ON DELETE SET NULL,
  refresh_token_hash TEXT        NOT NULL UNIQUE,
  prev_refresh_hash  TEXT,                                -- the token it replaced; reuse = theft
  ip                 TEXT        NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_refreshed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ,
  revoke_reason      TEXT,
  mfa_at             TIMESTAMPTZ                          -- admin passed 2FA in this session
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_prev_refresh ON sessions (prev_refresh_hash);

CREATE TABLE lock_events (
  id                       BIGSERIAL PRIMARY KEY,
  user_id                  BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason                   TEXT        NOT NULL DEFAULT 'SECOND_DEVICE',
  bound_device_id          BIGINT,
  bound_user_agent         TEXT,
  bound_fingerprint_hash   TEXT,
  bound_ip                 TEXT,
  attempt_fingerprint_hash TEXT        NOT NULL,
  attempt_user_agent       TEXT        NOT NULL,
  attempt_ip               TEXT        NOT NULL,
  attempt_geo              TEXT        NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_by              BIGINT      REFERENCES users(id),
  resolved_at              TIMESTAMPTZ,
  resolution               TEXT CHECK (resolution IN ('UNLOCK', 'UNLOCK_RESET', 'KEEP', 'BAN')),
  note                     TEXT
);
CREATE INDEX lock_events_open ON lock_events (created_at DESC) WHERE resolved_at IS NULL;

CREATE TABLE unlock_requests (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message    TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ip_rules (
  id         BIGSERIAL PRIMARY KEY,
  cidr       CIDR        NOT NULL,
  type       TEXT        NOT NULL CHECK (type IN ('BLOCK', 'ALLOW')),
  note       TEXT        NOT NULL DEFAULT '',
  created_by BIGINT      REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ip_rules_cidr ON ip_rules USING gist (cidr inet_ops);

CREATE TABLE audit_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT,
  actor_id   BIGINT,
  event      TEXT        NOT NULL,
  ip         TEXT        NOT NULL DEFAULT '',
  details    JSONB       NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_user ON audit_log (user_id, created_at DESC);
CREATE INDEX audit_event ON audit_log (event, created_at DESC);

-- FR-52: append-only, kept 12 months. Rows can't be edited; only rows past retention can be deleted.
CREATE FUNCTION audit_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_log is append-only';
  END IF;
  IF OLD.created_at > now() - interval '12 months' THEN
    RAISE EXCEPTION 'audit_log rows are kept for 12 months';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_guard();
CREATE TRIGGER audit_log_no_early_delete BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_guard();
CREATE FUNCTION audit_log_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log cannot be truncated';
END $$;
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_no_truncate();

-- Dev/test mail sink and the admin "Email outbox". Real drivers store metadata only.
CREATE TABLE email_outbox (
  id         BIGSERIAL PRIMARY KEY,
  to_email   TEXT        NOT NULL,
  subject    TEXT        NOT NULL,
  body       TEXT,                                       -- only kept by the console driver
  kind       TEXT        NOT NULL DEFAULT 'GENERAL',
  driver     TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at    TIMESTAMPTZ,
  error      TEXT
);
