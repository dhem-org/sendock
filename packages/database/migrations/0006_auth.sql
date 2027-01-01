-- Standalone identity only. Product users, organizations and developer credentials
-- are intentionally not owned by Better Auth and have no foreign keys to it.
CREATE TABLE sendock.auth_users (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL CONSTRAINT auth_user_email UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sendock.auth_sessions (
  id text PRIMARY KEY,
  token text NOT NULL CONSTRAINT auth_session_token UNIQUE,
  expires_at timestamptz NOT NULL,
  user_id text NOT NULL REFERENCES sendock.auth_users ON DELETE CASCADE,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_session_user ON sendock.auth_sessions(user_id);

CREATE TABLE sendock.auth_accounts (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES sendock.auth_users ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  password text,
  scope text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_account_identity UNIQUE (provider_id, account_id)
);
CREATE INDEX auth_account_user ON sendock.auth_accounts(user_id);

CREATE TABLE sendock.auth_verifications (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_verification_identifier ON sendock.auth_verifications(identifier);
CREATE INDEX auth_verification_expiry ON sendock.auth_verifications(expires_at);

CREATE TABLE sendock.auth_rate_limits (
  id text PRIMARY KEY,
  key text NOT NULL CONSTRAINT auth_rate_limit_key UNIQUE,
  count integer NOT NULL,
  last_request bigint NOT NULL
);
CREATE INDEX auth_rate_limit_expiry ON sendock.auth_rate_limits(last_request);
