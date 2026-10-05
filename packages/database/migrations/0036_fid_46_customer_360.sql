-- FID-46: CRM notes and their private, append-only revisions. No copied Customer identity.
CREATE TABLE customer_note (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  membership_id uuid NOT NULL,
  author_staff_membership_id uuid NOT NULL,
  updated_by_staff_membership_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000 AND body=btrim(body) AND body !~ '[[:cntrl:]]'),
  revision integer NOT NULL CHECK (revision>0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL CHECK (updated_at>=created_at),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,membership_id,id),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES membership(tenant_id,id),
  FOREIGN KEY (tenant_id,author_staff_membership_id) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY (tenant_id,updated_by_staff_membership_id) REFERENCES staff_membership(tenant_id,id)
);
CREATE INDEX customer_note_page_idx ON customer_note(tenant_id,membership_id,created_at,id);
CREATE TABLE customer_note_audit (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  membership_id uuid NOT NULL,
  note_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  body text NOT NULL,
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  UNIQUE (tenant_id,note_id,revision),
  FOREIGN KEY (tenant_id,membership_id,note_id) REFERENCES customer_note(tenant_id,membership_id,id),
  FOREIGN KEY (tenant_id,staff_membership_id) REFERENCES staff_membership(tenant_id,id)
);
ALTER TABLE customer_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_note FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_note_tenant ON customer_note
  USING (tenant_id=public.fideleo_current_tenant_id() AND public.fideleo_current_customer_id() IS NULL)
  WITH CHECK (tenant_id=public.fideleo_current_tenant_id() AND public.fideleo_current_customer_id() IS NULL);
ALTER TABLE customer_note_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_note_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_note_audit_tenant ON customer_note_audit
  USING (tenant_id=public.fideleo_current_tenant_id() AND public.fideleo_current_customer_id() IS NULL)
  WITH CHECK (tenant_id=public.fideleo_current_tenant_id() AND public.fideleo_current_customer_id() IS NULL);
REVOKE ALL ON customer_note,customer_note_audit FROM PUBLIC,fideleo_app,fideleo_worker;
GRANT SELECT ON customer_note TO fideleo_app;

CREATE FUNCTION fideleo_customer_note_audit_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'CRM audit is append-only.' USING ERRCODE='insufficient_privilege'; END;
$$;
CREATE TRIGGER customer_note_audit_immutable BEFORE UPDATE OR DELETE ON customer_note_audit
FOR EACH ROW EXECUTE FUNCTION fideleo_customer_note_audit_immutable();

CREATE FUNCTION fideleo_write_customer_note(
  input_tenant uuid,input_membership uuid,input_note uuid,input_staff uuid,
  input_body text,input_revision integer,input_request uuid
) RETURNS SETOF customer_note LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.customer_note; now_at timestamptz:=clock_timestamp();
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid CRM scope.' USING ERRCODE='insufficient_privilege'; END IF;
  -- Revalidate the principal and scope in the mutation transaction, including revocation races.
  PERFORM 1 FROM public.staff_membership staff JOIN public.staff_user actor ON actor.id=staff.staff_user_id
    JOIN public.tenant tenant ON tenant.id=staff.tenant_id
    WHERE staff.tenant_id=input_tenant AND staff.id=input_staff AND staff.status='ACTIVE'
      AND actor.status='ACTIVE' AND tenant.status='ACTIVE' AND staff.role IN ('OWNER','MANAGER')
      AND staff.all_stores FOR SHARE OF staff,actor,tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRM role denied.' USING ERRCODE='insufficient_privilege'; END IF;
  PERFORM 1 FROM public.membership member JOIN public.customer customer ON customer.id=member.customer_id
    WHERE member.tenant_id=input_tenant AND member.id=input_membership
      AND customer.status='ACTIVE' FOR SHARE OF member,customer;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership unavailable.' USING ERRCODE='P4601'; END IF;
  IF input_body IS NULL OR char_length(input_body) NOT BETWEEN 1 AND 2000 OR input_body<>btrim(input_body)
    OR input_body ~ '[[:cntrl:]]' OR input_revision<0
  THEN RAISE EXCEPTION 'Invalid note.' USING ERRCODE='P4602'; END IF;
  IF input_revision=0 THEN
    INSERT INTO public.customer_note VALUES (input_note,input_tenant,input_membership,input_staff,input_staff,
      input_body,1,now_at,now_at) RETURNING * INTO result;
  ELSE
    SELECT * INTO result FROM public.customer_note WHERE tenant_id=input_tenant
      AND membership_id=input_membership AND id=input_note FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Note unavailable.' USING ERRCODE='P4601'; END IF;
    IF result.revision IS DISTINCT FROM input_revision
    THEN RAISE EXCEPTION 'Note changed.' USING ERRCODE='P4603'; END IF;
    UPDATE public.customer_note SET body=input_body,revision=revision+1,
      updated_at=GREATEST(now_at,updated_at),updated_by_staff_membership_id=input_staff
      WHERE tenant_id=input_tenant AND id=input_note RETURNING * INTO result;
  END IF;
  INSERT INTO public.customer_note_audit VALUES (gen_random_uuid(),input_tenant,input_membership,input_note,
    input_staff,result.revision,input_body,input_request,result.updated_at);
  RETURN NEXT result;
END;
$$;
REVOKE ALL ON FUNCTION fideleo_write_customer_note(uuid,uuid,uuid,uuid,text,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_write_customer_note(uuid,uuid,uuid,uuid,text,integer,uuid) TO fideleo_app;

-- Public timeline: closed vocabulary, no source keys, actor PII or provider payloads.
-- Visibility snapshot excludes even a backdated event committed after the first page.
CREATE FUNCTION fideleo_customer_360_timeline(input_tenant uuid,input_member uuid,input_as_of timestamptz,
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
        AND pg_visible_in_snapshot(e.xmin::text::xid8,input_snapshot)
    UNION ALL
    SELECT 'consent:'||c.id,'CONSENT_'||c.decision,c.recorded_at,NULL::text
      FROM public.consent_decision c WHERE c.tenant_id=input_tenant AND c.membership_id=input_member
        AND c.recorded_at<=input_as_of AND pg_visible_in_snapshot(c.xmin::text::xid8,input_snapshot)
    UNION ALL
    SELECT 'grant:'||g.id,'REWARD_GRANTED',g.granted_at,NULL::text
      FROM public.reward_grant g WHERE g.tenant_id=input_tenant AND g.membership_id=input_member
        AND g.created_at<=input_as_of AND pg_visible_in_snapshot(g.xmin::text::xid8,input_snapshot)
  ) SELECT e.id,e.kind,e.occurred_at,e.quantity FROM entries e WHERE e.occurred_at<=input_as_of
      AND (input_before_at IS NULL OR (e.occurred_at,e.id COLLATE "C")<(input_before_at,input_before_id COLLATE "C"))
    ORDER BY e.occurred_at DESC,e.id COLLATE "C" DESC LIMIT input_limit;
END;
$$;
REVOKE ALL ON FUNCTION fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer) TO fideleo_app;
