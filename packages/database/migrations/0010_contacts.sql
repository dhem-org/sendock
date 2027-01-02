CREATE TYPE sendock.consent_status AS ENUM ('pending','subscribed','unsubscribed');
CREATE TABLE sendock.contacts (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email=lower(email)),
  first_name text NOT NULL DEFAULT '', last_name text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}', properties jsonb NOT NULL DEFAULT '{}',
  metadata jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
  status sendock.consent_status NOT NULL DEFAULT 'pending', generation integer NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id,id), UNIQUE (organization_id,email)
);
CREATE INDEX contacts_recent ON sendock.contacts(organization_id,created_at,id);
CREATE INDEX contacts_tags ON sendock.contacts USING gin(tags);
CREATE TABLE sendock.audiences (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL,
  PRIMARY KEY (organization_id,id)
);
CREATE TABLE sendock.audience_members (
  organization_id uuid NOT NULL, audience_id uuid NOT NULL, contact_id uuid NOT NULL,
  PRIMARY KEY (organization_id,audience_id,contact_id),
  FOREIGN KEY (organization_id,audience_id) REFERENCES sendock.audiences ON DELETE CASCADE,
  FOREIGN KEY (organization_id,contact_id) REFERENCES sendock.contacts ON DELETE CASCADE
);
CREATE INDEX contact_audiences ON sendock.audience_members(organization_id,contact_id);
CREATE TABLE sendock.segments (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL, filter jsonb NOT NULL,
  PRIMARY KEY (organization_id,id)
);
CREATE TABLE sendock.topics (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL,
  PRIMARY KEY (organization_id,id)
);
CREATE TABLE sendock.topic_preferences (
  organization_id uuid NOT NULL, contact_id uuid NOT NULL, topic_id uuid NOT NULL,
  status sendock.consent_status NOT NULL,
  PRIMARY KEY (organization_id,contact_id,topic_id),
  FOREIGN KEY (organization_id,contact_id) REFERENCES sendock.contacts ON DELETE CASCADE,
  FOREIGN KEY (organization_id,topic_id) REFERENCES sendock.topics ON DELETE CASCADE
);
CREATE INDEX topic_contacts ON sendock.topic_preferences(organization_id,topic_id);
-- History follows the contact; a removed topic must not turn into global consent.
CREATE TABLE sendock.consent_history (
  organization_id uuid NOT NULL, contact_id uuid NOT NULL, topic_id uuid,
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status sendock.consent_status NOT NULL, source text NOT NULL, evidence text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id,contact_id) REFERENCES sendock.contacts ON DELETE CASCADE
);
CREATE INDEX contact_history ON sendock.consent_history(organization_id,contact_id,id);
-- Outlives deletion. Topic permissions default to denied; only a global opt-out
-- needs a tombstone to restore the unsubscribed state on later import.
CREATE TABLE sendock.contact_optouts (
  organization_id uuid NOT NULL REFERENCES sendock.organizations, address_hash bytea NOT NULL,
  PRIMARY KEY (organization_id,address_hash)
);
CREATE TABLE sendock.contact_tokens (
  digest text PRIMARY KEY, organization_id uuid NOT NULL, contact_id uuid NOT NULL,
  topic_id uuid, expires_at timestamptz,
  CHECK (expires_at IS NOT NULL OR topic_id IS NULL),
  FOREIGN KEY (organization_id,contact_id) REFERENCES sendock.contacts ON DELETE CASCADE,
  FOREIGN KEY (organization_id,topic_id) REFERENCES sendock.topics ON DELETE CASCADE
);
CREATE INDEX contact_token_owner ON sendock.contact_tokens(organization_id,contact_id);

-- Import batches are serialized on the organization. Count only actual inserts
-- (not updates on conflict) and deletes without rescanning the address book.
ALTER TABLE sendock.organizations ADD COLUMN contact_count integer NOT NULL DEFAULT 0 CHECK(contact_count>=0);
CREATE FUNCTION sendock.count_contacts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE sendock.organizations o SET contact_count=o.contact_count +
    CASE WHEN TG_OP='INSERT' THEN delta.n ELSE -delta.n END
  FROM (SELECT organization_id,count(*) AS n FROM changed GROUP BY organization_id) delta
  WHERE o.id=delta.organization_id;
  RETURN NULL;
END $$;
CREATE TRIGGER contact_additions AFTER INSERT ON sendock.contacts
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION sendock.count_contacts();
CREATE TRIGGER contact_removals AFTER DELETE ON sendock.contacts
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION sendock.count_contacts();

CREATE TABLE sendock.contact_receipts (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  request_id uuid NOT NULL, command_hash bytea NOT NULL, result_id uuid,
  PRIMARY KEY (organization_id,request_id)
);
