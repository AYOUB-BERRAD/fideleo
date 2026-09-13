CREATE FUNCTION fideleo_store_hours_valid(input_hours jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  day_name text;
  day_hours jsonb;
  interval_value jsonb;
  open_minutes integer;
  close_minutes integer;
  previous_close integer;
BEGIN
  IF jsonb_typeof(input_hours) <> 'object'
    OR NOT input_hours ?& ARRAY[
      'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'
    ]
    OR (input_hours - ARRAY[
      'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'
    ]::text[]) <> '{}'::jsonb
  THEN
    RETURN false;
  END IF;

  FOREACH day_name IN ARRAY ARRAY[
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'
  ]
  LOOP
    day_hours := input_hours -> day_name;
    IF jsonb_typeof(day_hours) <> 'array' OR jsonb_array_length(day_hours) > 4 THEN
      RETURN false;
    END IF;
    previous_close := -1;
    FOR interval_value IN SELECT item FROM jsonb_array_elements(day_hours) AS element(item)
    LOOP
      IF jsonb_typeof(interval_value) <> 'object'
        OR NOT interval_value ?& ARRAY['opensAt', 'closesAt']
        OR (interval_value - ARRAY['opensAt', 'closesAt']::text[]) <> '{}'::jsonb
        OR jsonb_typeof(interval_value -> 'opensAt') <> 'string'
        OR jsonb_typeof(interval_value -> 'closesAt') <> 'string'
        OR (interval_value ->> 'opensAt') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        OR (interval_value ->> 'closesAt') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      THEN
        RETURN false;
      END IF;

      open_minutes := substring(interval_value ->> 'opensAt', 1, 2)::integer * 60
        + substring(interval_value ->> 'opensAt', 4, 2)::integer;
      close_minutes := substring(interval_value ->> 'closesAt', 1, 2)::integer * 60
        + substring(interval_value ->> 'closesAt', 4, 2)::integer;
      IF open_minutes >= close_minutes OR open_minutes < previous_close THEN
        RETURN false;
      END IF;
      previous_close := close_minutes;
    END LOOP;
  END LOOP;
  RETURN true;
EXCEPTION WHEN others THEN
  RETURN false;
END;
$$;

CREATE TABLE store (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  code text NOT NULL,
  timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 100),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  google_review_url text,
  hours jsonb NOT NULL,
  brand_config jsonb,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  suspended_at timestamptz,
  CONSTRAINT store_tenant_code_key UNIQUE (tenant_id, code),
  CONSTRAINT store_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT store_code_format_check CHECK (
    char_length(code) BETWEEN 2 AND 32 AND code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  CONSTRAINT store_hours_check CHECK (fideleo_store_hours_valid(hours)),
  CONSTRAINT store_brand_config_check CHECK (
    brand_config IS NULL
    OR (
      jsonb_typeof(brand_config) = 'object'
      AND brand_config ? 'primaryColor'
      AND (brand_config - ARRAY['primaryColor', 'secondaryColor', 'logoUrl']::text[]) = '{}'::jsonb
      AND jsonb_typeof(brand_config -> 'primaryColor') = 'string'
      AND (brand_config ->> 'primaryColor') ~ '^#[0-9A-F]{6}$'
      AND (NOT brand_config ? 'secondaryColor' OR (jsonb_typeof(brand_config -> 'secondaryColor') = 'string' AND (brand_config ->> 'secondaryColor') ~ '^#[0-9A-F]{6}$'))
      AND (NOT brand_config ? 'logoUrl' OR (jsonb_typeof(brand_config -> 'logoUrl') = 'string' AND (brand_config ->> 'logoUrl') ~ '^https://'))
    )
  ),
  CONSTRAINT store_status_timestamps_check CHECK (
    (status = 'ACTIVE' AND suspended_at IS NULL)
    OR (status = 'SUSPENDED' AND suspended_at IS NOT NULL)
  ),
  CONSTRAINT store_timestamps_check CHECK (
    updated_at >= created_at AND (suspended_at IS NULL OR suspended_at >= created_at)
  )
);

ALTER TABLE audit_event
  DROP CONSTRAINT audit_event_action_check,
  DROP CONSTRAINT audit_event_resource_type_check,
  DROP CONSTRAINT audit_event_resource_id_fkey,
  DROP CONSTRAINT audit_event_tenant_resource_check,
  ADD CONSTRAINT audit_event_action_check CHECK (
    action IN ('tenant.created', 'tenant.suspended', 'store.created', 'store.updated')
  ),
  ADD CONSTRAINT audit_event_resource_type_check CHECK (resource_type IN ('tenant', 'store')),
  ADD CONSTRAINT audit_event_tenant_resource_check CHECK (
    resource_type <> 'tenant' OR tenant_id = resource_id
  );

CREATE INDEX store_tenant_status_idx ON store (tenant_id, status, id);

GRANT SELECT, INSERT ON store TO fideleo_app;
GRANT UPDATE (name, timezone, status, hours, brand_config, version, updated_at, suspended_at)
  ON store TO fideleo_app;
REVOKE DELETE, TRUNCATE ON store FROM fideleo_app;
