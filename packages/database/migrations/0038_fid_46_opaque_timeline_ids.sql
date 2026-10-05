-- FID-46: Public timeline IDs and cursor tie-breakers must not reveal source row keys.
-- Deterministic tenant-scoped hashes retain stable keyset pagination without a new secret.
CREATE OR REPLACE FUNCTION fideleo_customer_360_timeline(input_tenant uuid,input_member uuid,input_as_of timestamptz,
  input_snapshot pg_snapshot,input_before_at timestamptz,input_before_id text,input_limit integer)
RETURNS TABLE(id text,kind text,occurred_at timestamptz,quantity text)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid timeline scope.' USING ERRCODE='insufficient_privilege'; END IF;
  IF input_limit NOT BETWEEN 1 AND 51 OR input_as_of IS NULL OR input_snapshot IS NULL
  THEN RAISE EXCEPTION 'Invalid timeline page.' USING ERRCODE='P4602'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.membership WHERE tenant_id=input_tenant AND membership.id=input_member)
  THEN RAISE EXCEPTION 'Membership unavailable.' USING ERRCODE='P4601'; END IF;
  RETURN QUERY WITH entries AS (
    SELECT md5(input_tenant::text||':membership:'||m.id::text) AS id,'MEMBERSHIP_JOINED'::text AS kind,m.created_at AS occurred_at,NULL::text AS quantity
      FROM public.membership m WHERE m.tenant_id=input_tenant AND m.id=input_member AND m.created_at<=input_as_of
    UNION ALL
    SELECT md5(input_tenant::text||':ledger:'||e.id::text),'LOYALTY_'||e.entry_kind,e.occurred_at,e.quantity::text
      FROM public.ledger_entry e JOIN public.loyalty_account a ON a.tenant_id=e.tenant_id AND a.id=e.account_id
      WHERE e.tenant_id=input_tenant AND a.membership_id=input_member AND e.recorded_at<=input_as_of
        AND pg_visible_in_snapshot(e.customer_360_xid,input_snapshot)
    UNION ALL
    SELECT md5(input_tenant::text||':consent:'||c.id::text),'CONSENT_'||c.decision,c.recorded_at,NULL::text
      FROM public.consent_decision c WHERE c.tenant_id=input_tenant AND c.membership_id=input_member
        AND c.recorded_at<=input_as_of AND pg_visible_in_snapshot(c.customer_360_xid,input_snapshot)
    UNION ALL
    SELECT md5(input_tenant::text||':grant:'||g.id::text),'REWARD_GRANTED',g.granted_at,NULL::text
      FROM public.reward_grant g WHERE g.tenant_id=input_tenant AND g.membership_id=input_member
        AND g.created_at<=input_as_of AND pg_visible_in_snapshot(g.customer_360_xid,input_snapshot)
  ) SELECT e.id,e.kind,e.occurred_at,e.quantity FROM entries e WHERE e.occurred_at<=input_as_of
      AND (input_before_at IS NULL OR (e.occurred_at,e.id COLLATE "C")<(input_before_at,input_before_id COLLATE "C"))
    ORDER BY e.occurred_at DESC,e.id COLLATE "C" DESC LIMIT input_limit;
END;
$$;
REVOKE ALL ON FUNCTION fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer) TO fideleo_app;
