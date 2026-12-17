-- FID-87 (lot A6, ADR-019 proposé) : tableau de bord des résultats du commerçant.
-- Le runtime n'a pas accès direct à `redemption` (nonce de remise, FID-37) : il ne lit ici qu'un
-- compte de récompenses remises, dans le contexte du Tenant courant, sans aucun identifiant.
CREATE FUNCTION fideleo_business_results_fulfilled_count(
  input_tenant_id uuid,
  input_store_id uuid,
  input_from timestamptz,
  input_to timestamptz
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT count(*)
  FROM public.redemption r
  WHERE r.tenant_id = input_tenant_id
    AND input_tenant_id = public.fideleo_current_tenant_id()
    AND public.fideleo_current_customer_id() IS NULL
    AND r.status = 'FULFILLED'
    AND (input_store_id IS NULL OR r.store_id = input_store_id)
    AND r.fulfilled_at >= input_from
    AND r.fulfilled_at < input_to
$$;

REVOKE ALL ON FUNCTION fideleo_business_results_fulfilled_count(uuid, uuid, timestamptz, timestamptz)
  FROM PUBLIC, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_business_results_fulfilled_count(uuid, uuid, timestamptz, timestamptz)
  TO fideleo_app;
