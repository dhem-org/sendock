-- Product identities use verified provider subjects, never an email as a key.
CREATE TABLE sendock.dashboard_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  CHECK (octet_length(issuer) + octet_length(subject) <= 2048),
  UNIQUE (issuer, subject)
);

CREATE TABLE sendock.memberships (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  user_id uuid NOT NULL REFERENCES sendock.dashboard_users,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'viewer')),
  onboarding_dismissed boolean NOT NULL DEFAULT false,
  last_email_id uuid,
  PRIMARY KEY (organization_id, user_id),
  FOREIGN KEY (organization_id, last_email_id) REFERENCES sendock.emails (organization_id, id)
);
CREATE INDEX membership_user ON sendock.memberships (user_id, organization_id);
-- Upgraded/headless organizations can have no human owner; a team has one owner.
CREATE UNIQUE INDEX membership_owner ON sendock.memberships (organization_id) WHERE role = 'owner';

CREATE TABLE sendock.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'viewer')),
  token_digest text NOT NULL UNIQUE CHECK (length(token_digest) = 64),
  -- Only the operator CLI can issue a setup invitation. It has no human issuer.
  invited_by uuid REFERENCES sendock.dashboard_users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  CHECK ((role = 'owner') = (invited_by IS NULL))
);
CREATE INDEX invitation_actor_rate ON sendock.invitations (invited_by,created_at);
CREATE INDEX invitation_rate ON sendock.invitations (organization_id,created_at);
CREATE UNIQUE INDEX pending_invitation ON sendock.invitations (organization_id, email)
  WHERE closed_at IS NULL;
CREATE UNIQUE INDEX pending_owner_setup ON sendock.invitations (organization_id)
  WHERE closed_at IS NULL AND role = 'owner';
