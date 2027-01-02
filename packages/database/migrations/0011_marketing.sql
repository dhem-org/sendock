-- Existing messages, pending jobs and grants stay transactional.
ALTER TABLE sendock.api_keys DROP CONSTRAINT api_keys_grants,
  ADD CONSTRAINT api_keys_grants CHECK (
    permissions <@ ARRAY['emails:send','emails:read','domains:manage','domains:suspend',
      'domains:provision','keys:manage','suppressions:manage','usage:read','webhooks:manage',
      'contacts:read','contacts:write','marketing:manage','marketing:send']
    AND (domain_id IS NULL OR permissions <@ ARRAY['emails:send','marketing:send'])
  );
CREATE TABLE sendock.marketing_settings (
  organization_id uuid PRIMARY KEY REFERENCES sendock.organizations,
  enabled boolean NOT NULL DEFAULT false, sender text,
  monthly_limit integer CHECK(monthly_limit >= 0),
  reservation integer NOT NULL DEFAULT 0 CHECK(reservation >= 0),
  generation integer NOT NULL DEFAULT 0
);
ALTER TABLE sendock.emails
  ADD COLUMN classification text NOT NULL DEFAULT 'transactional' CHECK(classification IN ('transactional','marketing')),
  ADD COLUMN topic_id uuid,
  ADD COLUMN marketing_generation integer,
  ADD CHECK ((classification='marketing')=(marketing_generation IS NOT NULL)),
  ADD CHECK (classification='marketing' OR topic_id IS NULL);
-- Snapshots intentionally don't reference contacts: erasure cannot destroy accounting evidence.
ALTER TABLE sendock.recipients ADD COLUMN contact_id uuid, ADD COLUMN consent_generation integer;
ALTER TABLE sendock.outbox ADD COLUMN classification text NOT NULL DEFAULT 'transactional'
  CHECK(classification IN ('transactional','marketing'));
CREATE INDEX dispatch_lane_due ON sendock.outbox(classification,relay_at);
CREATE TABLE sendock.marketing_daily (
  organization_id uuid NOT NULL REFERENCES sendock.organizations,
  day date NOT NULL, category text NOT NULL, amount bigint NOT NULL CHECK(amount>0),
  PRIMARY KEY(organization_id,day,category)
);
-- Project only newly committed, already deduplicated facts. Same UTC attribution as shared usage.
CREATE FUNCTION sendock.meter_marketing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM sendock.recipients r JOIN sendock.emails e ON e.id=r.email_id
    WHERE r.id=NEW.recipient_id AND e.classification='marketing') THEN
    INSERT INTO sendock.marketing_daily AS d(organization_id,day,category,amount)
      VALUES(NEW.organization_id,NEW.day,NEW.category,1)
      ON CONFLICT(organization_id,day,category) DO UPDATE SET amount=d.amount+1;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER marketing_usage AFTER INSERT ON sendock.usage_ledger
  FOR EACH ROW EXECUTE FUNCTION sendock.meter_marketing();
CREATE VIEW sendock.marketing_usage AS
  SELECT organization_id,date_trunc('month',day::timestamp)::date AS month,
    sum(CASE WHEN category='accepted' THEN amount ELSE -amount END)::bigint AS used
  FROM sendock.marketing_daily WHERE category IN ('accepted','suppressed','failed')
  GROUP BY organization_id,2;
