CREATE FUNCTION fideleo_current_tenant_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  tenant_setting text;
BEGIN
  tenant_setting := current_setting('app.tenant_id', true);
  IF tenant_setting IS NULL OR tenant_setting = '' THEN
    RETURN NULL;
  END IF;
  RETURN tenant_setting::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;

ALTER TABLE audit_event
  ADD COLUMN tenant_resource_id uuid
    GENERATED ALWAYS AS (
      CASE WHEN resource_type = 'tenant' THEN resource_id ELSE NULL END
    ) STORED,
  ADD COLUMN store_resource_id uuid
    GENERATED ALWAYS AS (
      CASE WHEN resource_type = 'store' THEN resource_id ELSE NULL END
    ) STORED,
  ADD CONSTRAINT audit_event_tenant_resource_fkey
    FOREIGN KEY (tenant_resource_id)
    REFERENCES tenant(id) ON DELETE RESTRICT,
  ADD CONSTRAINT audit_event_store_resource_fkey
    FOREIGN KEY (tenant_id, store_resource_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON tenant
  USING (id = fideleo_current_tenant_id())
  WITH CHECK (id = fideleo_current_tenant_id());

ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_event_isolation_policy ON audit_event
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

ALTER TABLE store ENABLE ROW LEVEL SECURITY;
ALTER TABLE store FORCE ROW LEVEL SECURITY;
CREATE POLICY store_isolation_policy ON store
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

ALTER TABLE staff_membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_membership FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_membership_isolation_policy ON staff_membership
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

ALTER TABLE staff_store_scope ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_store_scope FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_store_scope_isolation_policy ON staff_store_scope
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());
