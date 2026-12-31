-- The migrator creates the sendock schema and its migration ledger first.
CREATE TABLE sendock.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);

CREATE TABLE sendock.api_keys (
  digest text PRIMARY KEY CHECK (length(digest) = 64),
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  permissions text[] NOT NULL CHECK (permissions <@ ARRAY['emails:send','emails:read']),
  revoked_at timestamptz
);

CREATE TABLE sendock.domains (
  name text PRIMARY KEY CHECK (name = lower(name)),
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  verified_at timestamptz
);

CREATE TABLE sendock.emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  sender text NOT NULL,
  subject text NOT NULL,
  body_text text,
  body_html text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (body_text IS NOT NULL OR body_html IS NOT NULL),
  UNIQUE (organization_id, id)
);

CREATE TABLE sendock.idempotency (
  organization_id uuid NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  email_id uuid NOT NULL,
  PRIMARY KEY (organization_id, key),
  -- Reserve the key before inserting the winning email, in the same transaction.
  FOREIGN KEY (organization_id, email_id) REFERENCES sendock.emails (organization_id, id)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE TYPE sendock.recipient_status AS ENUM
  ('accepted', 'submitting', 'deferred', 'submitted', 'failed', 'unknown');

CREATE TABLE sendock.recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_id uuid NOT NULL REFERENCES sendock.emails,
  position integer NOT NULL,
  address text NOT NULL,
  status sendock.recipient_status NOT NULL DEFAULT 'accepted',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  UNIQUE (email_id, position)
);

CREATE TABLE sendock.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recipient_id uuid NOT NULL REFERENCES sendock.recipients,
  status sendock.recipient_status NOT NULL,
  attempt integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_id, attempt, status)
);

CREATE TABLE sendock.outbox (
  recipient_id uuid PRIMARY KEY REFERENCES sendock.recipients,
  run_at timestamptz NOT NULL DEFAULT now(),
  relay_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_relay ON sendock.outbox (relay_at);
