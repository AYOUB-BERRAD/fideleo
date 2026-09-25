-- FID-57: controlled POS mappings, leased inbox processing and return reconciliation.

ALTER TABLE activity DROP CONSTRAINT activity_source_shape_check;
ALTER TABLE activity ADD CONSTRAINT activity_source_shape_check CHECK (
  (source = 'STAFF' AND kind = 'VISIT' AND observed_minor IS NULL AND currency IS NULL)
  OR (source = 'POS' AND kind = 'VISIT' AND observed_minor IS NULL AND currency IS NULL)
  OR (source = 'POS' AND kind = 'PURCHASE' AND observed_minor > 0 AND currency ~ '^[A-Z]{3}$')
);

CREATE OR REPLACE FUNCTION fideleo_insert_accepted_activity(
  input_id uuid, input_tenant_id uuid, input_membership_id uuid, input_store_id uuid,
  input_program_version_id uuid, input_kind text, input_source text, input_source_ref text,
  input_occurred_at timestamptz, input_received_at timestamptz, input_observed_minor bigint,
  input_currency text, input_unit text, input_earned_quantity bigint
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE version_mode text; calculated_earned_quantity bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Activity scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF input_id IS NULL OR input_membership_id IS NULL OR input_store_id IS NULL
    OR input_program_version_id IS NULL OR input_received_at < input_occurred_at
    OR input_source_ref IS NULL OR char_length(input_source_ref) NOT BETWEEN 1 AND 200
    OR input_source_ref IS DISTINCT FROM btrim(input_source_ref) OR input_source_ref ~ '[[:cntrl:]]'
    OR input_earned_quantity <= 0 OR input_unit NOT IN ('POINTS', 'VISITS') OR NOT (
      (input_source = 'STAFF' AND input_kind = 'VISIT' AND input_observed_minor IS NULL AND input_currency IS NULL)
      OR (input_source = 'POS' AND input_kind = 'VISIT' AND input_observed_minor IS NULL AND input_currency IS NULL)
      OR (input_source = 'POS' AND input_kind = 'PURCHASE' AND input_observed_minor > 0 AND input_currency ~ '^[A-Z]{3}$')
    )
  THEN RAISE EXCEPTION 'Activity input is invalid.' USING ERRCODE = 'P2901'; END IF;

  PERFORM 1 FROM public.membership
  WHERE tenant_id=input_tenant_id AND id=input_membership_id AND status='ACTIVE' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership is not eligible.' USING ERRCODE='P2902'; END IF;
  PERFORM 1 FROM public.store
  WHERE tenant_id=input_tenant_id AND id=input_store_id AND status='ACTIVE' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store is not operational.' USING ERRCODE='P2903'; END IF;

  SELECT version.mode INTO version_mode
  FROM public.program_version version
  JOIN public.loyalty_program program ON program.tenant_id=version.tenant_id AND program.id=version.program_id
  WHERE version.tenant_id=input_tenant_id AND version.id=input_program_version_id
    AND version.status IN ('PUBLISHED','RETIRED') AND version.published_at<=input_occurred_at
    AND version.effective_from<=input_occurred_at
    AND (version.retired_at IS NULL OR input_occurred_at<version.retired_at)
    AND program.status='ACTIVE' FOR KEY SHARE OF version,program;
  IF version_mode IS NULL OR version_mode IS DISTINCT FROM input_unit
  THEN RAISE EXCEPTION 'Published program version is not available.' USING ERRCODE='P2904'; END IF;

  SELECT CASE version_mode WHEN 'POINTS' THEN sum((rule.config->>'units')::bigint)
    WHEN 'VISITS' THEN count(*)::bigint END INTO calculated_earned_quantity
  FROM public.earning_rule rule
  WHERE rule.tenant_id=input_tenant_id AND rule.program_version_id=input_program_version_id
    AND rule.trigger='QUALIFYING_ACTIVITY';
  IF calculated_earned_quantity IS NULL OR calculated_earned_quantity IS DISTINCT FROM input_earned_quantity
  THEN RAISE EXCEPTION 'Activity gain does not match the published rules.' USING ERRCODE='P2901'; END IF;

  INSERT INTO public.activity(id,tenant_id,membership_id,store_id,program_version_id,kind,source,
    source_ref,occurred_at,received_at,status,observed_minor,currency,unit,earned_quantity)
  VALUES(input_id,input_tenant_id,input_membership_id,input_store_id,input_program_version_id,input_kind,
    input_source,input_source_ref,input_occurred_at,input_received_at,'ACCEPTED',input_observed_minor,
    input_currency,input_unit,input_earned_quantity)
  ON CONFLICT (tenant_id,source,source_ref) DO NOTHING;
  RETURN FOUND;
END;
$$;

ALTER TABLE pos_inbox
  ADD COLUMN available_at timestamptz,
  ADD COLUMN processing_attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN lease_owner text,
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN processed_at timestamptz,
  ADD COLUMN last_error_code text,
  ADD COLUMN activity_id uuid,
  ADD COLUMN adjustment_id uuid;
UPDATE public.pos_inbox SET available_at=received_at WHERE available_at IS NULL;
ALTER TABLE pos_inbox ALTER COLUMN available_at SET NOT NULL;
ALTER TABLE pos_inbox ALTER COLUMN available_at SET DEFAULT clock_timestamp();
ALTER TABLE pos_inbox DROP CONSTRAINT pos_inbox_status_check;
ALTER TABLE pos_inbox ADD CONSTRAINT pos_inbox_status_check CHECK (status IN (
  'RECEIVED','PROCESSING','WAITING_MAPPING','WAITING_RECONCILIATION','PROCESSED','QUARANTINED'
));
ALTER TABLE pos_inbox DROP CONSTRAINT pos_inbox_quarantine_check;
ALTER TABLE pos_inbox ADD CONSTRAINT pos_inbox_lifecycle_check CHECK (
  (status='QUARANTINED' AND quarantined_at IS NOT NULL AND quarantine_reason='PAYLOAD_HASH_CONFLICT'
    AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
  OR (status='PROCESSING' AND quarantined_at IS NULL AND quarantine_reason IS NULL
    AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
  OR (status IN ('RECEIVED','WAITING_MAPPING','WAITING_RECONCILIATION','PROCESSED')
    AND quarantined_at IS NULL AND quarantine_reason IS NULL
    AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
);
ALTER TABLE pos_inbox ADD CONSTRAINT pos_inbox_processing_count_check CHECK (processing_attempt_count>=0);
ALTER TABLE pos_inbox ADD CONSTRAINT pos_inbox_activity_fkey FOREIGN KEY(tenant_id,activity_id)
  REFERENCES activity(tenant_id,id) ON DELETE RESTRICT;
ALTER TABLE pos_inbox ADD CONSTRAINT pos_inbox_adjustment_fkey FOREIGN KEY(tenant_id,adjustment_id)
  REFERENCES activity_reversal(tenant_id,id) ON DELETE RESTRICT;
CREATE FUNCTION fideleo_pos_inbox_quarantine_cleanup()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.status='QUARANTINED' THEN
    NEW.lease_owner:=NULL; NEW.lease_token:=NULL; NEW.lease_expires_at:=NULL;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER pos_inbox_quarantine_cleanup BEFORE UPDATE OF status ON pos_inbox
FOR EACH ROW EXECUTE FUNCTION fideleo_pos_inbox_quarantine_cleanup();
DROP INDEX pos_inbox_received_idx;
CREATE INDEX pos_inbox_claim_idx ON pos_inbox(status,available_at,received_at,id)
  WHERE status IN ('RECEIVED','PROCESSING');
CREATE INDEX pos_inbox_store_ref_idx ON pos_inbox(tenant_id,connection_id,(event_payload->>'externalStoreRef'))
  WHERE status IN ('WAITING_MAPPING','WAITING_RECONCILIATION');
CREATE INDEX pos_inbox_member_ref_idx ON pos_inbox(tenant_id,connection_id,(event_payload#>>'{payload,externalMemberRef}'))
  WHERE status IN ('WAITING_MAPPING','WAITING_RECONCILIATION');
CREATE INDEX pos_inbox_original_sale_ref_idx ON pos_inbox(tenant_id,connection_id,(event_payload#>>'{payload,originalSaleRef}'))
  WHERE status='WAITING_RECONCILIATION';

CREATE TABLE pos_store_mapping(
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL, external_store_ref text NOT NULL, store_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1 CHECK(version>=1), created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT pos_store_mapping_tenant_id_id_key UNIQUE(tenant_id,id),
  CONSTRAINT pos_store_mapping_external_key UNIQUE(tenant_id,connection_id,external_store_ref),
  CONSTRAINT pos_store_mapping_connection_fkey FOREIGN KEY(tenant_id,connection_id)
    REFERENCES pos_connection(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_store_mapping_store_fkey FOREIGN KEY(tenant_id,store_id)
    REFERENCES store(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_store_mapping_ref_check CHECK(char_length(external_store_ref) BETWEEN 1 AND 200
    AND external_store_ref=btrim(external_store_ref) AND external_store_ref!~'[[:cntrl:]]'),
  CONSTRAINT pos_store_mapping_timestamps_check CHECK(updated_at>=created_at)
);

CREATE TABLE pos_member_mapping(
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL, external_member_ref text NOT NULL, membership_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1 CHECK(version>=1), created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT pos_member_mapping_tenant_id_id_key UNIQUE(tenant_id,id),
  CONSTRAINT pos_member_mapping_external_key UNIQUE(tenant_id,connection_id,external_member_ref),
  CONSTRAINT pos_member_mapping_connection_fkey FOREIGN KEY(tenant_id,connection_id)
    REFERENCES pos_connection(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_member_mapping_membership_fkey FOREIGN KEY(tenant_id,membership_id)
    REFERENCES membership(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_member_mapping_ref_check CHECK(char_length(external_member_ref) BETWEEN 1 AND 200
    AND external_member_ref=btrim(external_member_ref) AND external_member_ref!~'[[:cntrl:]]'),
  CONSTRAINT pos_member_mapping_timestamps_check CHECK(updated_at>=created_at)
);

CREATE TABLE pos_sale_activity_link(
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL, sale_ref text NOT NULL, inbox_id uuid NOT NULL, activity_id uuid NOT NULL,
  observed_minor bigint NOT NULL CHECK(observed_minor>0), currency text NOT NULL CHECK(currency~'^[A-Z]{3}$'),
  created_at timestamptz NOT NULL,
  CONSTRAINT pos_sale_activity_link_tenant_id_id_key UNIQUE(tenant_id,id),
  CONSTRAINT pos_sale_activity_link_sale_key UNIQUE(tenant_id,connection_id,sale_ref),
  CONSTRAINT pos_sale_activity_link_activity_key UNIQUE(tenant_id,activity_id),
  CONSTRAINT pos_sale_activity_link_connection_fkey FOREIGN KEY(tenant_id,connection_id)
    REFERENCES pos_connection(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_sale_activity_link_inbox_fkey FOREIGN KEY(tenant_id,inbox_id)
    REFERENCES pos_inbox(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_sale_activity_link_activity_fkey FOREIGN KEY(tenant_id,activity_id)
    REFERENCES activity(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_sale_activity_link_ref_check CHECK(char_length(sale_ref) BETWEEN 1 AND 200
    AND sale_ref=btrim(sale_ref) AND sale_ref!~'[[:cntrl:]]')
);

CREATE TABLE pos_reconciliation_case(
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  inbox_id uuid NOT NULL, reason text NOT NULL, status text NOT NULL,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, resolved_at timestamptz,
  resolution text, resolved_by text,
  CONSTRAINT pos_reconciliation_case_tenant_id_id_key UNIQUE(tenant_id,id),
  CONSTRAINT pos_reconciliation_case_inbox_reason_key UNIQUE(tenant_id,inbox_id,reason),
  CONSTRAINT pos_reconciliation_case_inbox_fkey FOREIGN KEY(tenant_id,inbox_id)
    REFERENCES pos_inbox(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT pos_reconciliation_case_reason_check CHECK(reason IN (
    'STORE_MAPPING_REQUIRED','MEMBER_MAPPING_REQUIRED','MEMBER_REFERENCE_MISSING',
    'ORIGINAL_SALE_NOT_FOUND','SALE_REFERENCE_CONFLICT','RETURN_MEMBER_MISMATCH',
    'RETURN_CURRENCY_MISMATCH','RETURN_AMOUNT_EXCEEDS_SALE',
    'PARTIAL_RETURN_REQUIRES_LOYALTY_DECISION','STORE_NOT_OPERATIONAL',
    'MEMBERSHIP_NOT_ELIGIBLE','POS_EVENT_PROCESSING_CONFLICT')),
  CONSTRAINT pos_reconciliation_case_status_check CHECK(status IN('OPEN','RESOLVED')),
  CONSTRAINT pos_reconciliation_case_resolution_check CHECK(
    (status='OPEN' AND resolved_at IS NULL AND resolution IS NULL AND resolved_by IS NULL)
    OR (status='RESOLVED' AND resolved_at IS NOT NULL AND resolution IS NOT NULL)),
  CONSTRAINT pos_reconciliation_case_timestamps_check CHECK(updated_at>=created_at)
);

CREATE INDEX pos_reconciliation_case_open_idx ON pos_reconciliation_case(tenant_id,status,created_at,id);

ALTER TABLE pos_store_mapping ENABLE ROW LEVEL SECURITY; ALTER TABLE pos_store_mapping FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_store_mapping_tenant_policy ON pos_store_mapping USING(tenant_id=fideleo_current_tenant_id()) WITH CHECK(tenant_id=fideleo_current_tenant_id());
ALTER TABLE pos_member_mapping ENABLE ROW LEVEL SECURITY; ALTER TABLE pos_member_mapping FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_member_mapping_tenant_policy ON pos_member_mapping USING(tenant_id=fideleo_current_tenant_id()) WITH CHECK(tenant_id=fideleo_current_tenant_id());
ALTER TABLE pos_sale_activity_link ENABLE ROW LEVEL SECURITY; ALTER TABLE pos_sale_activity_link FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_sale_activity_link_tenant_policy ON pos_sale_activity_link USING(tenant_id=fideleo_current_tenant_id()) WITH CHECK(tenant_id=fideleo_current_tenant_id());
ALTER TABLE pos_reconciliation_case ENABLE ROW LEVEL SECURITY; ALTER TABLE pos_reconciliation_case FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_reconciliation_case_tenant_policy ON pos_reconciliation_case USING(tenant_id=fideleo_current_tenant_id()) WITH CHECK(tenant_id=fideleo_current_tenant_id());

CREATE FUNCTION fideleo_claim_pos_inbox(input_lease_owner text,input_now timestamptz,input_lease interval,input_limit integer)
RETURNS TABLE(inbox_id uuid,tenant_id uuid,connection_id uuid,event_type text,event_payload jsonb,
  received_at timestamptz,lease_token uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF input_lease_owner IS NULL OR char_length(input_lease_owner) NOT BETWEEN 1 AND 200
    OR input_lease_owner<>btrim(input_lease_owner) OR input_lease_owner~'[[:cntrl:]]'
    OR input_now IS NULL OR input_lease<interval '1 second' OR input_lease>interval '10 minutes'
    OR input_limit NOT BETWEEN 1 AND 100
  THEN RAISE EXCEPTION 'POS inbox claim is invalid.' USING ERRCODE='P5701'; END IF;
  RETURN QUERY
  WITH candidates AS (
    SELECT inbox.id FROM public.pos_inbox inbox
    WHERE (inbox.status='RECEIVED' AND inbox.available_at<=input_now)
      OR (inbox.status='PROCESSING' AND inbox.lease_expires_at<=input_now)
    ORDER BY inbox.available_at,inbox.received_at,inbox.id FOR UPDATE SKIP LOCKED LIMIT input_limit
  ), claimed AS (
    UPDATE public.pos_inbox inbox SET status='PROCESSING',lease_owner=input_lease_owner,
      lease_token=gen_random_uuid(),lease_expires_at=input_now+input_lease,
      processing_attempt_count=inbox.processing_attempt_count+1,last_error_code=NULL
    FROM candidates WHERE inbox.id=candidates.id
    RETURNING inbox.id,inbox.tenant_id,inbox.connection_id,inbox.event_type,inbox.event_payload,
      inbox.received_at,inbox.lease_token)
  SELECT * FROM claimed;
END; $$;

CREATE FUNCTION fideleo_pos_processing_context(input_tenant_id uuid,input_inbox_id uuid,input_lease_token uuid)
RETURNS TABLE(store_id uuid,store_status text,membership_id uuid,membership_status text,
  sale_activity_id uuid,sale_membership_id uuid,sale_store_id uuid,sale_observed_minor bigint,
  sale_currency text,sale_earned_quantity bigint,sale_reversed_quantity bigint)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
  SELECT sm.store_id,s.status,mm.membership_id,m.status,link.activity_id,a.membership_id,a.store_id,
    link.observed_minor,link.currency,a.earned_quantity,
    COALESCE((SELECT sum(r.quantity) FROM public.activity_reversal r
      WHERE r.tenant_id=a.tenant_id AND r.activity_id=a.id),0)::bigint
  FROM public.pos_inbox inbox
  LEFT JOIN public.pos_store_mapping sm ON sm.tenant_id=inbox.tenant_id AND sm.connection_id=inbox.connection_id
    AND sm.external_store_ref=inbox.event_payload->>'externalStoreRef'
  LEFT JOIN public.store s ON s.tenant_id=sm.tenant_id AND s.id=sm.store_id
  LEFT JOIN public.pos_member_mapping mm ON mm.tenant_id=inbox.tenant_id AND mm.connection_id=inbox.connection_id
    AND mm.external_member_ref=inbox.event_payload#>>'{payload,externalMemberRef}'
  LEFT JOIN public.membership m ON m.tenant_id=mm.tenant_id AND m.id=mm.membership_id
  LEFT JOIN public.pos_sale_activity_link link ON link.tenant_id=inbox.tenant_id
    AND link.connection_id=inbox.connection_id
    AND link.sale_ref=inbox.event_payload#>>'{payload,originalSaleRef}'
  LEFT JOIN public.activity a ON a.tenant_id=link.tenant_id AND a.id=link.activity_id
  WHERE public.fideleo_current_tenant_id()=input_tenant_id AND inbox.tenant_id=input_tenant_id
    AND inbox.id=input_inbox_id AND inbox.status='PROCESSING' AND inbox.lease_token=input_lease_token
$$;

CREATE FUNCTION fideleo_link_pos_sale(input_tenant_id uuid,input_link_id uuid,input_inbox_id uuid,
  input_lease_token uuid,input_activity_id uuid,input_sale_ref text,input_observed_minor bigint,
  input_currency text,input_now timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_link public.pos_sale_activity_link%ROWTYPE; current_connection uuid;
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id THEN RAISE EXCEPTION 'Invalid tenant context.' USING ERRCODE='P5701'; END IF;
  SELECT connection_id INTO current_connection FROM public.pos_inbox WHERE tenant_id=input_tenant_id
    AND id=input_inbox_id AND status='PROCESSING' AND lease_token=input_lease_token FOR UPDATE;
  IF current_connection IS NULL THEN RETURN 'LEASE_LOST'; END IF;
  INSERT INTO public.pos_sale_activity_link(id,tenant_id,connection_id,sale_ref,inbox_id,activity_id,
    observed_minor,currency,created_at) VALUES(input_link_id,input_tenant_id,current_connection,input_sale_ref,
    input_inbox_id,input_activity_id,input_observed_minor,input_currency,input_now)
    ON CONFLICT(tenant_id,connection_id,sale_ref) DO NOTHING;
  IF FOUND THEN
    UPDATE public.pos_inbox SET status='RECEIVED',available_at=input_now,last_error_code=NULL
    WHERE tenant_id=input_tenant_id AND status='WAITING_RECONCILIATION'
      AND connection_id=current_connection AND event_payload#>>'{payload,originalSaleRef}'=input_sale_ref;
    UPDATE public.pos_reconciliation_case SET status='RESOLVED',updated_at=input_now,resolved_at=input_now,
      resolution='AUTO_REPROCESSED',resolved_by=NULL WHERE tenant_id=input_tenant_id AND status='OPEN'
      AND inbox_id IN(SELECT id FROM public.pos_inbox WHERE tenant_id=input_tenant_id
        AND connection_id=current_connection AND event_payload#>>'{payload,originalSaleRef}'=input_sale_ref);
    RETURN 'LINKED';
  END IF;
  SELECT * INTO current_link FROM public.pos_sale_activity_link WHERE tenant_id=input_tenant_id
    AND connection_id=current_connection AND sale_ref=input_sale_ref;
  IF current_link.activity_id=input_activity_id AND current_link.observed_minor=input_observed_minor
    AND current_link.currency=input_currency THEN RETURN 'REPLAY'; END IF;
  RETURN 'CONFLICT';
END; $$;

CREATE FUNCTION fideleo_mark_pos_inbox_processed(input_tenant_id uuid,input_inbox_id uuid,
  input_lease_token uuid,input_activity_id uuid,input_adjustment_id uuid,input_now timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id THEN RAISE EXCEPTION 'Invalid tenant context.' USING ERRCODE='P5701'; END IF;
  UPDATE public.pos_inbox SET status='PROCESSED',processed_at=input_now,activity_id=input_activity_id,
    adjustment_id=input_adjustment_id,lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code=NULL
  WHERE tenant_id=input_tenant_id AND id=input_inbox_id AND status='PROCESSING' AND lease_token=input_lease_token;
  IF FOUND THEN
    UPDATE public.pos_reconciliation_case SET status='RESOLVED',updated_at=input_now,resolved_at=input_now,
      resolution='AUTO_REPROCESSED',resolved_by=NULL WHERE tenant_id=input_tenant_id AND inbox_id=input_inbox_id AND status='OPEN';
  END IF; RETURN FOUND;
END; $$;

CREATE FUNCTION fideleo_wait_pos_inbox(input_tenant_id uuid,input_inbox_id uuid,input_lease_token uuid,
  input_status text,input_reason text,input_case_id uuid,input_now timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id
    OR input_status NOT IN('WAITING_MAPPING','WAITING_RECONCILIATION')
  THEN RAISE EXCEPTION 'Invalid POS wait transition.' USING ERRCODE='P5701'; END IF;
  UPDATE public.pos_inbox SET status=input_status,last_error_code=input_reason,available_at=input_now,
    lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL
  WHERE tenant_id=input_tenant_id AND id=input_inbox_id AND status='PROCESSING' AND lease_token=input_lease_token;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.pos_reconciliation_case(id,tenant_id,inbox_id,reason,status,created_at,updated_at)
    VALUES(input_case_id,input_tenant_id,input_inbox_id,input_reason,'OPEN',input_now,input_now)
    ON CONFLICT(tenant_id,inbox_id,reason) DO UPDATE SET status='OPEN',updated_at=excluded.updated_at,
      resolved_at=NULL,resolution=NULL,resolved_by=NULL;
  RETURN true;
END; $$;

CREATE FUNCTION fideleo_retry_pos_inbox(input_tenant_id uuid,input_inbox_id uuid,input_lease_token uuid,
  input_available_at timestamptz,input_error_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id THEN RAISE EXCEPTION 'Invalid tenant context.' USING ERRCODE='P5701'; END IF;
  UPDATE public.pos_inbox SET status='RECEIVED',available_at=input_available_at,last_error_code=input_error_code,
    lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL WHERE tenant_id=input_tenant_id AND id=input_inbox_id
    AND status='PROCESSING' AND lease_token=input_lease_token; RETURN FOUND;
END; $$;

CREATE FUNCTION fideleo_upsert_pos_store_mapping(input_tenant_id uuid,input_mapping_id uuid,
  input_connection_id uuid,input_external_ref text,input_store_id uuid,input_expected_version bigint,
  input_actor_ref text,input_request_id uuid,input_now timestamptz)
RETURNS TABLE(mapping_id uuid,version bigint,outcome text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_row public.pos_store_mapping%ROWTYPE;
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id THEN RAISE EXCEPTION 'Invalid tenant context.' USING ERRCODE='P5701'; END IF;
  PERFORM 1 FROM public.pos_connection WHERE tenant_id=input_tenant_id AND id=input_connection_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS connection not found.' USING ERRCODE='P5702'; END IF;
  PERFORM 1 FROM public.store WHERE tenant_id=input_tenant_id AND id=input_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS Store target not found.' USING ERRCODE='P5702'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array(input_tenant_id,input_connection_id,'STORE',input_external_ref)::text,0));
  SELECT * INTO current_row FROM public.pos_store_mapping WHERE tenant_id=input_tenant_id
    AND connection_id=input_connection_id AND external_store_ref=input_external_ref FOR UPDATE;
  IF NOT FOUND THEN
    IF input_expected_version IS NOT NULL THEN RAISE EXCEPTION 'Mapping version conflict.' USING ERRCODE='P5703'; END IF;
    INSERT INTO public.pos_store_mapping(id,tenant_id,connection_id,external_store_ref,store_id,version,created_at,updated_at)
      VALUES(input_mapping_id,input_tenant_id,input_connection_id,input_external_ref,input_store_id,1,input_now,input_now)
      RETURNING id,pos_store_mapping.version INTO mapping_id,version; outcome:='CREATED';
  ELSIF current_row.store_id=input_store_id THEN
    mapping_id:=current_row.id; version:=current_row.version; outcome:='REPLAY';
  ELSE
    IF input_expected_version IS NULL OR current_row.version<>input_expected_version THEN RAISE EXCEPTION 'Mapping version conflict.' USING ERRCODE='P5703'; END IF;
    UPDATE public.pos_store_mapping SET store_id=input_store_id,version=pos_store_mapping.version+1,updated_at=input_now
      WHERE id=current_row.id RETURNING id,pos_store_mapping.version INTO mapping_id,version; outcome:='UPDATED';
  END IF;
  IF outcome<>'REPLAY' THEN
    INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,outcome,request_id,occurred_at,details)
      VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'pos.store-mapping-upserted','pos-store-mapping',mapping_id,
        'success',input_request_id,input_now,jsonb_build_object('connectionId',input_connection_id,'version',version));
  END IF;
  UPDATE public.pos_inbox SET status='RECEIVED',available_at=input_now,last_error_code=NULL
    WHERE tenant_id=input_tenant_id AND connection_id=input_connection_id
      AND event_payload->>'externalStoreRef'=input_external_ref
      AND ((status='WAITING_MAPPING' AND last_error_code='STORE_MAPPING_REQUIRED')
        OR (status='WAITING_RECONCILIATION' AND last_error_code='STORE_NOT_OPERATIONAL'));
  RETURN NEXT;
END; $$;

CREATE FUNCTION fideleo_upsert_pos_member_mapping(input_tenant_id uuid,input_mapping_id uuid,
  input_connection_id uuid,input_external_ref text,input_membership_id uuid,input_expected_version bigint,
  input_actor_ref text,input_request_id uuid,input_now timestamptz)
RETURNS TABLE(mapping_id uuid,version bigint,outcome text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_row public.pos_member_mapping%ROWTYPE;
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id THEN RAISE EXCEPTION 'Invalid tenant context.' USING ERRCODE='P5701'; END IF;
  PERFORM 1 FROM public.pos_connection WHERE tenant_id=input_tenant_id AND id=input_connection_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS connection not found.' USING ERRCODE='P5702'; END IF;
  PERFORM 1 FROM public.membership WHERE tenant_id=input_tenant_id AND id=input_membership_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'POS Membership target not found.' USING ERRCODE='P5702'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array(input_tenant_id,input_connection_id,'MEMBER',input_external_ref)::text,0));
  SELECT * INTO current_row FROM public.pos_member_mapping WHERE tenant_id=input_tenant_id
    AND connection_id=input_connection_id AND external_member_ref=input_external_ref FOR UPDATE;
  IF NOT FOUND THEN
    IF input_expected_version IS NOT NULL THEN RAISE EXCEPTION 'Mapping version conflict.' USING ERRCODE='P5703'; END IF;
    INSERT INTO public.pos_member_mapping(id,tenant_id,connection_id,external_member_ref,membership_id,version,created_at,updated_at)
      VALUES(input_mapping_id,input_tenant_id,input_connection_id,input_external_ref,input_membership_id,1,input_now,input_now)
      RETURNING id,pos_member_mapping.version INTO mapping_id,version; outcome:='CREATED';
  ELSIF current_row.membership_id=input_membership_id THEN
    mapping_id:=current_row.id; version:=current_row.version; outcome:='REPLAY';
  ELSE
    IF input_expected_version IS NULL OR current_row.version<>input_expected_version THEN RAISE EXCEPTION 'Mapping version conflict.' USING ERRCODE='P5703'; END IF;
    UPDATE public.pos_member_mapping SET membership_id=input_membership_id,version=pos_member_mapping.version+1,updated_at=input_now
      WHERE id=current_row.id RETURNING id,pos_member_mapping.version INTO mapping_id,version; outcome:='UPDATED';
  END IF;
  IF outcome<>'REPLAY' THEN
    INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,outcome,request_id,occurred_at,details)
      VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'pos.member-mapping-upserted','pos-member-mapping',mapping_id,
        'success',input_request_id,input_now,jsonb_build_object('connectionId',input_connection_id,'version',version));
  END IF;
  UPDATE public.pos_inbox SET status='RECEIVED',available_at=input_now,last_error_code=NULL
    WHERE tenant_id=input_tenant_id AND connection_id=input_connection_id
      AND event_payload#>>'{payload,externalMemberRef}'=input_external_ref
      AND ((status='WAITING_MAPPING' AND last_error_code='MEMBER_MAPPING_REQUIRED')
        OR (status='WAITING_RECONCILIATION' AND last_error_code IN(
          'MEMBERSHIP_NOT_ELIGIBLE','RETURN_MEMBER_MISMATCH')));
  RETURN NEXT;
END; $$;

CREATE FUNCTION fideleo_list_pos_connections(input_tenant_id uuid)
RETURNS TABLE(connection_id uuid,provider_key text,name text,status text,secret_configured boolean,
  rotation_active boolean,store_mapping_count bigint,member_mapping_count bigint,pending_count bigint)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT c.id,c.provider_key,c.name,c.status,true,
   c.secondary_secret_ref IS NOT NULL AND c.secondary_secret_valid_until>now(),
   (SELECT count(*) FROM public.pos_store_mapping m WHERE m.tenant_id=c.tenant_id AND m.connection_id=c.id),
   (SELECT count(*) FROM public.pos_member_mapping m WHERE m.tenant_id=c.tenant_id AND m.connection_id=c.id),
   (SELECT count(*) FROM public.pos_inbox i WHERE i.tenant_id=c.tenant_id AND i.connection_id=c.id
      AND i.status IN('RECEIVED','PROCESSING','WAITING_MAPPING','WAITING_RECONCILIATION'))
 FROM public.pos_connection c WHERE public.fideleo_current_tenant_id()=input_tenant_id AND c.tenant_id=input_tenant_id
 ORDER BY c.created_at,c.id
$$;

CREATE FUNCTION fideleo_pos_diagnostics(input_tenant_id uuid,input_connection_id uuid)
RETURNS TABLE(inbox_id uuid,event_type text,external_event_id text,status text,reason text,
  external_store_ref text,external_member_ref text,received_at timestamptz,processed_at timestamptz)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT i.id,i.event_type,i.external_event_id,i.status,i.last_error_code,
   i.event_payload->>'externalStoreRef',i.event_payload#>>'{payload,externalMemberRef}',i.received_at,i.processed_at
 FROM public.pos_inbox i WHERE public.fideleo_current_tenant_id()=input_tenant_id
   AND i.tenant_id=input_tenant_id AND i.connection_id=input_connection_id
 ORDER BY i.received_at DESC,i.id DESC LIMIT 100
$$;

CREATE FUNCTION fideleo_pos_mapping_snapshot(input_tenant_id uuid,input_connection_id uuid)
RETURNS TABLE(mapping_kind text,mapping_id uuid,external_ref text,target_id uuid,target_name text,
  target_status text,version bigint,updated_at timestamptz)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT 'STORE',m.id,m.external_store_ref,m.store_id,s.name,s.status,m.version,m.updated_at
 FROM public.pos_store_mapping m JOIN public.store s ON s.tenant_id=m.tenant_id AND s.id=m.store_id
 WHERE public.fideleo_current_tenant_id()=input_tenant_id AND m.tenant_id=input_tenant_id AND m.connection_id=input_connection_id
 UNION ALL
 SELECT 'MEMBER',m.id,m.external_member_ref,m.membership_id,'Membership',membership.status,m.version,m.updated_at
 FROM public.pos_member_mapping m JOIN public.membership ON membership.tenant_id=m.tenant_id AND membership.id=m.membership_id
 WHERE public.fideleo_current_tenant_id()=input_tenant_id AND m.tenant_id=input_tenant_id AND m.connection_id=input_connection_id
 ORDER BY 1,3
$$;

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK(action IN(
  'tenant.created','tenant.suspended','store.created','store.updated','reward.created','reward.draft-created',
  'reward.draft-updated','reward.published','reward.archived','reward.stock-updated','reward.granted',
  'redemption.reserved','redemption.cancelled','redemption.expired','redemption.fulfilled',
  'pos.store-mapping-upserted','pos.member-mapping-upserted'));
ALTER TABLE audit_event DROP CONSTRAINT audit_event_resource_type_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_resource_type_check CHECK(resource_type IN(
  'tenant','store','reward','reward-version','reward-stock','reward-grant','redemption',
  'pos-store-mapping','pos-member-mapping'));

REVOKE ALL ON pos_store_mapping,pos_member_mapping,pos_sale_activity_link,pos_reconciliation_case FROM PUBLIC,fideleo_app,fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_claim_pos_inbox(text,timestamptz,interval,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_claim_pos_inbox(text,timestamptz,interval,integer) TO fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_pos_processing_context(uuid,uuid,uuid),
  fideleo_link_pos_sale(uuid,uuid,uuid,uuid,uuid,text,bigint,text,timestamptz),
  fideleo_mark_pos_inbox_processed(uuid,uuid,uuid,uuid,uuid,timestamptz),
  fideleo_wait_pos_inbox(uuid,uuid,uuid,text,text,uuid,timestamptz),
  fideleo_retry_pos_inbox(uuid,uuid,uuid,timestamptz,text),
  fideleo_upsert_pos_store_mapping(uuid,uuid,uuid,text,uuid,bigint,text,uuid,timestamptz),
  fideleo_upsert_pos_member_mapping(uuid,uuid,uuid,text,uuid,bigint,text,uuid,timestamptz),
  fideleo_list_pos_connections(uuid),fideleo_pos_diagnostics(uuid,uuid),
  fideleo_pos_mapping_snapshot(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_pos_processing_context(uuid,uuid,uuid),
  fideleo_link_pos_sale(uuid,uuid,uuid,uuid,uuid,text,bigint,text,timestamptz),
  fideleo_mark_pos_inbox_processed(uuid,uuid,uuid,uuid,uuid,timestamptz),
  fideleo_wait_pos_inbox(uuid,uuid,uuid,text,text,uuid,timestamptz),
  fideleo_retry_pos_inbox(uuid,uuid,uuid,timestamptz,text),
  fideleo_upsert_pos_store_mapping(uuid,uuid,uuid,text,uuid,bigint,text,uuid,timestamptz),
  fideleo_upsert_pos_member_mapping(uuid,uuid,uuid,text,uuid,bigint,text,uuid,timestamptz),
  fideleo_list_pos_connections(uuid),fideleo_pos_diagnostics(uuid,uuid),
  fideleo_pos_mapping_snapshot(uuid,uuid) TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_insert_accepted_activity(uuid,uuid,uuid,uuid,uuid,text,text,text,
  timestamptz,timestamptz,bigint,text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_insert_accepted_activity(uuid,uuid,uuid,uuid,uuid,text,text,text,
  timestamptz,timestamptz,bigint,text,text,bigint) TO fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
ALTER ROLE fideleo_worker NOSUPERUSER NOBYPASSRLS;
