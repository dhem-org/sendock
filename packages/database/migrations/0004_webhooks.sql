CREATE TABLE sendock.webhooks (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  url text NOT NULL, events text[] NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  generation integer NOT NULL DEFAULT 0,
  secret text, previous_secret text, previous_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  CHECK (deleted_at IS NOT NULL OR secret IS NOT NULL)
);
CREATE INDEX webhook_page ON sendock.webhooks(organization_id,id) WHERE deleted_at IS NULL;

CREATE INDEX webhook_enabled ON sendock.webhooks(organization_id) WHERE enabled AND deleted_at IS NULL;

-- Delivery rows double as the durable outbox. Payload is immutable UTF-8 JSON,
-- not a reference to today's projection or a future serializer.
CREATE TABLE sendock.webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint_id uuid NOT NULL REFERENCES sendock.webhooks,
  generation integer NOT NULL,
  event_id uuid NOT NULL, type text NOT NULL, payload text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','succeeded','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0, replays integer NOT NULL DEFAULT 0,
  cycle_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  run_at timestamptz DEFAULT now(), relay_at timestamptz DEFAULT now(),
  UNIQUE(endpoint_id,event_id)
);
CREATE INDEX webhook_due ON sendock.webhook_deliveries(relay_at) WHERE relay_at IS NOT NULL;
CREATE INDEX webhook_history ON sendock.webhook_deliveries(endpoint_id,id);
CREATE TABLE sendock.webhook_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES sendock.webhook_deliveries,
  attempt integer NOT NULL, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz, http_status integer, error text,
  UNIQUE(delivery_id,attempt)
);
CREATE INDEX webhook_attempt_page ON sendock.webhook_attempts(delivery_id,id);

-- Fan out newly committed history only. No raw addresses, credentials, message
-- content, provider diagnostics, private tags or global sequence numbers.
CREATE FUNCTION sendock.enqueue_webhooks() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind text := 'email.' || NEW.status::text;
BEGIN
  INSERT INTO sendock.webhook_deliveries(endpoint_id,generation,event_id,type,payload)
    SELECT w.id,w.generation,NEW.public_id,kind,jsonb_build_object(
      'version',1,'id',NEW.public_id,'type',kind,'timestamp',coalesce(NEW.occurred_at,NEW.created_at),
      'data',jsonb_build_object('emailId',m.id,'recipientId',r.id,'attempt',NEW.attempt,
        'source',CASE WHEN NEW.provider_event_id IS NULL THEN 'sendock' ELSE 'provider' END,
        'reason',NEW.reason))::text
    FROM sendock.recipients r JOIN sendock.emails m ON r.email_id=m.id
    JOIN sendock.webhooks w ON w.organization_id=m.organization_id
    WHERE r.id=NEW.recipient_id AND w.deleted_at IS NULL AND w.enabled AND kind=ANY(w.events);
  RETURN NULL;
END $$;
CREATE TRIGGER event_webhooks AFTER INSERT ON sendock.events
  FOR EACH ROW EXECUTE FUNCTION sendock.enqueue_webhooks();
