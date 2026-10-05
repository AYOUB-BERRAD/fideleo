-- FID-48. No stored export files, no purge and no changes to existing immutable migrations.
CREATE TABLE crm_export_job (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id), requested_by uuid NOT NULL,
  idempotency_key uuid NOT NULL, membership_id uuid, segment_id uuid, segment_version integer,
  definition jsonb, scope jsonb NOT NULL, max_rows integer NOT NULL CHECK(max_rows BETWEEN 1 AND 10000),
  status text NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','PROCESSING','READY','FAILED')),
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  prepared_at timestamptz, prepared_count integer CHECK(prepared_count BETWEEN 0 AND 10000),
  failure_code text CHECK(failure_code IN ('ACCESS_CHANGED','SOURCE_UNAVAILABLE','LIMIT_EXCEEDED','PREPARATION_FAILED')),
  lease_id uuid, lease_until timestamptz,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,requested_by,idempotency_key),
  FOREIGN KEY(tenant_id,requested_by) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES membership(tenant_id,id),
  FOREIGN KEY(tenant_id,segment_id) REFERENCES segment(tenant_id,id),
  CHECK ((membership_id IS NOT NULL AND segment_id IS NULL AND definition IS NULL AND segment_version IS NULL)
    OR (membership_id IS NULL AND segment_id IS NOT NULL AND segment_version>0
      AND definition IS NOT NULL AND fideleo_segment_definition_valid(definition))),
  CHECK(expires_at>created_at AND expires_at<=created_at+interval '24 hours')
);
CREATE INDEX crm_export_queue ON crm_export_job(status,created_at,id);
CREATE INDEX crm_export_actor ON crm_export_job(tenant_id,requested_by,created_at,id);
CREATE TABLE crm_access_audit (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id), staff_membership_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('CRM_LIST','CRM_PROFILE','CRM_TIMELINE','CRM_NOTES','SEGMENT_PREVIEW',
    'NOTE_CREATED','NOTE_UPDATED','EXPORT_REQUESTED','EXPORT_PREPARED','EXPORT_FAILED','EXPORT_DOWNLOADED')),
  membership_id uuid, export_id uuid, item_count integer CHECK(item_count>=0),
  request_id uuid NOT NULL, occurred_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,staff_membership_id) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES membership(tenant_id,id),
  FOREIGN KEY(tenant_id,export_id) REFERENCES crm_export_job(tenant_id,id)
);
CREATE INDEX crm_audit_page ON crm_access_audit(tenant_id,occurred_at,id);
ALTER TABLE crm_export_job ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_export_job FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_access_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_access_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY crm_export_tenant ON crm_export_job USING
  (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY crm_audit_tenant ON crm_access_audit USING
  (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
REVOKE ALL ON crm_export_job,crm_access_audit FROM PUBLIC,fideleo_app,fideleo_worker;
GRANT SELECT ON crm_export_job TO fideleo_app;
CREATE TRIGGER crm_audit_immutable BEFORE UPDATE OR DELETE ON crm_access_audit
  FOR EACH ROW EXECUTE FUNCTION fideleo_customer_note_audit_immutable();

-- Lock the principal and explicit scope against concurrent revocation. Never trust token role claims.
CREATE FUNCTION fideleo_crm_actor(input_tenant uuid,input_staff uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor public.staff_membership; stores uuid[];
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'CRM scope denied.' USING ERRCODE='42501'; END IF;
  SELECT s.* INTO actor FROM public.staff_membership s JOIN public.staff_user u ON u.id=s.staff_user_id
    JOIN public.tenant t ON t.id=s.tenant_id WHERE s.tenant_id=input_tenant AND s.id=input_staff
    AND s.status='ACTIVE' AND u.status='ACTIVE' AND t.status='ACTIVE' AND s.role IN ('OWNER','MANAGER')
    FOR SHARE OF s,u,t;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRM role denied.' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.staff_store_scope ss WHERE ss.tenant_id=input_tenant
    AND ss.staff_membership_id=input_staff ORDER BY ss.store_id FOR SHARE;
  PERFORM 1 FROM public.store st WHERE st.tenant_id=input_tenant AND st.status='ACTIVE'
    AND (actor.all_stores OR EXISTS(SELECT 1 FROM public.staff_store_scope ss
      WHERE ss.tenant_id=input_tenant AND ss.staff_membership_id=input_staff AND ss.store_id=st.id))
    ORDER BY st.id FOR SHARE;
  SELECT COALESCE(array_agg(st.id ORDER BY st.id),'{}'::uuid[]) INTO stores FROM public.store st
    WHERE st.tenant_id=input_tenant AND st.status='ACTIVE' AND (actor.all_stores OR EXISTS(
      SELECT 1 FROM public.staff_store_scope ss WHERE ss.tenant_id=input_tenant
      AND ss.staff_membership_id=input_staff AND ss.store_id=st.id));
  IF NOT actor.all_stores AND cardinality(stores)=0
  THEN RAISE EXCEPTION 'CRM store denied.' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('role',actor.role,'allStores',actor.all_stores,'storeIds',stores);
END $$;
REVOKE ALL ON FUNCTION fideleo_crm_actor(uuid,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_crm_actor(uuid,uuid) TO fideleo_app;

CREATE FUNCTION fideleo_crm_audit(input_tenant uuid,input_staff uuid,input_kind text,input_member uuid,
  input_export uuid,input_count integer,input_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor jsonb;
BEGIN
  actor:=public.fideleo_crm_actor(input_tenant,input_staff);
  IF input_kind NOT IN ('CRM_LIST','CRM_PROFILE','CRM_TIMELINE','CRM_NOTES','SEGMENT_PREVIEW','EXPORT_DOWNLOADED')
    OR (input_kind<>'EXPORT_DOWNLOADED' AND NOT (actor->>'allStores')::boolean)
    OR (input_kind='EXPORT_DOWNLOADED' AND NOT EXISTS(SELECT 1 FROM public.crm_export_job j
      WHERE j.tenant_id=input_tenant AND j.id=input_export AND j.requested_by=input_staff
        AND j.status='READY' AND j.expires_at>clock_timestamp() AND j.scope=actor))
  THEN RAISE EXCEPTION 'CRM audit denied.' USING ERRCODE='42501'; END IF;
  INSERT INTO public.crm_access_audit VALUES(gen_random_uuid(),input_tenant,input_staff,input_kind,
    input_member,input_export,input_count,input_request,clock_timestamp());
END $$;
REVOKE ALL ON FUNCTION fideleo_crm_audit(uuid,uuid,text,uuid,uuid,integer,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_crm_audit(uuid,uuid,text,uuid,uuid,integer,uuid) TO fideleo_app;

CREATE FUNCTION fideleo_crm_note_metadata() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO public.crm_access_audit VALUES(gen_random_uuid(),NEW.tenant_id,NEW.staff_membership_id,
    CASE WHEN NEW.revision=1 THEN 'NOTE_CREATED' ELSE 'NOTE_UPDATED' END,NEW.membership_id,NULL,1,
    NEW.request_id,NEW.occurred_at);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION fideleo_crm_note_metadata() FROM PUBLIC,fideleo_app,fideleo_worker;
CREATE TRIGGER crm_note_metadata AFTER INSERT ON customer_note_audit
  FOR EACH ROW EXECUTE FUNCTION fideleo_crm_note_metadata();

CREATE FUNCTION fideleo_create_crm_export(input_tenant uuid,input_staff uuid,input_key uuid,
  input_member uuid,input_segment uuid,input_version integer,input_ttl integer,input_max integer,input_request uuid)
RETURNS crm_export_job LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor jsonb; result public.crm_export_job; source public.segment; stamp timestamptz:=clock_timestamp();
BEGIN
  actor:=public.fideleo_crm_actor(input_tenant,input_staff);
  IF input_key IS NULL OR input_ttl IS NULL OR input_ttl NOT BETWEEN 60 AND 86400
    OR input_max IS NULL OR input_max NOT BETWEEN 1 AND 10000
    OR (input_member IS NULL)=(input_segment IS NULL)
  THEN RAISE EXCEPTION 'Invalid export.' USING ERRCODE='P4801'; END IF;
  -- Same actor/key is serialized even before the first row exists.
  PERFORM pg_advisory_xact_lock(hashtextextended(input_tenant::text||input_staff::text||input_key::text,48));
  SELECT * INTO result FROM public.crm_export_job WHERE tenant_id=input_tenant
    AND requested_by=input_staff AND idempotency_key=input_key;
  IF FOUND THEN
    IF result.scope IS DISTINCT FROM actor
    THEN RAISE EXCEPTION 'Export access changed.' USING ERRCODE='42501'; END IF;
    IF result.membership_id IS DISTINCT FROM input_member OR result.segment_id IS DISTINCT FROM input_segment
      OR result.segment_version IS DISTINCT FROM input_version
    THEN RAISE EXCEPTION 'Export key conflict.' USING ERRCODE='P4803'; END IF;
    RETURN result;
  END IF;
  IF input_member IS NOT NULL THEN
    IF input_version IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.membership
      WHERE tenant_id=input_tenant AND id=input_member)
    THEN RAISE EXCEPTION 'Export source absent.' USING ERRCODE='P4802'; END IF;
  ELSE
    SELECT * INTO source FROM public.segment WHERE tenant_id=input_tenant AND id=input_segment FOR SHARE;
    IF NOT FOUND OR NOT public.fideleo_segment_visible(input_tenant,input_staff,source.definition)
    THEN RAISE EXCEPTION 'Export source absent.' USING ERRCODE='P4802'; END IF;
    IF input_version IS NULL OR source.version<>input_version
    THEN RAISE EXCEPTION 'Export source changed.' USING ERRCODE='P4804'; END IF;
  END IF;
  INSERT INTO public.crm_export_job(id,tenant_id,requested_by,idempotency_key,membership_id,segment_id,
    segment_version,definition,scope,max_rows,created_at,expires_at)
  VALUES(gen_random_uuid(),input_tenant,input_staff,input_key,input_member,input_segment,input_version,
    source.definition,actor,input_max,stamp,stamp+input_ttl*interval '1 second') RETURNING * INTO result;
  INSERT INTO public.crm_access_audit VALUES(gen_random_uuid(),input_tenant,input_staff,'EXPORT_REQUESTED',
    input_member,result.id,NULL,input_request,stamp);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION fideleo_create_crm_export(uuid,uuid,uuid,uuid,uuid,integer,integer,integer,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_create_crm_export(uuid,uuid,uuid,uuid,uuid,integer,integer,integer,uuid) TO fideleo_app;

-- Cross-tenant worker gets opaque routing metadata only; no file/body/email access.
CREATE FUNCTION fideleo_claim_crm_exports(input_limit integer)
RETURNS TABLE(id uuid,tenant_id uuid,requested_by uuid,lease_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 100
  THEN RAISE EXCEPTION 'Invalid batch.' USING ERRCODE='P4801'; END IF;
  RETURN QUERY WITH picked AS (
    SELECT j.id FROM public.crm_export_job j WHERE j.expires_at>clock_timestamp()
      AND (j.status='QUEUED' OR (j.status='PROCESSING' AND j.lease_until<=clock_timestamp()))
    ORDER BY j.created_at,j.id LIMIT input_limit FOR UPDATE SKIP LOCKED
  ) UPDATE public.crm_export_job j SET status='PROCESSING',lease_id=gen_random_uuid(),
      lease_until=clock_timestamp()+interval '30 seconds'
    FROM picked WHERE j.id=picked.id RETURNING j.id,j.tenant_id,j.requested_by,j.lease_id;
END $$;
REVOKE ALL ON FUNCTION fideleo_claim_crm_exports(integer) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_claim_crm_exports(integer) TO fideleo_worker;

CREATE FUNCTION fideleo_finish_crm_export(input_tenant uuid,input_id uuid,input_lease uuid,
  input_count integer,input_failure text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.crm_export_job; stamp timestamptz:=clock_timestamp();
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'CRM scope denied.' USING ERRCODE='42501'; END IF;
  UPDATE public.crm_export_job SET status=CASE WHEN input_failure IS NULL THEN 'READY' ELSE 'FAILED' END,
    prepared_at=stamp,prepared_count=input_count,failure_code=input_failure,lease_id=NULL,lease_until=NULL
    WHERE tenant_id=input_tenant AND id=input_id AND status='PROCESSING' AND lease_id=input_lease
      AND lease_until>stamp AND expires_at>stamp RETURNING * INTO result;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.crm_access_audit VALUES(gen_random_uuid(),input_tenant,result.requested_by,
    CASE WHEN input_failure IS NULL THEN 'EXPORT_PREPARED' ELSE 'EXPORT_FAILED' END,
    result.membership_id,result.id,input_count,gen_random_uuid(),stamp);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION fideleo_finish_crm_export(uuid,uuid,uuid,integer,text) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_finish_crm_export(uuid,uuid,uuid,integer,text) TO fideleo_worker;

CREATE FUNCTION fideleo_read_crm_audit(input_tenant uuid,input_staff uuid,input_kind text,
  input_before timestamptz,input_before_id uuid,input_limit integer)
RETURNS SETOF crm_access_audit LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor jsonb;
BEGIN
  actor:=public.fideleo_crm_actor(input_tenant,input_staff);
  IF actor->>'role'<>'OWNER' THEN RAISE EXCEPTION 'Audit role denied.' USING ERRCODE='42501'; END IF;
  IF input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 51
  THEN RAISE EXCEPTION 'Invalid page.' USING ERRCODE='P4801'; END IF;
  RETURN QUERY SELECT a.* FROM public.crm_access_audit a WHERE a.tenant_id=input_tenant
    AND (input_kind IS NULL OR a.kind=input_kind)
    AND (input_before IS NULL OR (a.occurred_at,a.id)<(input_before,input_before_id))
    ORDER BY a.occurred_at DESC,a.id DESC LIMIT input_limit;
END $$;
REVOKE ALL ON FUNCTION fideleo_read_crm_audit(uuid,uuid,text,timestamptz,uuid,integer) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_read_crm_audit(uuid,uuid,text,timestamptz,uuid,integer) TO fideleo_app;
