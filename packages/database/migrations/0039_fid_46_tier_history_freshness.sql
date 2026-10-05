-- A scheduled reevaluation is not proof that tier_assignment has been refreshed.
-- Read only: Customer 360 must not materialize assignments, grants or outbox events on GET.
CREATE FUNCTION fideleo_customer_360_tier_current(
  input_tenant uuid, input_member uuid, input_program uuid, input_version uuid,
  input_tier uuid, input_as_of timestamptz
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
BEGIN
  IF input_tenant IS NULL
    OR input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid tier freshness scope.' USING ERRCODE='insufficient_privilege'; END IF;
  IF input_as_of IS NULL OR NOT isfinite(input_as_of)
  THEN RAISE EXCEPTION 'Invalid tier freshness instant.' USING ERRCODE='P4602'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.membership WHERE tenant_id=input_tenant AND id=input_member)
  THEN RAISE EXCEPTION 'Membership unavailable.' USING ERRCODE='P4601'; END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.tier_reevaluation_state state
    WHERE state.tenant_id=input_tenant AND state.membership_id=input_member
      AND state.program_id=input_program AND state.program_version_id=input_version
      AND state.updated_at <= input_as_of
      AND (state.next_reevaluation_at IS NULL OR state.next_reevaluation_at > input_as_of)
  ) AND CASE WHEN input_tier IS NULL THEN NOT EXISTS (
    SELECT 1 FROM public.tier_assignment assignment
    WHERE assignment.tenant_id=input_tenant AND assignment.membership_id=input_member
      AND assignment.program_id=input_program AND assignment.ends_at IS NULL
  ) ELSE EXISTS (
    SELECT 1 FROM public.tier_assignment assignment
    WHERE assignment.tenant_id=input_tenant AND assignment.membership_id=input_member
      AND assignment.program_id=input_program AND assignment.program_version_id=input_version
      AND assignment.tier_definition_id=input_tier AND assignment.ends_at IS NULL
      AND assignment.starts_at <= input_as_of
  ) END;
END;
$$;
REVOKE ALL ON FUNCTION fideleo_customer_360_tier_current(uuid,uuid,uuid,uuid,uuid,timestamptz)
  FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_customer_360_tier_current(uuid,uuid,uuid,uuid,uuid,timestamptz)
  TO fideleo_app;
