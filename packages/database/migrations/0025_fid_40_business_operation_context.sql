-- FID-40: narrow cross-tenant projection for the authenticated Staff operation workstation.

CREATE FUNCTION fideleo_list_staff_operation_contexts(
  input_provider text,
  input_subject text
)
RETURNS TABLE (
  tenant_id uuid,
  tenant_name text,
  staff_membership_id uuid,
  role text,
  store_id uuid,
  store_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_provider IS NULL OR btrim(input_provider) = ''
    OR input_subject IS NULL OR btrim(input_subject) = ''
  THEN
    RAISE EXCEPTION 'Staff operation context identity is invalid.' USING ERRCODE = 'P4001';
  END IF;

  RETURN QUERY
  SELECT
    tenant.id,
    tenant.name,
    membership.id,
    membership.role,
    store.id,
    store.name
  FROM public.staff_user staff
  JOIN public.staff_membership membership
    ON membership.staff_user_id = staff.id
   AND membership.status = 'ACTIVE'
  JOIN public.tenant tenant
    ON tenant.id = membership.tenant_id
   AND tenant.status = 'ACTIVE'
  JOIN public.store store
    ON store.tenant_id = tenant.id
   AND store.status = 'ACTIVE'
   AND (
     membership.all_stores
     OR EXISTS (
       SELECT 1
       FROM public.staff_store_scope scope
       WHERE scope.tenant_id = membership.tenant_id
         AND scope.staff_membership_id = membership.id
         AND scope.store_id = store.id
     )
   )
  WHERE staff.provider = input_provider
    AND staff.subject = input_subject
    AND staff.status = 'ACTIVE'
  ORDER BY tenant.name, tenant.id, store.name, store.id;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_list_staff_operation_contexts(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_list_staff_operation_contexts(text, text) TO fideleo_app;
