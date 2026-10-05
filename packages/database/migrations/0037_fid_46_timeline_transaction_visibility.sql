-- FID-46 review: pg_visible_in_snapshot accepts top-level XIDs, never tuple xmin
-- (which can be a subtransaction XID and does not retain the xid8 epoch).
-- Existing append-only facts become the committed baseline under ALTER TABLE locks.
-- Constant defaults avoid rewriting history; deploy this migration before serving FID-46.
ALTER TABLE ledger_entry ADD COLUMN customer_360_xid xid8 NOT NULL DEFAULT '0'::xid8;
ALTER TABLE consent_decision ADD COLUMN customer_360_xid xid8 NOT NULL DEFAULT '0'::xid8;
ALTER TABLE reward_grant ADD COLUMN customer_360_xid xid8 NOT NULL DEFAULT '0'::xid8;
ALTER TABLE ledger_entry ALTER COLUMN customer_360_xid SET DEFAULT pg_current_xact_id();
ALTER TABLE consent_decision ALTER COLUMN customer_360_xid SET DEFAULT pg_current_xact_id();
ALTER TABLE reward_grant ALTER COLUMN customer_360_xid SET DEFAULT pg_current_xact_id();

-- Assign even when callers supply a value. The existing append-only guards preserve it.
CREATE FUNCTION fideleo_customer_360_creation_xid() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  NEW.customer_360_xid:=pg_current_xact_id();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION fideleo_customer_360_creation_xid() FROM PUBLIC;
CREATE TRIGGER ledger_entry_customer_360_xid BEFORE INSERT ON ledger_entry
FOR EACH ROW EXECUTE FUNCTION fideleo_customer_360_creation_xid();
CREATE TRIGGER consent_decision_customer_360_xid BEFORE INSERT ON consent_decision
FOR EACH ROW EXECUTE FUNCTION fideleo_customer_360_creation_xid();
CREATE TRIGGER reward_grant_customer_360_xid BEFORE INSERT ON reward_grant
FOR EACH ROW EXECUTE FUNCTION fideleo_customer_360_creation_xid();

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
    SELECT 'membership:'||m.id AS id,'MEMBERSHIP_JOINED'::text AS kind,m.created_at AS occurred_at,NULL::text AS quantity
      FROM public.membership m WHERE m.tenant_id=input_tenant AND m.id=input_member AND m.created_at<=input_as_of
    UNION ALL
    SELECT 'ledger:'||e.id,'LOYALTY_'||e.entry_kind,e.occurred_at,e.quantity::text
      FROM public.ledger_entry e JOIN public.loyalty_account a ON a.tenant_id=e.tenant_id AND a.id=e.account_id
      WHERE e.tenant_id=input_tenant AND a.membership_id=input_member AND e.recorded_at<=input_as_of
        AND pg_visible_in_snapshot(e.customer_360_xid,input_snapshot)
    UNION ALL
    SELECT 'consent:'||c.id,'CONSENT_'||c.decision,c.recorded_at,NULL::text
      FROM public.consent_decision c WHERE c.tenant_id=input_tenant AND c.membership_id=input_member
        AND c.recorded_at<=input_as_of AND pg_visible_in_snapshot(c.customer_360_xid,input_snapshot)
    UNION ALL
    SELECT 'grant:'||g.id,'REWARD_GRANTED',g.granted_at,NULL::text
      FROM public.reward_grant g WHERE g.tenant_id=input_tenant AND g.membership_id=input_member
        AND g.created_at<=input_as_of AND pg_visible_in_snapshot(g.customer_360_xid,input_snapshot)
  ) SELECT e.id,e.kind,e.occurred_at,e.quantity FROM entries e WHERE e.occurred_at<=input_as_of
      AND (input_before_at IS NULL OR (e.occurred_at,e.id COLLATE "C")<(input_before_at,input_before_id COLLATE "C"))
    ORDER BY e.occurred_at DESC,e.id COLLATE "C" DESC LIMIT input_limit;
END;
$$;
REVOKE ALL ON FUNCTION fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer) TO fideleo_app;
