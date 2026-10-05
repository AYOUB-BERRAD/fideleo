-- FID-73: explicit public metadata only; never exposes the Customer directory or CRM.
CREATE TABLE directory_tenant_publication (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id), published boolean NOT NULL,
  version integer NOT NULL CHECK(version>0), updated_at timestamptz NOT NULL
);
CREATE TABLE directory_store_publication (
  store_id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id),
  published boolean NOT NULL, version integer NOT NULL CHECK(version>0),
  category text NOT NULL CHECK(category IN ('FOOD','RETAIL','BEAUTY','SERVICES','OTHER')),
  city text NOT NULL CHECK(char_length(city) BETWEEN 1 AND 80 AND city=btrim(city)),
  address text NOT NULL CHECK(char_length(address) BETWEEN 1 AND 240 AND address=btrim(address)),
  benefits text NOT NULL CHECK(char_length(benefits) BETWEEN 1 AND 500 AND benefits=btrim(benefits)),
  latitude double precision CHECK(latitude BETWEEN -90 AND 90),
  longitude double precision CHECK(longitude BETWEEN -180 AND 180),
  visibility text NOT NULL CHECK(visibility IN ('ALWAYS','OPEN_ONLY')),
  updated_at timestamptz NOT NULL, UNIQUE(tenant_id,store_id),
  FOREIGN KEY(tenant_id,store_id) REFERENCES store(tenant_id,id),
  CHECK((latitude IS NULL)=(longitude IS NULL)),
  CHECK(city !~ '[[:cntrl:]]' AND address !~ '[[:cntrl:]]' AND benefits !~ '[[:cntrl:]]')
);
CREATE TABLE directory_publication_audit (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id), staff_id uuid NOT NULL,
  store_id uuid, published boolean NOT NULL, version integer NOT NULL CHECK(version>0),
  request_id uuid NOT NULL, occurred_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,staff_id) REFERENCES staff_membership(tenant_id,id),
  FOREIGN KEY(tenant_id,store_id) REFERENCES store(tenant_id,id)
);
ALTER TABLE directory_tenant_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_tenant_publication FORCE ROW LEVEL SECURITY;
ALTER TABLE directory_store_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_store_publication FORCE ROW LEVEL SECURITY;
ALTER TABLE directory_publication_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_publication_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY directory_tenant_scope ON directory_tenant_publication USING
 (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY directory_store_scope ON directory_store_publication USING
 (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY directory_audit_scope ON directory_publication_audit USING
 (tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
 WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
REVOKE ALL ON directory_tenant_publication,directory_store_publication,directory_publication_audit FROM PUBLIC,fideleo_app,fideleo_worker;
CREATE INDEX directory_store_city ON directory_store_publication(lower(city),category,store_id) WHERE published;
CREATE FUNCTION fideleo_directory_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Publication audit is immutable.' USING ERRCODE='42501'; END $$;
CREATE TRIGGER directory_audit_immutable BEFORE UPDATE OR DELETE ON directory_publication_audit
 FOR EACH ROW EXECUTE FUNCTION fideleo_directory_audit_immutable();
REVOKE ALL ON FUNCTION fideleo_directory_audit_immutable() FROM PUBLIC,fideleo_app,fideleo_worker;

CREATE FUNCTION fideleo_directory_owner(input_tenant uuid,input_staff uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF input_tenant IS DISTINCT FROM public.fideleo_current_tenant_id()
  OR public.fideleo_current_customer_id() IS NOT NULL
 THEN RAISE EXCEPTION 'Directory access denied.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.staff_membership s JOIN public.staff_user u ON u.id=s.staff_user_id
  JOIN public.tenant t ON t.id=s.tenant_id
  WHERE s.tenant_id=input_tenant AND s.id=input_staff AND s.role='OWNER' AND s.all_stores
   AND s.status='ACTIVE' AND u.status='ACTIVE' AND t.status='ACTIVE' FOR SHARE OF s,u,t;
 IF NOT FOUND THEN RAISE EXCEPTION 'Directory access denied.' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION fideleo_directory_owner(uuid,uuid) FROM PUBLIC,fideleo_app,fideleo_worker;

CREATE FUNCTION fideleo_directory_settings(input_tenant uuid,input_staff uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM public.fideleo_directory_owner(input_tenant,input_staff);
 SELECT jsonb_build_object('published',COALESCE(p.published,false),'version',COALESCE(p.version,0),'stores',
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'status',s.status,
   'version',COALESCE(d.version,0),'publication',CASE WHEN d.store_id IS NULL THEN NULL ELSE
    jsonb_build_object('published',d.published,'category',d.category,'city',d.city,'address',d.address,
     'benefits',d.benefits,'latitude',d.latitude,'longitude',d.longitude,'visibility',d.visibility) END)
   ORDER BY s.name,s.id),'[]'::jsonb) FROM public.store s LEFT JOIN public.directory_store_publication d
    ON d.tenant_id=s.tenant_id AND d.store_id=s.id WHERE s.tenant_id=input_tenant)) INTO result
 FROM public.tenant t LEFT JOIN public.directory_tenant_publication p ON p.tenant_id=t.id WHERE t.id=input_tenant;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION fideleo_directory_settings(uuid,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_directory_settings(uuid,uuid) TO fideleo_app;

CREATE FUNCTION fideleo_save_directory_tenant(input_tenant uuid,input_staff uuid,input_version integer,
 input_published boolean,input_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_version integer;
BEGIN
 PERFORM public.fideleo_directory_owner(input_tenant,input_staff);
 PERFORM pg_advisory_xact_lock(hashtextextended('directory:'||input_tenant::text,0));
 SELECT version INTO current_version FROM public.directory_tenant_publication WHERE tenant_id=input_tenant FOR UPDATE;
 IF input_version IS NULL OR input_version<>COALESCE(current_version,0)
 THEN RAISE EXCEPTION 'Directory version changed.' USING ERRCODE='P7303'; END IF;
 INSERT INTO public.directory_tenant_publication VALUES(input_tenant,input_published,input_version+1,statement_timestamp())
  ON CONFLICT(tenant_id) DO UPDATE SET published=EXCLUDED.published,version=EXCLUDED.version,updated_at=EXCLUDED.updated_at;
 INSERT INTO public.directory_publication_audit VALUES(gen_random_uuid(),input_tenant,input_staff,NULL,
  input_published,input_version+1,input_request,statement_timestamp());
END $$;
REVOKE ALL ON FUNCTION fideleo_save_directory_tenant(uuid,uuid,integer,boolean,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_save_directory_tenant(uuid,uuid,integer,boolean,uuid) TO fideleo_app;

CREATE FUNCTION fideleo_save_directory_store(input_tenant uuid,input_staff uuid,input_store uuid,
 input_version integer,input_details jsonb,input_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_version integer;
BEGIN
 PERFORM public.fideleo_directory_owner(input_tenant,input_staff);
 PERFORM pg_advisory_xact_lock(hashtextextended('directory:'||input_tenant::text,0));
 IF NOT EXISTS(SELECT 1 FROM public.store WHERE tenant_id=input_tenant AND id=input_store)
 THEN RAISE EXCEPTION 'Directory store not found.' USING ERRCODE='P7302'; END IF;
 IF jsonb_typeof(input_details) IS DISTINCT FROM 'object'
  OR NOT input_details ?& ARRAY['published','category','city','address','benefits','latitude','longitude','visibility']
  OR input_details-ARRAY['published','category','city','address','benefits','latitude','longitude','visibility']<>'{}'::jsonb
  OR jsonb_typeof(input_details->'published') IS DISTINCT FROM 'boolean'
  OR EXISTS(SELECT 1 FROM jsonb_each(input_details) x WHERE
   (x.key IN ('category','city','address','benefits','visibility') AND jsonb_typeof(x.value)<>'string')
   OR (x.key IN ('latitude','longitude') AND jsonb_typeof(x.value) NOT IN ('number','null')))
 THEN RAISE EXCEPTION 'Directory configuration invalid.' USING ERRCODE='P7301'; END IF;
 SELECT version INTO current_version FROM public.directory_store_publication WHERE tenant_id=input_tenant AND store_id=input_store FOR UPDATE;
 IF input_version IS NULL OR input_version<>COALESCE(current_version,0)
 THEN RAISE EXCEPTION 'Directory version changed.' USING ERRCODE='P7303'; END IF;
 INSERT INTO public.directory_store_publication VALUES(input_store,input_tenant,(input_details->>'published')::boolean,input_version+1,
  input_details->>'category',input_details->>'city',input_details->>'address',input_details->>'benefits',
  (input_details->>'latitude')::double precision,(input_details->>'longitude')::double precision,
  input_details->>'visibility',statement_timestamp())
 ON CONFLICT(store_id) DO UPDATE SET published=EXCLUDED.published,version=EXCLUDED.version,category=EXCLUDED.category,
  city=EXCLUDED.city,address=EXCLUDED.address,benefits=EXCLUDED.benefits,latitude=EXCLUDED.latitude,
  longitude=EXCLUDED.longitude,visibility=EXCLUDED.visibility,updated_at=EXCLUDED.updated_at;
 INSERT INTO public.directory_publication_audit VALUES(gen_random_uuid(),input_tenant,input_staff,input_store,
  (input_details->>'published')::boolean,input_version+1,input_request,statement_timestamp());
END $$;
REVOKE ALL ON FUNCTION fideleo_save_directory_store(uuid,uuid,uuid,integer,jsonb,uuid) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_save_directory_store(uuid,uuid,uuid,integer,jsonb,uuid) TO fideleo_app;

CREATE FUNCTION fideleo_directory_is_open(input_hours jsonb,input_timezone text,input_at timestamptz)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE local_time timestamp; digits text; offset_minutes integer;
BEGIN
 -- Intl/Node accepts ISO offsets; PostgreSQL text offsets use the opposite POSIX sign.
 IF input_timezone ~ '^[+-][0-9]{2}(:?[0-9]{2})?$' THEN
  digits:=replace(substr(input_timezone,2),':','');
  offset_minutes:=substr(digits,1,2)::integer*60+COALESCE(NULLIF(substr(digits,3,2),'')::integer,0);
  IF left(input_timezone,1)='-' THEN offset_minutes:=-offset_minutes; END IF;
  local_time:=input_at AT TIME ZONE make_interval(mins=>offset_minutes);
 ELSE local_time:=input_at AT TIME ZONE input_timezone;
 END IF;
 RETURN EXISTS(SELECT 1 FROM jsonb_array_elements(input_hours->
  (ARRAY['monday','tuesday','wednesday','thursday','friday','saturday','sunday'])[extract(isodow FROM local_time)::integer]) slot
  WHERE to_char(local_time,'HH24:MI')>=slot->>'opensAt' AND to_char(local_time,'HH24:MI')<slot->>'closesAt');
END $$;
REVOKE ALL ON FUNCTION fideleo_directory_is_open(jsonb,text,timestamptz) FROM PUBLIC,fideleo_app,fideleo_worker;

-- Only this narrow function may read across tenants without a Customer principal.
CREATE FUNCTION fideleo_public_directory(input_query text,input_city text,input_category text,input_tenant uuid,
 input_lat double precision,input_lon double precision,input_radius double precision,input_consent boolean,
 input_after_distance double precision,input_after_id uuid,input_store uuid,input_limit integer)
RETURNS TABLE(payload jsonb,sort_distance double precision,store_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF public.fideleo_current_tenant_id() IS NOT NULL OR public.fideleo_current_customer_id() IS NOT NULL
  OR input_query IS NULL OR char_length(input_query)>120 OR input_city IS NULL OR char_length(input_city)>80
  OR (input_category IS NOT NULL AND input_category NOT IN ('FOOD','RETAIL','BEAUTY','SERVICES','OTHER'))
  OR input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 51
  OR ((input_lat IS NULL)<>(input_lon IS NULL)) OR ((input_lat IS NULL)<>(input_radius IS NULL))
  OR (input_lat IS NOT NULL AND (input_consent IS DISTINCT FROM true OR NOT input_lat BETWEEN -90 AND 90
   OR NOT input_lon BETWEEN -180 AND 180 OR NOT input_radius BETWEEN 1 AND 200))
  OR ((input_after_distance IS NULL)<>(input_after_id IS NULL))
  OR (input_after_distance IS NOT NULL AND NOT input_after_distance BETWEEN 0 AND 21000)
 THEN RAISE EXCEPTION 'Public directory query invalid.' USING ERRCODE='P7301'; END IF;
 RETURN QUERY WITH eligible AS MATERIALIZED (
  SELECT s.id,s.tenant_id,t.name AS tenant_name,s.name,s.timezone,s.hours,d.category,d.city,d.address,d.benefits,
   d.latitude,d.longitude,d.visibility,public.fideleo_directory_is_open(s.hours,s.timezone,statement_timestamp()) AS is_open,
   p.id AS program_id,p.name AS program_name,v.version AS program_version,v.mode,
   CASE WHEN input_lat IS NULL THEN 0::double precision WHEN d.latitude IS NULL THEN NULL ELSE
    6371.0088*2*asin(sqrt(least(1::double precision,greatest(0::double precision,
     power(sin(radians(d.latitude-input_lat)/2),2)+cos(radians(input_lat))*cos(radians(d.latitude))*power(sin(radians(d.longitude-input_lon)/2),2))))) END AS distance
  FROM public.directory_store_publication d JOIN public.store s ON s.tenant_id=d.tenant_id AND s.id=d.store_id
   JOIN public.tenant t ON t.id=s.tenant_id JOIN public.directory_tenant_publication tp ON tp.tenant_id=t.id
   JOIN public.loyalty_program p ON p.tenant_id=t.id AND p.status='ACTIVE'
   JOIN LATERAL(SELECT pv.version,pv.mode FROM public.program_version pv WHERE pv.tenant_id=t.id AND pv.program_id=p.id
    AND pv.status IN ('PUBLISHED','RETIRED') AND pv.published_at<=statement_timestamp() AND pv.effective_from<=statement_timestamp()
    AND (pv.retired_at IS NULL OR statement_timestamp()<pv.retired_at)
    ORDER BY pv.published_at DESC,pv.effective_from DESC,pv.version DESC,pv.id LIMIT 1) v ON true
  WHERE d.published AND tp.published AND t.status='ACTIVE' AND s.status='ACTIVE'
   AND (input_tenant IS NULL OR t.id=input_tenant) AND (input_store IS NULL OR s.id=input_store)
   AND (input_city='' OR lower(d.city)=lower(input_city)) AND (input_category IS NULL OR d.category=input_category)
   AND (input_query='' OR position(lower(input_query) IN lower(s.name||' '||t.name))>0)
 ) SELECT jsonb_build_object('id',e.id,'tenantId',e.tenant_id,'tenantName',e.tenant_name,'name',e.name,
   'category',e.category,'city',e.city,'address',e.address,'benefits',e.benefits,'latitude',e.latitude,'longitude',e.longitude,
   'timezone',e.timezone,'hours',e.hours,'isOpen',e.is_open,'distanceKm',CASE WHEN input_lat IS NULL THEN NULL ELSE e.distance END,
   'program',jsonb_build_object('id',e.program_id,'name',e.program_name,'version',e.program_version,'mode',e.mode)),e.distance,e.id
  FROM eligible e WHERE (e.visibility='ALWAYS' OR e.is_open)
   AND (input_lat IS NULL OR e.distance<=input_radius)
   AND (input_after_id IS NULL OR (e.distance,e.id)>(input_after_distance,input_after_id))
  ORDER BY e.distance,e.id LIMIT input_limit;
END $$;
REVOKE ALL ON FUNCTION fideleo_public_directory(text,text,text,uuid,double precision,double precision,double precision,boolean,double precision,uuid,uuid,integer) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_public_directory(text,text,text,uuid,double precision,double precision,double precision,boolean,double precision,uuid,uuid,integer) TO fideleo_app;
