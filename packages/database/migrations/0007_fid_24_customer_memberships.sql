CREATE FUNCTION fideleo_current_customer_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  customer_setting text;
BEGIN
  customer_setting := current_setting('app.customer_id', true);
  IF customer_setting IS NULL OR customer_setting = '' THEN
    RETURN NULL;
  END IF;
  RETURN customer_setting::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$;

CREATE TABLE membership (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES customer(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'CLOSED')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  suspended_at timestamptz,
  closed_at timestamptz,
  reactivated_at timestamptz,
  CONSTRAINT membership_tenant_customer_key UNIQUE (tenant_id, customer_id),
  CONSTRAINT membership_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT membership_timestamps_check CHECK (
    updated_at >= created_at
    AND (suspended_at IS NULL OR (suspended_at >= created_at AND updated_at >= suspended_at))
    AND (closed_at IS NULL OR (closed_at >= created_at AND updated_at >= closed_at))
    AND (reactivated_at IS NULL OR (reactivated_at >= created_at AND updated_at >= reactivated_at))
  ),
  CONSTRAINT membership_lifecycle_check CHECK (
    (
      status = 'ACTIVE'
      AND (
        (suspended_at IS NULL AND closed_at IS NULL AND reactivated_at IS NULL)
        OR (
          reactivated_at IS NOT NULL
          AND reactivated_at >= COALESCE(suspended_at, created_at)
          AND reactivated_at >= COALESCE(closed_at, created_at)
        )
      )
    )
    OR (
      status = 'SUSPENDED'
      AND suspended_at IS NOT NULL
      AND suspended_at >= COALESCE(reactivated_at, created_at)
    )
    OR (
      status = 'CLOSED'
      AND closed_at IS NOT NULL
      AND closed_at >= COALESCE(reactivated_at, created_at)
    )
  )
);

CREATE INDEX membership_customer_created_id_idx
  ON membership (customer_id, created_at, id);
CREATE INDEX membership_tenant_created_id_idx
  ON membership (tenant_id, created_at, id);

CREATE FUNCTION fideleo_membership_identifiers_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id <> OLD.id
    OR NEW.tenant_id <> OLD.tenant_id
    OR NEW.customer_id <> OLD.customer_id
    OR NEW.created_at <> OLD.created_at
  THEN
    RAISE EXCEPTION 'Membership structural identifiers are immutable.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER membership_identifiers_immutable
BEFORE UPDATE ON membership
FOR EACH ROW EXECUTE FUNCTION fideleo_membership_identifiers_immutable();

ALTER TABLE membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership FORCE ROW LEVEL SECURITY;

CREATE POLICY membership_customer_select_policy ON membership
  FOR SELECT
  USING (customer_id = fideleo_current_customer_id());

CREATE POLICY membership_tenant_select_policy ON membership
  FOR SELECT
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

CREATE POLICY membership_customer_insert_policy ON membership
  FOR INSERT
  WITH CHECK (
    tenant_id = fideleo_current_tenant_id()
    AND customer_id = fideleo_current_customer_id()
  );

CREATE POLICY membership_customer_update_policy ON membership
  FOR UPDATE
  USING (customer_id = fideleo_current_customer_id())
  WITH CHECK (customer_id = fideleo_current_customer_id());

CREATE POLICY membership_tenant_update_policy ON membership
  FOR UPDATE
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

GRANT SELECT, INSERT ON membership TO fideleo_app;
REVOKE UPDATE ON membership FROM fideleo_app;
GRANT UPDATE (status, updated_at, suspended_at, closed_at, reactivated_at)
  ON membership TO fideleo_app;
REVOKE DELETE, TRUNCATE ON membership FROM fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
