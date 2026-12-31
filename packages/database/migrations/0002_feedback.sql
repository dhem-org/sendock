ALTER TYPE sendock.recipient_status ADD VALUE 'delivered';
ALTER TYPE sendock.recipient_status ADD VALUE 'bounced';
ALTER TYPE sendock.recipient_status ADD VALUE 'complained';
ALTER TYPE sendock.recipient_status ADD VALUE 'rejected';
ALTER TYPE sendock.recipient_status ADD VALUE 'suppressed';

-- No grant changes to existing credentials.
ALTER TABLE sendock.api_keys DROP CONSTRAINT api_keys_check,
  ADD CONSTRAINT api_keys_grants CHECK (
    permissions <@ ARRAY['emails:send','emails:read','domains:manage','domains:suspend',
                         'domains:provision','keys:manage','suppressions:manage']
    AND (domain_id IS NULL OR permissions = ARRAY['emails:send'])
  );

ALTER TABLE sendock.domains ADD COLUMN provider_policy text;
ALTER TABLE sendock.recipients
  ADD COLUMN correlation_id uuid UNIQUE,
  ADD COLUMN message_id text UNIQUE,
  ADD COLUMN reason text,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE sendock.events
  DROP CONSTRAINT events_recipient_id_attempt_status_key,
  ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN provider_event_id text,
  ADD COLUMN message_id text,
  ADD COLUMN reason text,
  ADD COLUMN occurred_at timestamptz;
CREATE UNIQUE INDEX events_external ON sendock.events(recipient_id, provider_event_id)
  WHERE provider_event_id IS NOT NULL;
CREATE UNIQUE INDEX events_local ON sendock.events(recipient_id, attempt, status)
  WHERE provider_event_id IS NULL;
CREATE INDEX events_history ON sendock.events(recipient_id, id);
UPDATE sendock.recipients r SET updated_at = last_event.at
FROM (SELECT recipient_id, max(created_at) AS at FROM sendock.events GROUP BY recipient_id) last_event
WHERE last_event.recipient_id = r.id;

CREATE TABLE sendock.suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  address text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('manual','hard_bounce','complaint')),
  recipient_id uuid REFERENCES sendock.recipients,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by_key_id uuid REFERENCES sendock.api_keys(id),
  removed_at timestamptz,
  removed_by_key_id uuid REFERENCES sendock.api_keys(id)
);
CREATE UNIQUE INDEX suppression_active ON sendock.suppressions(organization_id,address,reason)
  WHERE removed_at IS NULL;
CREATE INDEX suppression_page ON sendock.suppressions(organization_id,id);
