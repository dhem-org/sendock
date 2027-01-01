-- Keep existing grants unchanged. Policy administration is operator-only.
ALTER TABLE sendock.api_keys DROP CONSTRAINT api_keys_grants,
  ADD CONSTRAINT api_keys_grants CHECK (
    permissions <@ ARRAY['emails:send','emails:read','domains:manage','domains:suspend',
      'domains:provision','keys:manage','suppressions:manage','usage:read','webhooks:manage']
    AND (domain_id IS NULL OR permissions = ARRAY['emails:send'])
  );
ALTER TABLE sendock.organizations
  ADD COLUMN sending_policy jsonb NOT NULL DEFAULT '{"mode":"production","allow":[]}',
  ADD COLUMN suspended boolean NOT NULL DEFAULT false,
  ADD COLUMN sending_generation integer NOT NULL DEFAULT 0;
ALTER TABLE sendock.emails ADD COLUMN sending_generation integer NOT NULL DEFAULT 0;
CREATE TABLE sendock.policy_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL, action text NOT NULL, details jsonb NOT NULL
);
CREATE INDEX policy_history ON sendock.policy_audit(organization_id,id);
CREATE TABLE sendock.request_buckets (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  scope text NOT NULL, available_at timestamptz NOT NULL,
  PRIMARY KEY(organization_id,scope)
);

-- Append-only facts, one per recipient/category. All changes settle against
-- the original UTC intake day, even if feedback crosses a month boundary.
CREATE TABLE sendock.usage_ledger (
  recipient_id uuid NOT NULL REFERENCES sendock.recipients,
  category text NOT NULL,
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  day date NOT NULL, event_id bigint NOT NULL REFERENCES sendock.events,
  PRIMARY KEY(recipient_id,category)
);
CREATE INDEX usage_reconcile ON sendock.usage_ledger(organization_id,day,category);
CREATE TABLE sendock.usage_daily (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  day date NOT NULL, category text NOT NULL, amount bigint NOT NULL CHECK(amount>0),
  PRIMARY KEY(organization_id,day,category)
);

-- Share the same mapping between upgrades and live event inserts. Compare
-- enum labels as text: 0002 may have added them in this same transaction.
CREATE FUNCTION sendock.meter(e sendock.events) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  state text := e.status::text;
  external_event boolean := e.provider_event_id IS NOT NULL;
  facts text[] := '{}';
BEGIN
  IF state='accepted' OR (state='suppressed' AND NOT external_event) THEN
    facts := array_append(facts,'accepted');
  END IF;
  IF external_event OR state='submitted' THEN
    facts := array_append(facts,'submitted');
    IF EXISTS (SELECT FROM sendock.usage_ledger WHERE recipient_id=e.recipient_id AND category='unknown') THEN
      facts := array_append(facts,'reconciled');
    END IF;
  END IF;
  IF state IN ('unknown','suppressed','delivered','bounced','complained') THEN
    facts := array_append(facts,state);
  END IF;
  IF state IN ('failed','rejected') AND NOT external_event THEN
    facts := array_append(facts,'failed');
  ELSIF state='suppressed' AND external_event THEN
    facts := array_append(facts,'providerSuppressed');
  ELSIF state='bounced' AND e.reason='hard_bounce' THEN
    facts := array_append(facts,'hardBounced');
  END IF;
  IF cardinality(facts)=0 THEN RETURN; END IF;
  WITH added AS (
    INSERT INTO sendock.usage_ledger(recipient_id,category,organization_id,day,event_id)
    SELECT r.id,f,m.organization_id,(m.created_at AT TIME ZONE 'UTC')::date,e.id
    FROM sendock.recipients r JOIN sendock.emails m ON m.id=r.email_id
    CROSS JOIN unnest(facts) AS f WHERE r.id=e.recipient_id
    ON CONFLICT DO NOTHING RETURNING organization_id,day,category
  )
  INSERT INTO sendock.usage_daily AS d(organization_id,day,category,amount)
    SELECT organization_id,day,category,1 FROM added ORDER BY category
    ON CONFLICT(organization_id,day,category) DO UPDATE SET amount=d.amount+1;
END $$;
DO $$
DECLARE e sendock.events;
BEGIN
  FOR e IN SELECT * FROM sendock.events ORDER BY id LOOP PERFORM sendock.meter(e); END LOOP;
END $$;
CREATE FUNCTION sendock.record_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sendock.meter(NEW);
  RETURN NULL;
END $$;
CREATE TRIGGER event_usage AFTER INSERT ON sendock.events
  FOR EACH ROW EXECUTE FUNCTION sendock.record_usage();
