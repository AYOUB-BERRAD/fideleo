CREATE TABLE tenant (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  slug text NOT NULL CONSTRAINT tenant_slug_key UNIQUE,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  locale text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  brand_config jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  suspended_at timestamptz,
  CONSTRAINT tenant_slug_format_check CHECK (
    char_length(slug) BETWEEN 3 AND 63 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  CONSTRAINT tenant_brand_config_check CHECK (
    jsonb_typeof(brand_config) = 'object'
    AND brand_config ? 'primaryColor'
    AND (brand_config - ARRAY['primaryColor', 'secondaryColor', 'logoUrl']::text[]) = '{}'::jsonb
    AND jsonb_typeof(brand_config -> 'primaryColor') = 'string'
    AND (brand_config ->> 'primaryColor') ~ '^#[0-9A-F]{6}$'
    AND (
      NOT brand_config ? 'secondaryColor'
      OR (
        jsonb_typeof(brand_config -> 'secondaryColor') = 'string'
        AND (brand_config ->> 'secondaryColor') ~ '^#[0-9A-F]{6}$'
      )
    )
    AND (
      NOT brand_config ? 'logoUrl'
      OR (
        jsonb_typeof(brand_config -> 'logoUrl') = 'string'
        AND (brand_config ->> 'logoUrl') ~ '^https://'
      )
    )
  ),
  CONSTRAINT tenant_status_timestamps_check CHECK (
    (status = 'ACTIVE' AND suspended_at IS NULL)
    OR (status = 'SUSPENDED' AND suspended_at IS NOT NULL)
  ),
  CONSTRAINT tenant_timestamps_check CHECK (
    updated_at >= created_at AND (suspended_at IS NULL OR suspended_at >= created_at)
  )
);

CREATE TABLE audit_event (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  actor_ref text NOT NULL CHECK (char_length(actor_ref) BETWEEN 1 AND 200),
  action text NOT NULL CHECK (action IN ('tenant.created', 'tenant.suspended')),
  resource_type text NOT NULL CHECK (resource_type = 'tenant'),
  resource_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome = 'success'),
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  details jsonb NOT NULL CHECK (jsonb_typeof(details) = 'object'),
  CONSTRAINT audit_event_tenant_resource_check CHECK (tenant_id = resource_id)
);

CREATE INDEX audit_event_tenant_occurred_at_idx
  ON audit_event (tenant_id, occurred_at, id);

GRANT SELECT, INSERT ON tenant TO fideleo_app;
GRANT UPDATE (status, updated_at, suspended_at) ON tenant TO fideleo_app;
GRANT SELECT, INSERT ON audit_event TO fideleo_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_event FROM fideleo_app;
