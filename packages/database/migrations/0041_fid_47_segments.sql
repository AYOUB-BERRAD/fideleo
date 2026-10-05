-- FID-47. Independent of local fixes 0039/0040; existing migrations stay immutable.
CREATE TABLE segment (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80 AND name=btrim(name)),
  version integer NOT NULL CHECK(version>0), definition jsonb NOT NULL,
  created_by uuid NOT NULL, updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,name),
  FOREIGN KEY(tenant_id,created_by) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,updated_by) REFERENCES staff_membership(tenant_id,id),
  CHECK (jsonb_typeof(definition)='object' AND octet_length(definition::text)<=8192)
);
CREATE TABLE segment_revision (
  tenant_id uuid NOT NULL, segment_id uuid NOT NULL, version integer NOT NULL,
  name text NOT NULL, definition jsonb NOT NULL, staff_membership_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL, PRIMARY KEY(tenant_id,segment_id,version),
  FOREIGN KEY(tenant_id,segment_id) REFERENCES segment(tenant_id,id),
  FOREIGN KEY(tenant_id,staff_membership_id) REFERENCES staff_membership(tenant_id,id)
);
ALTER TABLE segment ENABLE ROW LEVEL SECURITY;
ALTER TABLE segment FORCE ROW LEVEL SECURITY;
ALTER TABLE segment_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE segment_revision FORCE ROW LEVEL SECURITY;
CREATE POLICY segment_tenant ON segment USING
  (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY segment_revision_tenant ON segment_revision USING
  (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
REVOKE ALL ON segment,segment_revision FROM PUBLIC,fideleo_app,fideleo_worker;
GRANT SELECT ON segment TO fideleo_app;
CREATE INDEX segment_tenant_created ON segment(tenant_id,created_at,id);

-- Same canonical read basis for the existing tier reader and segmentation. No materialization.
CREATE FUNCTION fideleo_read_tier_basis(input_tenant uuid,input_member uuid,input_as_of timestamptz)
RETURNS TABLE(program_id uuid,program_version_id uuid,qualifying_units bigint,tier_definition_id uuid)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid scope.' USING ERRCODE='42501'; END IF;
  IF input_as_of IS NULL OR NOT isfinite(input_as_of)
  THEN RAISE EXCEPTION 'Invalid instant.' USING ERRCODE='P4201'; END IF;
  RETURN QUERY WITH selected AS (
    SELECT v.program_id,v.id FROM public.program_version v JOIN public.loyalty_program p
      ON p.tenant_id=v.tenant_id AND p.id=v.program_id
    WHERE v.tenant_id=input_tenant AND p.status='ACTIVE' AND v.status IN ('PUBLISHED','RETIRED')
      AND v.published_at<=input_as_of AND v.effective_from<=input_as_of
      AND (v.retired_at IS NULL OR input_as_of<v.retired_at)
    ORDER BY v.published_at DESC,v.effective_from DESC,v.version DESC,v.id LIMIT 1
  ), units AS (
    SELECT s.program_id,s.id,COALESCE((
      SELECT sum(GREATEST(a.earned_quantity-COALESCE(r.quantity,0),0))
      FROM public.activity a JOIN public.program_version source
        ON source.tenant_id=a.tenant_id AND source.id=a.program_version_id
      LEFT JOIN LATERAL (SELECT sum(x.quantity) AS quantity FROM public.activity_reversal x
        WHERE x.tenant_id=a.tenant_id AND x.activity_id=a.id AND x.occurred_at<=input_as_of) r ON true
      WHERE a.tenant_id=input_tenant AND a.membership_id=input_member AND source.program_id=s.program_id
        AND a.status='ACCEPTED' AND a.occurred_at>=input_as_of-interval '365 days' AND a.occurred_at<=input_as_of
    ),0)::bigint AS quantity FROM selected s
    WHERE EXISTS(SELECT 1 FROM public.membership m WHERE m.tenant_id=input_tenant AND m.id=input_member)
  ) SELECT u.program_id,u.id,u.quantity,(SELECT d.id FROM public.tier_definition d
      WHERE d.tenant_id=input_tenant AND d.program_version_id=u.id AND d.threshold<=u.quantity
      ORDER BY d.rank DESC,d.id LIMIT 1) FROM units u;
END $$;
REVOKE ALL ON FUNCTION fideleo_read_tier_basis(uuid,uuid,timestamptz) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_read_tier_basis(uuid,uuid,timestamptz) TO fideleo_app;

CREATE FUNCTION fideleo_segment_access(input_tenant uuid,input_staff uuid,input_stores uuid[],input_crm boolean)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor public.staff_membership%ROWTYPE;
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR public.fideleo_current_customer_id() IS NOT NULL OR input_crm IS NULL
  THEN RAISE EXCEPTION 'Invalid segment scope.' USING ERRCODE='42501'; END IF;
  SELECT s.* INTO actor FROM public.staff_membership s
    JOIN public.staff_user u ON u.id=s.staff_user_id JOIN public.tenant t ON t.id=s.tenant_id
    WHERE s.tenant_id=input_tenant AND s.id=input_staff AND s.status='ACTIVE'
      AND u.status='ACTIVE' AND t.status='ACTIVE' AND s.role IN ('OWNER','MANAGER','MARKETING');
  IF NOT FOUND OR (input_stores IS NULL AND NOT actor.all_stores)
    OR (input_crm AND NOT (actor.role IN ('OWNER','MANAGER') AND actor.all_stores))
  THEN RAISE EXCEPTION 'Segment access denied.' USING ERRCODE='42501'; END IF;
  IF input_stores IS NOT NULL THEN
    IF cardinality(input_stores) NOT BETWEEN 1 AND 50
      OR cardinality(input_stores)<>(SELECT count(DISTINCT x) FROM unnest(input_stores) x)
      OR EXISTS(SELECT 1 FROM unnest(input_stores) requested(id)
        WHERE NOT EXISTS(SELECT 1 FROM public.store st WHERE st.tenant_id=input_tenant
          AND st.id=requested.id AND st.status='ACTIVE'
          AND (actor.all_stores OR EXISTS(SELECT 1 FROM public.staff_store_scope ss
            WHERE ss.tenant_id=input_tenant AND ss.staff_membership_id=input_staff AND ss.store_id=st.id))))
    THEN RAISE EXCEPTION 'Segment store denied.' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN CASE WHEN actor.role='MARKETING' THEN 'AGGREGATE'
    WHEN actor.all_stores THEN 'CRM' ELSE 'MINIMAL' END;
END $$;
REVOKE ALL ON FUNCTION fideleo_segment_access(uuid,uuid,uuid[],boolean) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_segment_access(uuid,uuid,uuid[],boolean) TO fideleo_app;

CREATE FUNCTION fideleo_segment_visible(input_tenant uuid,input_staff uuid,input_definition jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM public.fideleo_segment_access(input_tenant,input_staff,
    CASE WHEN input_definition->'storeIds'='null'::jsonb THEN NULL ELSE
      ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(input_definition->'storeIds') x) END,
    EXISTS(SELECT 1 FROM jsonb_array_elements(input_definition->'rules') r WHERE r->>'field' IN ('tier','consent')));
  RETURN true;
EXCEPTION WHEN insufficient_privilege THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION fideleo_segment_visible(uuid,uuid,jsonb) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_segment_visible(uuid,uuid,jsonb) TO fideleo_app;

CREATE FUNCTION fideleo_save_segment(input_tenant uuid,input_staff uuid,input_id uuid,input_name text,
  input_expected integer,input_definition jsonb)
RETURNS SETOF segment LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_row public.segment; next_row public.segment; stamp timestamptz:=clock_timestamp();
BEGIN
  -- Lock the authority rows while persisting this configuration and its immutable revision.
  PERFORM 1 FROM public.staff_membership s JOIN public.staff_user u ON u.id=s.staff_user_id
    JOIN public.tenant t ON t.id=s.tenant_id WHERE s.id=input_staff AND s.tenant_id=input_tenant
    FOR SHARE OF s,u,t;
  PERFORM 1 FROM public.staff_store_scope ss WHERE ss.staff_membership_id=input_staff AND ss.tenant_id=input_tenant FOR SHARE;
  PERFORM 1 FROM public.store st WHERE st.tenant_id=input_tenant AND st.id IN
    (SELECT x::uuid FROM jsonb_array_elements_text(CASE WHEN input_definition->'storeIds'='null'::jsonb THEN '[]'::jsonb ELSE input_definition->'storeIds' END) x) FOR SHARE;
  IF input_definition IS NULL OR input_definition->>'version' IS DISTINCT FROM '1'
    OR jsonb_typeof(input_definition->'rules') IS DISTINCT FROM 'array'
    OR jsonb_array_length(input_definition->'rules')>6
    OR (input_definition-'version'-'rules'-'storeIds')<>'{}'::jsonb
    OR NOT input_definition ? 'storeIds'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(input_definition->'rules') r
      WHERE r->>'field' IS NULL OR r->>'field' NOT IN ('status','joinedAt','recency','frequency','tier','consent'))
    OR input_name IS NULL OR char_length(input_name) NOT BETWEEN 1 AND 80 OR input_name<>btrim(input_name)
    OR input_name ~ '[[:cntrl:]]' OR input_expected IS NULL OR input_expected<0
  THEN RAISE EXCEPTION 'Invalid segment.' USING ERRCODE='P4701'; END IF;
  IF NOT public.fideleo_segment_visible(input_tenant,input_staff,input_definition)
  THEN RAISE EXCEPTION 'Segment access denied.' USING ERRCODE='42501'; END IF;
  IF input_expected=0 THEN
    INSERT INTO public.segment VALUES(input_id,input_tenant,input_name,1,input_definition,
      input_staff,input_staff,stamp,stamp) RETURNING * INTO next_row;
  ELSE
    SELECT * INTO current_row FROM public.segment WHERE tenant_id=input_tenant AND id=input_id FOR UPDATE;
    IF NOT FOUND OR NOT public.fideleo_segment_visible(input_tenant,input_staff,current_row.definition)
    THEN RAISE EXCEPTION 'Segment absent.' USING ERRCODE='P4702'; END IF;
    IF current_row.version<>input_expected OR current_row.version=2147483647
    THEN RAISE EXCEPTION 'Segment changed.' USING ERRCODE='P4703'; END IF;
    UPDATE public.segment SET name=input_name,version=version+1,definition=input_definition,
      updated_by=input_staff,updated_at=stamp WHERE id=input_id RETURNING * INTO next_row;
  END IF;
  INSERT INTO public.segment_revision VALUES(input_tenant,input_id,next_row.version,input_name,input_definition,input_staff,stamp);
  RETURN NEXT next_row;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'Segment conflict.' USING ERRCODE='P4704';
END $$;
REVOKE ALL ON FUNCTION fideleo_save_segment(uuid,uuid,uuid,text,integer,jsonb) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_save_segment(uuid,uuid,uuid,text,integer,jsonb) TO fideleo_app;

CREATE FUNCTION fideleo_segment_context(input_tenant uuid,input_staff uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor public.staff_membership%ROWTYPE; stores jsonb; access text;
BEGIN
  IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id() OR public.fideleo_current_customer_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid segment scope.' USING ERRCODE='42501'; END IF;
  SELECT s.* INTO actor FROM public.staff_membership s JOIN public.staff_user u ON u.id=s.staff_user_id
    JOIN public.tenant t ON t.id=s.tenant_id WHERE s.tenant_id=input_tenant AND s.id=input_staff
    AND s.status='ACTIVE' AND u.status='ACTIVE' AND t.status='ACTIVE' AND s.role IN ('OWNER','MANAGER','MARKETING');
  IF NOT FOUND THEN RAISE EXCEPTION 'Segment access denied.' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',st.id,'name',st.name) ORDER BY st.name,st.id),'[]'::jsonb)
    INTO stores FROM public.store st WHERE st.tenant_id=input_tenant AND st.status='ACTIVE'
    AND (actor.all_stores OR EXISTS(SELECT 1 FROM public.staff_store_scope ss WHERE ss.tenant_id=input_tenant
      AND ss.staff_membership_id=input_staff AND ss.store_id=st.id));
  access:=CASE WHEN actor.role='MARKETING' THEN 'AGGREGATE' WHEN actor.all_stores THEN 'CRM' ELSE 'MINIMAL' END;
  RETURN jsonb_build_object('access',access,'allStores',actor.all_stores,'stores',stores,'canFilterTenantFacts',access='CRM');
END $$;
REVOKE ALL ON FUNCTION fideleo_segment_context(uuid,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_segment_context(uuid,uuid) TO fideleo_app;
