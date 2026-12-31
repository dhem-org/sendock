-- Keep verified identities, legacy key digests and history. A pending challenge
-- is not a global reservation. Never reuse an identity after deletion.
ALTER TABLE sendock.domains
  DROP CONSTRAINT domains_pkey,
  ADD COLUMN id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  ADD COLUMN challenge text NOT NULL DEFAULT
    ('sendock-verification=' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) UNIQUE,
  ADD COLUMN state text NOT NULL DEFAULT 'enabled' CHECK (state IN ('enabled','disabled','suspended')),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN provider_ready boolean,
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN generation integer NOT NULL DEFAULT 0,
  ADD UNIQUE (organization_id, id);

CREATE UNIQUE INDEX domains_registration ON sendock.domains(organization_id, name)
  WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX domains_owner ON sendock.domains(name)
  WHERE verified_at IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE sendock.api_keys
  DROP CONSTRAINT api_keys_permissions_check,
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN name text NOT NULL DEFAULT 'Legacy key',
  ADD COLUMN prefix text,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN last_used_at timestamptz,
  ADD COLUMN domain_id uuid,
  ADD FOREIGN KEY (organization_id,domain_id) REFERENCES sendock.domains(organization_id,id),
  ADD CHECK (permissions <@ ARRAY['emails:send','emails:read','domains:manage','domains:suspend','keys:manage']
             AND (domain_id IS NULL OR permissions = ARRAY['emails:send']));
CREATE INDEX keys_org_page ON sendock.api_keys(organization_id,id);

-- Legacy mail without a corresponding domain stays readable but cannot dispatch.
ALTER TABLE sendock.emails
  ADD COLUMN domain_id uuid,
  ADD COLUMN domain_generation integer NOT NULL DEFAULT 0,
  ADD FOREIGN KEY (organization_id,domain_id) REFERENCES sendock.domains(organization_id,id);
UPDATE sendock.emails AS e SET domain_id = d.id
FROM sendock.domains AS d
WHERE d.organization_id=e.organization_id AND d.name=lower(split_part(e.sender,'@',-1));
