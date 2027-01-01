-- A missing body is valid only after explicit content expiry.
ALTER TABLE sendock.emails
  ADD COLUMN content_expired boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT emails_check,
  ADD CONSTRAINT emails_content CHECK (
    CASE WHEN content_expired THEN body_text IS NULL AND body_html IS NULL AND subject='[expired]'
    ELSE body_text IS NOT NULL OR body_html IS NOT NULL END
  );
CREATE INDEX emails_expiry ON sendock.emails(created_at,id) WHERE NOT content_expired;

-- Keep the original FK targets for metering and uniqueness fences for late
-- feedback/completions. A compacted identity is no longer a timeline entry.
ALTER TABLE sendock.events
  ALTER COLUMN created_at DROP NOT NULL,
  ALTER COLUMN public_id DROP NOT NULL,
  ADD CONSTRAINT event_identity CHECK (
    (created_at IS NOT NULL AND public_id IS NOT NULL) OR
    (created_at IS NULL AND public_id IS NULL AND reason IS NULL AND
     occurred_at IS NULL AND message_id IS NULL)
  );
CREATE INDEX events_expiry ON sendock.events(created_at,id) WHERE created_at IS NOT NULL;
CREATE INDEX usage_source ON sendock.usage_ledger(event_id);

-- Start a full grace period for already terminal deliveries, including
-- cancellations without attempts. Replay clears the clock.
ALTER TABLE sendock.webhook_deliveries ADD COLUMN terminal_at timestamptz;
UPDATE sendock.webhook_deliveries SET terminal_at=now()
  WHERE status IN ('succeeded','failed','cancelled');
ALTER TABLE sendock.webhook_deliveries ADD CONSTRAINT webhook_terminal CHECK (
  (terminal_at IS NOT NULL) = (status IN ('succeeded','failed','cancelled'))
);
CREATE INDEX webhook_expiry ON sendock.webhook_deliveries(terminal_at,id)
  WHERE terminal_at IS NOT NULL;
ALTER TABLE sendock.webhook_attempts
  DROP CONSTRAINT webhook_attempts_delivery_id_fkey,
  ADD FOREIGN KEY (delivery_id) REFERENCES sendock.webhook_deliveries ON DELETE CASCADE;
