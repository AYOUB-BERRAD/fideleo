-- FID-49 internal preparation only. No provider, external delivery, quota or quiet-hour policy.
CREATE TABLE campaign (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id), created_by uuid NOT NULL,
  name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 80),
  revision integer NOT NULL CHECK(revision>0), version integer NOT NULL CHECK(version>0),
  status text NOT NULL CHECK(status IN ('DRAFT','APPROVED','SCHEDULED','PREPARED','PAUSED')),
  segment_id uuid NOT NULL, segment_version integer NOT NULL, definition jsonb NOT NULL,
  content jsonb NOT NULL, scheduled_at timestamptz, approved_by uuid, approval_scope jsonb,
  approved_at timestamptz, scheduled_by uuid, scheduling_scope jsonb,
  audience_as_of timestamptz, audience_count integer CHECK(audience_count BETWEEN 0 AND 1000),
  prepared_at timestamptz, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  UNIQUE(tenant_id,id), FOREIGN KEY(tenant_id,created_by) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,approved_by) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,scheduled_by) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,segment_id,segment_version) REFERENCES segment_revision(tenant_id,segment_id,version),
  CHECK(fideleo_segment_definition_valid(definition)),
  CHECK(jsonb_typeof(content)='object' AND content ?& ARRAY['subject','body']
    AND content-'subject'-'body'='{}'::jsonb AND jsonb_typeof(content->'subject')='string'
    AND jsonb_typeof(content->'body')='string' AND char_length(content->>'subject') BETWEEN 1 AND 160
    AND char_length(content->>'body') BETWEEN 1 AND 10000),
  CHECK(scheduled_at IS NULL OR (isfinite(scheduled_at) AND scheduled_at>='0001-01-01'::timestamptz AND scheduled_at<'10000-01-01'::timestamptz)),
  CHECK((status IN ('DRAFT','PAUSED') AND approved_by IS NULL AND approved_at IS NULL)
    OR (status IN ('APPROVED','SCHEDULED','PREPARED') AND approved_by IS NOT NULL AND approved_at IS NOT NULL
      AND approval_scope IS NOT NULL AND audience_as_of IS NOT NULL AND scheduled_at IS NOT NULL)),
  CHECK(status NOT IN ('SCHEDULED','PREPARED') OR (scheduled_by IS NOT NULL AND scheduling_scope IS NOT NULL)),
  CHECK((status='PREPARED')=(prepared_at IS NOT NULL))
);
CREATE INDEX campaign_due ON campaign(scheduled_at,id) WHERE status='SCHEDULED';
CREATE INDEX campaign_page ON campaign(tenant_id,id);
CREATE TABLE campaign_version (
  tenant_id uuid NOT NULL, campaign_id uuid NOT NULL, version integer NOT NULL,
  name text NOT NULL, content jsonb NOT NULL, definition jsonb NOT NULL,
  segment_id uuid NOT NULL, segment_version integer NOT NULL, scheduled_at timestamptz,
  created_by uuid NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY(tenant_id,campaign_id,version),
  FOREIGN KEY(tenant_id,campaign_id) REFERENCES campaign(tenant_id,id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES staff_membership(tenant_id,id)
);
CREATE TABLE campaign_recipient (
  tenant_id uuid NOT NULL, campaign_id uuid NOT NULL, version integer NOT NULL, membership_id uuid NOT NULL,
  selected_at timestamptz NOT NULL, status text NOT NULL CHECK(status IN ('FROZEN','PREPARED','EXCLUDED')),
  PRIMARY KEY(tenant_id,campaign_id,version,membership_id),
  FOREIGN KEY(tenant_id,campaign_id,version) REFERENCES campaign_version(tenant_id,campaign_id,version),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES membership(tenant_id,id)
);
CREATE INDEX campaign_recipient_member ON campaign_recipient(tenant_id,membership_id);
CREATE TABLE campaign_audit (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL, campaign_id uuid NOT NULL, version integer NOT NULL,
  revision integer NOT NULL, staff_membership_id uuid NOT NULL, kind text NOT NULL
    CHECK(kind IN ('CREATED','EDITED','APPROVED','SCHEDULED','PREPARED','PAUSED')),
  occurred_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,campaign_id) REFERENCES campaign(tenant_id,id),
  FOREIGN KEY(tenant_id,staff_membership_id) REFERENCES staff_membership(tenant_id,id)
);
ALTER TABLE campaign ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_version FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_recipient ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_recipient FORCE ROW LEVEL SECURITY;
ALTER TABLE campaign_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY campaign_tenant ON campaign USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY campaign_version_tenant ON campaign_version USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY campaign_recipient_tenant ON campaign_recipient USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY campaign_audit_tenant ON campaign_audit USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
REVOKE ALL ON campaign,campaign_version,campaign_recipient,campaign_audit FROM PUBLIC,fideleo_app,fideleo_worker;
CREATE TRIGGER campaign_version_immutable BEFORE UPDATE OR DELETE ON campaign_version FOR EACH ROW EXECUTE FUNCTION fideleo_customer_note_audit_immutable();
CREATE TRIGGER campaign_audit_immutable BEFORE UPDATE OR DELETE ON campaign_audit FOR EACH ROW EXECUTE FUNCTION fideleo_customer_note_audit_immutable();

CREATE FUNCTION fideleo_campaign_actor(t uuid,s uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor public.staff_membership; stores uuid[];
BEGIN
  IF t IS DISTINCT FROM public.fideleo_current_tenant_id() OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Campaign denied.' USING ERRCODE='42501'; END IF;
  SELECT m.* INTO actor FROM public.staff_membership m JOIN public.staff_user u ON u.id=m.staff_user_id
    JOIN public.tenant tenant ON tenant.id=m.tenant_id WHERE m.tenant_id=t AND m.id=s
    AND m.status='ACTIVE' AND u.status='ACTIVE' AND tenant.status='ACTIVE' AND m.role IN ('OWNER','MARKETING')
    FOR SHARE OF m,u,tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Campaign denied.' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.staff_store_scope WHERE tenant_id=t AND staff_membership_id=s ORDER BY store_id FOR SHARE;
  PERFORM 1 FROM public.store st WHERE st.tenant_id=t AND st.status='ACTIVE' AND (actor.all_stores OR EXISTS(
    SELECT 1 FROM public.staff_store_scope scope WHERE scope.tenant_id=t AND scope.staff_membership_id=s AND scope.store_id=st.id)) ORDER BY st.id FOR SHARE;
  SELECT COALESCE(array_agg(st.id ORDER BY st.id),'{}'::uuid[]) INTO stores FROM public.store st
    WHERE st.tenant_id=t AND st.status='ACTIVE' AND (actor.all_stores OR EXISTS(SELECT 1 FROM public.staff_store_scope scope
      WHERE scope.tenant_id=t AND scope.staff_membership_id=s AND scope.store_id=st.id));
  IF NOT actor.all_stores AND cardinality(stores)=0 THEN RAISE EXCEPTION 'Campaign denied.' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('role',actor.role,'allStores',actor.all_stores,'storeIds',stores);
END $$;
REVOKE ALL ON FUNCTION fideleo_campaign_actor(uuid,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_campaign_actor(uuid,uuid) TO fideleo_app;

CREATE FUNCTION fideleo_campaign_read(t uuid,s uuid,c uuid,a uuid,n integer) RETURNS SETOF campaign
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM public.fideleo_campaign_actor(t,s);
  IF n IS NULL OR n NOT BETWEEN 1 AND 51 THEN RAISE EXCEPTION 'Invalid page.' USING ERRCODE='P4901'; END IF;
  RETURN QUERY SELECT x.* FROM public.campaign x WHERE x.tenant_id=t AND (c IS NULL OR x.id=c)
    AND (a IS NULL OR x.id>a) AND public.fideleo_segment_visible(t,s,x.definition) ORDER BY x.id LIMIT n;
END $$;
REVOKE ALL ON FUNCTION fideleo_campaign_read(uuid,uuid,uuid,uuid,integer) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_campaign_read(uuid,uuid,uuid,uuid,integer) TO fideleo_app;

CREATE FUNCTION fideleo_campaign_lock(t uuid,s uuid,c uuid,expected integer) RETURNS campaign
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.campaign;
BEGIN
  PERFORM public.fideleo_campaign_actor(t,s);
  SELECT * INTO result FROM public.campaign WHERE tenant_id=t AND id=c FOR UPDATE;
  IF NOT FOUND OR NOT public.fideleo_segment_visible(t,s,result.definition)
  THEN RAISE EXCEPTION 'Campaign absent.' USING ERRCODE='P4902'; END IF;
  IF expected IS NULL OR result.revision<>expected OR result.revision=2147483647 OR result.version=2147483647
  THEN RAISE EXCEPTION 'Campaign changed.' USING ERRCODE='P4903'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION fideleo_campaign_lock(uuid,uuid,uuid,integer) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_campaign_lock(uuid,uuid,uuid,integer) TO fideleo_app;

CREATE FUNCTION fideleo_campaign_record(x campaign,s uuid,k text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO public.campaign_audit VALUES(gen_random_uuid(),x.tenant_id,x.id,x.version,x.revision,s,k,clock_timestamp());
$$;
REVOKE ALL ON FUNCTION fideleo_campaign_record(campaign,uuid,text) FROM PUBLIC,fideleo_app,fideleo_worker;

CREATE FUNCTION fideleo_save_campaign(t uuid,s uuid,c uuid,expected integer,input_name text,
  input_segment uuid,input_segment_version integer,input_content jsonb,input_scheduled timestamptz) RETURNS campaign
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.campaign; source public.segment; stamp timestamptz:=clock_timestamp();
BEGIN
  PERFORM public.fideleo_campaign_actor(t,s);
  IF input_name IS NULL OR input_name<>btrim(input_name) OR char_length(input_name) NOT BETWEEN 1 AND 80
    OR input_name ~ '[[:cntrl:]]' OR expected IS NULL OR expected<0 OR input_content IS NULL
  THEN RAISE EXCEPTION 'Invalid campaign.' USING ERRCODE='P4901'; END IF;
  IF expected=0 THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(t::text||c::text,49));
    SELECT * INTO result FROM public.campaign WHERE tenant_id=t AND id=c;
    IF FOUND THEN
      IF result.created_by=s AND result.version=1 AND result.name=input_name AND result.segment_id=input_segment
        AND result.segment_version=input_segment_version AND result.content=input_content
        AND result.scheduled_at IS NOT DISTINCT FROM input_scheduled AND public.fideleo_segment_visible(t,s,result.definition)
      THEN RETURN result; END IF;
      RAISE EXCEPTION 'Campaign key conflict.' USING ERRCODE='P4905';
    END IF;
  ELSE result:=public.fideleo_campaign_lock(t,s,c,expected); END IF;
  SELECT * INTO source FROM public.segment WHERE tenant_id=t AND id=input_segment FOR SHARE;
  IF NOT FOUND OR NOT public.fideleo_segment_visible(t,s,source.definition)
  THEN RAISE EXCEPTION 'Segment absent.' USING ERRCODE='P4902'; END IF;
  IF input_segment_version IS NULL OR source.version<>input_segment_version
  THEN RAISE EXCEPTION 'Segment changed.' USING ERRCODE='P4904'; END IF;
  IF expected=0 THEN
    INSERT INTO public.campaign(id,tenant_id,created_by,name,revision,version,status,segment_id,segment_version,
      definition,content,scheduled_at,created_at,updated_at)
    VALUES(c,t,s,input_name,1,1,'DRAFT',source.id,source.version,source.definition,input_content,input_scheduled,stamp,stamp)
    RETURNING * INTO result;
  ELSE
    DELETE FROM public.campaign_recipient WHERE tenant_id=t AND campaign_id=c;
    UPDATE public.campaign SET name=input_name,revision=revision+1,version=version+1,status='DRAFT',
      segment_id=source.id,segment_version=source.version,definition=source.definition,content=input_content,
      scheduled_at=input_scheduled,approved_by=NULL,approved_at=NULL,approval_scope=NULL,scheduled_by=NULL,
      scheduling_scope=NULL,audience_as_of=NULL,audience_count=NULL,prepared_at=NULL,updated_at=stamp
      WHERE tenant_id=t AND id=c RETURNING * INTO result;
  END IF;
  INSERT INTO public.campaign_version VALUES(t,c,result.version,input_name,input_content,source.definition,
    source.id,source.version,input_scheduled,s,stamp);
  PERFORM public.fideleo_campaign_record(result,s,CASE WHEN expected=0 THEN 'CREATED' ELSE 'EDITED' END);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION fideleo_save_campaign(uuid,uuid,uuid,integer,text,uuid,integer,jsonb,timestamptz) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_save_campaign(uuid,uuid,uuid,integer,text,uuid,integer,jsonb,timestamptz) TO fideleo_app;

CREATE FUNCTION fideleo_approve_campaign(t uuid,s uuid,c uuid,expected integer,ids uuid[],candidate_count integer,as_of timestamptz) RETURNS campaign
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.campaign; actor jsonb; stamp timestamptz:=clock_timestamp();
BEGIN
  actor:=public.fideleo_campaign_actor(t,s);
  result:=public.fideleo_campaign_lock(t,s,c,expected);
  IF result.status NOT IN ('DRAFT','PAUSED') OR result.scheduled_at IS NULL
    OR result.scheduled_at<=stamp OR result.scheduled_at>stamp+interval '366 days'
  THEN RAISE EXCEPTION 'Approval state invalid.' USING ERRCODE='P4905'; END IF;
  PERFORM 1 FROM public.segment WHERE tenant_id=t AND id=result.segment_id AND version=result.segment_version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Segment changed.' USING ERRCODE='P4904'; END IF;
  IF ids IS NULL OR candidate_count IS NULL OR candidate_count NOT BETWEEN 0 AND 1000
    OR cardinality(ids)>candidate_count OR cardinality(ids)<>(SELECT count(DISTINCT x) FROM unnest(ids) x)
    OR as_of IS NULL OR NOT isfinite(as_of) OR as_of>stamp OR as_of<stamp-interval '1 minute'
  THEN RAISE EXCEPTION 'Invalid audience.' USING ERRCODE='P4901'; END IF;
  -- Same lifecycle order as FID-25/27. Locks prevent inserting IDs after a closure/erasure commits.
  PERFORM customer.id FROM public.customer customer JOIN public.membership m ON m.customer_id=customer.id
    WHERE m.tenant_id=t AND m.id=ANY(ids) ORDER BY customer.id FOR SHARE OF customer;
  PERFORM m.id FROM public.membership m WHERE m.tenant_id=t AND m.id=ANY(ids) ORDER BY m.id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM unnest(ids) requested(id) WHERE NOT EXISTS(
    SELECT 1 FROM public.membership m JOIN public.customer customer ON customer.id=m.customer_id
      WHERE m.tenant_id=t AND m.id=requested.id AND m.status='ACTIVE' AND customer.status='ACTIVE'
        AND (result.definition->'storeIds'='null'::jsonb OR EXISTS(
          SELECT 1 FROM public.activity a WHERE a.tenant_id=t AND a.membership_id=m.id AND a.status='ACCEPTED'
            AND a.store_id IN (SELECT x::uuid FROM jsonb_array_elements_text(result.definition->'storeIds') x)
            AND a.occurred_at BETWEEN as_of-interval '365 days' AND as_of
            AND a.earned_quantity>COALESCE((SELECT sum(v.quantity) FROM public.activity_reversal v
              WHERE v.tenant_id=t AND v.activity_id=a.id AND v.occurred_at<=as_of),0)))))
  THEN RAISE EXCEPTION 'Audience changed.' USING ERRCODE='P4905'; END IF;
  INSERT INTO public.campaign_recipient SELECT t,c,result.version,id,as_of,'FROZEN' FROM unnest(ids) id;
  UPDATE public.campaign SET revision=revision+1,status='APPROVED',approved_by=s,approval_scope=actor,
    approved_at=stamp,audience_as_of=as_of,audience_count=candidate_count,updated_at=stamp
    WHERE tenant_id=t AND id=c RETURNING * INTO result;
  PERFORM public.fideleo_campaign_record(result,s,'APPROVED');
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION fideleo_approve_campaign(uuid,uuid,uuid,integer,uuid[],integer,timestamptz) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_approve_campaign(uuid,uuid,uuid,integer,uuid[],integer,timestamptz) TO fideleo_app;

CREATE FUNCTION fideleo_campaign_transition(t uuid,s uuid,c uuid,expected integer,action text) RETURNS campaign
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result public.campaign; actor jsonb;
BEGIN
  actor:=public.fideleo_campaign_actor(t,s);
  result:=public.fideleo_campaign_lock(t,s,c,expected);
  IF action='SCHEDULE' THEN
    IF result.status<>'APPROVED' OR result.scheduled_at<=clock_timestamp()
    THEN RAISE EXCEPTION 'Schedule state invalid.' USING ERRCODE='P4905'; END IF;
    UPDATE public.campaign SET status='SCHEDULED',revision=revision+1,scheduled_by=s,scheduling_scope=actor,
      updated_at=clock_timestamp() WHERE tenant_id=t AND id=c RETURNING * INTO result;
    PERFORM public.fideleo_campaign_record(result,s,'SCHEDULED');
  ELSIF action='PAUSE' AND result.status IN ('APPROVED','SCHEDULED','PREPARED') THEN
    DELETE FROM public.campaign_recipient WHERE tenant_id=t AND campaign_id=c;
    UPDATE public.campaign SET status='PAUSED',revision=revision+1,approved_by=NULL,approved_at=NULL,
      approval_scope=NULL,scheduled_by=NULL,scheduling_scope=NULL,prepared_at=NULL,audience_as_of=NULL,
      audience_count=NULL,updated_at=clock_timestamp() WHERE tenant_id=t AND id=c RETURNING * INTO result;
    PERFORM public.fideleo_campaign_record(result,s,'PAUSED');
  ELSE RAISE EXCEPTION 'Campaign state invalid.' USING ERRCODE='P4905'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION fideleo_campaign_transition(uuid,uuid,uuid,integer,text) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_campaign_transition(uuid,uuid,uuid,integer,text) TO fideleo_app;

CREATE FUNCTION fideleo_due_campaigns(stamp timestamptz,n integer) RETURNS TABLE(tenant_id uuid,id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF stamp IS NULL OR NOT isfinite(stamp) OR n IS NULL OR n NOT BETWEEN 1 AND 100
  THEN RAISE EXCEPTION 'Invalid batch.' USING ERRCODE='P4901'; END IF;
  RETURN QUERY SELECT c.tenant_id,c.id FROM public.campaign c WHERE c.status='SCHEDULED' AND c.scheduled_at<=stamp
    ORDER BY c.scheduled_at,c.id LIMIT n;
END $$;
REVOKE ALL ON FUNCTION fideleo_due_campaigns(timestamptz,integer) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_due_campaigns(timestamptz,integer) TO fideleo_worker;

CREATE FUNCTION fideleo_prepare_campaign(t uuid,c uuid,stamp timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE initial public.campaign; result public.campaign; approver jsonb; scheduler jsonb; denied boolean:=false; person uuid;
BEGIN
  IF stamp IS NULL OR NOT isfinite(stamp) OR current_setting('transaction_isolation')<>'read committed'
  THEN RAISE EXCEPTION 'Preparation requires READ COMMITTED.' USING ERRCODE='P4901'; END IF;
  PERFORM set_config('app.tenant_id',t::text,true);
  PERFORM set_config('app.customer_id','',true);
  SELECT * INTO initial FROM public.campaign WHERE tenant_id=t AND id=c AND status='SCHEDULED' AND scheduled_at<=stamp;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Authority before campaign lock, as in API writes. Revalidate the row after locking it.
  BEGIN
    FOR person IN SELECT DISTINCT x FROM unnest(ARRAY[initial.approved_by,initial.scheduled_by]) x ORDER BY x LOOP
      PERFORM public.fideleo_campaign_actor(t,person);
    END LOOP;
    approver:=public.fideleo_campaign_actor(t,initial.approved_by);
    scheduler:=public.fideleo_campaign_actor(t,initial.scheduled_by);
    denied:=approver IS DISTINCT FROM initial.approval_scope OR scheduler IS DISTINCT FROM initial.scheduling_scope
      OR NOT public.fideleo_segment_visible(t,initial.approved_by,initial.definition)
      OR NOT public.fideleo_segment_visible(t,initial.scheduled_by,initial.definition);
  EXCEPTION WHEN insufficient_privilege THEN denied:=true;
  END;
  SELECT * INTO result FROM public.campaign WHERE tenant_id=t AND id=c FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR result.status<>'SCHEDULED' OR result.revision<>initial.revision THEN RETURN false; END IF;
  IF denied THEN
    DELETE FROM public.campaign_recipient WHERE tenant_id=t AND campaign_id=c;
    UPDATE public.campaign SET status='PAUSED',revision=revision+1,approved_by=NULL,approved_at=NULL,approval_scope=NULL,
      scheduled_by=NULL,scheduling_scope=NULL,audience_count=NULL,audience_as_of=NULL,updated_at=clock_timestamp()
      WHERE tenant_id=t AND id=c RETURNING * INTO result;
    PERFORM public.fideleo_campaign_record(result,initial.scheduled_by,'PAUSED');
    RETURN false;
  END IF;
  PERFORM customer.id FROM public.customer customer JOIN public.membership m ON m.customer_id=customer.id
    JOIN public.campaign_recipient r ON r.tenant_id=m.tenant_id AND r.membership_id=m.id
    WHERE r.tenant_id=t AND r.campaign_id=c AND r.version=result.version ORDER BY customer.id FOR SHARE OF customer;
  PERFORM m.id FROM public.membership m JOIN public.campaign_recipient r ON r.tenant_id=m.tenant_id AND r.membership_id=m.id
    WHERE r.tenant_id=t AND r.campaign_id=c AND r.version=result.version ORDER BY m.id FOR UPDATE OF m;
  -- Separate statement after waiting on FID-25 locks: latest committed decision_sequence, no stale RR snapshot.
  UPDATE public.campaign_recipient r SET status=CASE WHEN EXISTS(
    SELECT 1 FROM public.membership m JOIN public.customer customer ON customer.id=m.customer_id
    WHERE m.tenant_id=t AND m.id=r.membership_id AND m.status='ACTIVE' AND customer.status='ACTIVE'
      AND (SELECT d.decision FROM public.consent_decision d WHERE d.tenant_id=t AND d.membership_id=m.id
        AND d.channel='EMAIL' ORDER BY d.decision_sequence DESC LIMIT 1)='GRANTED'
      AND (result.definition->'storeIds'='null'::jsonb OR EXISTS(
        SELECT 1 FROM public.activity a WHERE a.tenant_id=t AND a.membership_id=m.id AND a.status='ACCEPTED'
          AND a.store_id IN (SELECT x::uuid FROM jsonb_array_elements_text(result.definition->'storeIds') x)
          AND a.occurred_at BETWEEN stamp-interval '365 days' AND stamp
          AND a.earned_quantity>COALESCE((SELECT sum(v.quantity) FROM public.activity_reversal v
            WHERE v.tenant_id=t AND v.activity_id=a.id AND v.occurred_at<=stamp),0))))
    THEN 'PREPARED' ELSE 'EXCLUDED' END WHERE r.tenant_id=t AND r.campaign_id=c AND r.version=result.version;
  UPDATE public.campaign SET status='PREPARED',revision=revision+1,prepared_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE tenant_id=t AND id=c RETURNING * INTO result;
  PERFORM public.fideleo_campaign_record(result,initial.scheduled_by,'PREPARED');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION fideleo_prepare_campaign(uuid,uuid,timestamptz) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_prepare_campaign(uuid,uuid,timestamptz) TO fideleo_worker;

-- Retire pseudonymous recipients atomically with lifecycle changes; never rebuild from a saved DSL later.
CREATE FUNCTION fideleo_campaign_retire_recipients() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='customer' AND NEW.status='CLOSED' THEN
    DELETE FROM public.campaign_recipient r USING public.membership m WHERE m.customer_id=NEW.id
      AND r.tenant_id=m.tenant_id AND r.membership_id=m.id;
  ELSIF TG_TABLE_NAME='membership' AND NEW.status<>'ACTIVE' THEN
    DELETE FROM public.campaign_recipient WHERE tenant_id=NEW.tenant_id AND membership_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION fideleo_campaign_retire_recipients() FROM PUBLIC,fideleo_app,fideleo_worker;
CREATE TRIGGER campaign_customer_closed AFTER UPDATE OF status ON customer FOR EACH ROW EXECUTE FUNCTION fideleo_campaign_retire_recipients();
CREATE TRIGGER campaign_membership_inactive AFTER UPDATE OF status ON membership FOR EACH ROW EXECUTE FUNCTION fideleo_campaign_retire_recipients();
