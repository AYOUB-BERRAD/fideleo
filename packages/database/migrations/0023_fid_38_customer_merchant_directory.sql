-- FID-38 exposes only the public data required to discover and join an operational merchant.
-- The Customer runtime keeps no raw cross-tenant SELECT privilege: this narrow projection is the
-- sole cross-tenant read surface and deliberately excludes tenant branding and internal fields.
CREATE FUNCTION fideleo_list_customer_merchants(
  input_customer_id uuid,
  input_limit integer,
  input_cursor_name text,
  input_cursor_id uuid,
  input_query text
)
RETURNS TABLE (
  tenant_id uuid,
  tenant_name text,
  program_id uuid,
  program_name text,
  unit text,
  stores jsonb,
  membership_id uuid,
  membership_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  scoped_customer_id uuid;
BEGIN
  scoped_customer_id := public.fideleo_current_customer_id();
  IF scoped_customer_id IS NULL
    OR scoped_customer_id IS DISTINCT FROM input_customer_id
    OR public.fideleo_current_tenant_id() IS NOT NULL
    OR input_limit NOT BETWEEN 1 AND 51
    OR ((input_cursor_name IS NULL) <> (input_cursor_id IS NULL))
    OR input_query IS NULL
    OR char_length(input_query) > 120
  THEN
    RAISE EXCEPTION 'Customer merchant directory scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
    SELECT tenant.id,
           tenant.name,
           program.id,
           program.name,
           version.mode,
           COALESCE(
             (
               SELECT jsonb_agg(
                 jsonb_build_object('storeId', store.id, 'name', store.name)
                 ORDER BY lower(store.name), store.id
               )
               FROM public.store
               WHERE store.tenant_id = tenant.id
                 AND store.status = 'ACTIVE'
             ),
             '[]'::jsonb
           ),
           membership.id,
           membership.status
      FROM public.tenant
      JOIN public.loyalty_program program
        ON program.tenant_id = tenant.id
       AND program.status = 'ACTIVE'
      JOIN public.program_version version
        ON version.tenant_id = program.tenant_id
       AND version.program_id = program.id
       AND version.status = 'PUBLISHED'
      LEFT JOIN public.membership
        ON membership.tenant_id = tenant.id
       AND membership.customer_id = input_customer_id
     WHERE tenant.status = 'ACTIVE'
       AND (input_query = '' OR position(lower(input_query) IN lower(tenant.name)) > 0)
       AND (
         input_cursor_name IS NULL
         OR (lower(tenant.name), tenant.id) > (input_cursor_name, input_cursor_id)
       )
     ORDER BY lower(tenant.name), tenant.id
     LIMIT input_limit;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_list_customer_merchants(uuid,integer,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_list_customer_merchants(uuid,integer,text,uuid,text)
  TO fideleo_app;
