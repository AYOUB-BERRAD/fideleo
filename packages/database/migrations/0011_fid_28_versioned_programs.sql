CREATE TABLE loyalty_program (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'RETIRED')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT loyalty_program_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loyalty_program_timestamps_check CHECK (updated_at >= created_at)
);

CREATE UNIQUE INDEX loyalty_program_one_active_per_tenant_idx
  ON loyalty_program (tenant_id)
  WHERE status = 'ACTIVE';

CREATE TABLE program_version (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  program_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  mode text NOT NULL CHECK (mode IN ('POINTS', 'VISITS')),
  status text NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 100),
  effective_from timestamptz NOT NULL,
  expires_after_days integer
    CONSTRAINT program_version_expires_after_days_fid_28_check
    CHECK (expires_after_days IS NULL),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  published_at timestamptz,
  retired_at timestamptz,
  CONSTRAINT program_version_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT program_version_tenant_program_version_key
    UNIQUE (tenant_id, program_id, version),
  CONSTRAINT program_version_program_fkey
    FOREIGN KEY (tenant_id, program_id)
    REFERENCES loyalty_program(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT program_version_timestamps_check CHECK (
    updated_at >= created_at
    AND (published_at IS NULL OR published_at >= created_at)
    AND (retired_at IS NULL OR (published_at IS NOT NULL AND retired_at >= published_at))
  ),
  CONSTRAINT program_version_lifecycle_check CHECK (
    (status = 'DRAFT' AND published_at IS NULL AND retired_at IS NULL)
    OR (status = 'PUBLISHED' AND published_at IS NOT NULL AND retired_at IS NULL)
    OR (status = 'RETIRED' AND published_at IS NOT NULL AND retired_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX program_version_one_published_per_program_idx
  ON program_version (tenant_id, program_id)
  WHERE status = 'PUBLISHED';

CREATE INDEX program_version_history_idx
  ON program_version (tenant_id, program_id, version DESC);

CREATE FUNCTION fideleo_earning_rule_config_shape_valid(input_config jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT CASE input_config ->> 'type'
    WHEN 'FIXED_POINTS' THEN
      jsonb_typeof(input_config) = 'object'
      AND input_config ?& ARRAY['type', 'units']
      AND (input_config - ARRAY['type', 'units']::text[]) = '{}'::jsonb
      AND jsonb_typeof(input_config -> 'type') = 'string'
      AND jsonb_typeof(input_config -> 'units') = 'number'
      AND (input_config ->> 'units') ~ '^[1-9][0-9]{0,6}$'
      AND (input_config ->> 'units')::integer BETWEEN 1 AND 1000000
    WHEN 'FIXED_VISIT' THEN
      jsonb_typeof(input_config) = 'object'
      AND input_config ? 'type'
      AND (input_config - 'type') = '{}'::jsonb
      AND jsonb_typeof(input_config -> 'type') = 'string'
    ELSE false
  END
$$;

CREATE TABLE earning_rule (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  program_version_id uuid NOT NULL,
  priority integer NOT NULL CHECK (priority BETWEEN 1 AND 10000),
  trigger text NOT NULL CHECK (trigger = 'QUALIFYING_ACTIVITY'),
  config jsonb NOT NULL CHECK (fideleo_earning_rule_config_shape_valid(config)),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT earning_rule_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT earning_rule_tenant_version_priority_key
    UNIQUE (tenant_id, program_version_id, priority),
  CONSTRAINT earning_rule_program_version_fkey
    FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT earning_rule_timestamps_check CHECK (updated_at >= created_at)
);

CREATE FUNCTION fideleo_loyalty_program_identifiers_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Loyalty program identifiers are immutable.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER loyalty_program_identifiers_immutable
BEFORE UPDATE ON loyalty_program
FOR EACH ROW EXECUTE FUNCTION fideleo_loyalty_program_identifiers_immutable();

CREATE FUNCTION fideleo_program_version_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Historical program versions are immutable.'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'A program version must be created as DRAFT.'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
      RAISE EXCEPTION 'Program timezone must be a valid IANA timezone.'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.program_id IS DISTINCT FROM OLD.program_id
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.published_at IS DISTINCT FROM OLD.published_at
      AND NOT (OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED')
    OR NEW.retired_at IS DISTINCT FROM OLD.retired_at
      AND NOT (OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED')
  THEN
    RAISE EXCEPTION 'Program version structural fields are immutable.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'RETIRED' THEN
    RAISE EXCEPTION 'Retired program versions are immutable.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'PUBLISHED' THEN
    IF NEW.status <> 'RETIRED'
      OR NEW.mode IS DISTINCT FROM OLD.mode
      OR NEW.timezone IS DISTINCT FROM OLD.timezone
      OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
      OR NEW.expires_after_days IS DISTINCT FROM OLD.expires_after_days
      OR NEW.published_at IS DISTINCT FROM OLD.published_at
      OR NEW.retired_at IS NULL
    THEN
      RAISE EXCEPTION 'Published program versions are immutable except for retirement.'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status NOT IN ('DRAFT', 'PUBLISHED') THEN
    RAISE EXCEPTION 'Invalid DRAFT lifecycle transition.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.mode IS DISTINCT FROM OLD.mode
    AND EXISTS (
      SELECT 1
      FROM public.earning_rule
      WHERE tenant_id = NEW.tenant_id
        AND program_version_id = NEW.id
        AND (
          (NEW.mode = 'POINTS' AND config ->> 'type' IS DISTINCT FROM 'FIXED_POINTS')
          OR (NEW.mode = 'VISITS' AND config ->> 'type' IS DISTINCT FROM 'FIXED_VISIT')
        )
    )
  THEN
    RAISE EXCEPTION 'Program mode is incompatible with existing earning rules.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'Program timezone must be a valid IANA timezone.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER program_version_guard
BEFORE INSERT OR UPDATE OR DELETE ON program_version
FOR EACH ROW EXECUTE FUNCTION fideleo_program_version_guard();

CREATE FUNCTION fideleo_earning_rule_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  parent_tenant_id uuid;
  parent_mode text;
  parent_status text;
BEGIN
  SELECT tenant_id, mode, status
    INTO parent_tenant_id, parent_mode, parent_status
  FROM program_version
  WHERE tenant_id = COALESCE(NEW.tenant_id, OLD.tenant_id)
    AND id = COALESCE(NEW.program_version_id, OLD.program_version_id);

  IF parent_status IS NULL THEN
    RETURN NEW;
  END IF;

  IF parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Earning rules can only mutate on a DRAFT version.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF parent_tenant_id IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'Earning rule tenant scope is invalid.'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.program_version_id IS DISTINCT FROM OLD.program_version_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'Earning rule structural fields are immutable.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (parent_mode = 'POINTS' AND NEW.config ->> 'type' <> 'FIXED_POINTS')
    OR (parent_mode = 'VISITS' AND NEW.config ->> 'type' <> 'FIXED_VISIT')
  THEN
    RAISE EXCEPTION 'Earning rule is incompatible with program mode.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER earning_rule_guard
BEFORE INSERT OR UPDATE OR DELETE ON earning_rule
FOR EACH ROW EXECUTE FUNCTION fideleo_earning_rule_guard();

CREATE FUNCTION fideleo_publish_program_version(
  input_tenant_id uuid,
  input_program_id uuid,
  input_program_version_id uuid,
  input_expected_published_version integer,
  input_published_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_published_version integer;
  target_mode text;
  target_status text;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Program publication scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1
  FROM public.loyalty_program
  WHERE tenant_id = input_tenant_id
    AND id = input_program_id
    AND status = 'ACTIVE'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty program was not found.' USING ERRCODE = 'P2802';
  END IF;

  SELECT mode, status
    INTO target_mode, target_status
  FROM public.program_version
  WHERE tenant_id = input_tenant_id
    AND program_id = input_program_id
    AND id = input_program_version_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program version was not found.' USING ERRCODE = 'P2802';
  END IF;

  SELECT version
    INTO current_published_version
  FROM public.program_version
  WHERE tenant_id = input_tenant_id
    AND program_id = input_program_id
    AND status = 'PUBLISHED';

  IF COALESCE(current_published_version, 0)
    IS DISTINCT FROM input_expected_published_version
  THEN
    RAISE EXCEPTION 'Published program version does not match If-Match.'
      USING ERRCODE = 'P2801';
  END IF;

  IF target_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only a DRAFT can be published.' USING ERRCODE = 'P2803';
  END IF;

  PERFORM 1
  FROM public.earning_rule
  WHERE tenant_id = input_tenant_id
    AND program_version_id = input_program_version_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'At least one earning rule is required.' USING ERRCODE = 'P2804';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.earning_rule
    WHERE tenant_id = input_tenant_id
      AND program_version_id = input_program_version_id
      AND (
        NOT public.fideleo_earning_rule_config_shape_valid(config)
        OR (target_mode = 'POINTS' AND config ->> 'type' IS DISTINCT FROM 'FIXED_POINTS')
        OR (target_mode = 'VISITS' AND config ->> 'type' IS DISTINCT FROM 'FIXED_VISIT')
      )
  )
  THEN
    RAISE EXCEPTION 'Earning rule is incompatible with program mode.'
      USING ERRCODE = 'P2805';
  END IF;

  UPDATE public.program_version
  SET status = 'RETIRED',
      updated_at = input_published_at,
      retired_at = input_published_at
  WHERE tenant_id = input_tenant_id
    AND program_id = input_program_id
    AND status = 'PUBLISHED';

  UPDATE public.program_version
  SET status = 'PUBLISHED',
      updated_at = input_published_at,
      published_at = input_published_at
  WHERE tenant_id = input_tenant_id
    AND program_id = input_program_id
    AND id = input_program_version_id
    AND status = 'DRAFT';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only a DRAFT can be published.' USING ERRCODE = 'P2803';
  END IF;
END;
$$;

ALTER TABLE loyalty_program ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_program FORCE ROW LEVEL SECURITY;
CREATE POLICY loyalty_program_business_policy ON loyalty_program
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

ALTER TABLE program_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE program_version FORCE ROW LEVEL SECURITY;
CREATE POLICY program_version_business_policy ON program_version
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

ALTER TABLE earning_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE earning_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY earning_rule_business_policy ON earning_rule
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

GRANT SELECT, INSERT ON loyalty_program TO fideleo_app;
REVOKE UPDATE, DELETE, TRUNCATE ON loyalty_program FROM fideleo_app;
GRANT UPDATE (updated_at) ON loyalty_program TO fideleo_app;

GRANT SELECT, INSERT ON program_version TO fideleo_app;
GRANT UPDATE (mode, timezone, effective_from, updated_at) ON program_version TO fideleo_app;
REVOKE DELETE, TRUNCATE ON program_version FROM fideleo_app;

REVOKE ALL ON FUNCTION fideleo_publish_program_version(uuid, uuid, uuid, integer, timestamptz)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_publish_program_version(uuid, uuid, uuid, integer, timestamptz)
  TO fideleo_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON earning_rule TO fideleo_app;
REVOKE TRUNCATE ON earning_rule FROM fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
