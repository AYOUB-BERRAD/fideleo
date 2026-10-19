-- FID-50 B1: offline-only Resend identity and callback primitives.
-- This migration adds no credential, endpoint, email address, message body or runtime activation.

ALTER TABLE email_delivery_attempt DROP CONSTRAINT email_delivery_attempt_status_check;
ALTER TABLE email_delivery_attempt ADD CONSTRAINT email_delivery_attempt_status_check
  CHECK(status IN ('QUEUED','READY','UNKNOWN','ACCEPTED','DELIVERED','BOUNCED','COMPLAINED','BLOCKED'));
ALTER TABLE email_delivery_observation
  DROP CONSTRAINT email_delivery_observation_observed_status_check;
ALTER TABLE email_delivery_observation
  ADD CONSTRAINT email_delivery_observation_observed_status_check
  CHECK(observed_status IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED'));

CREATE TABLE email_provider_delivery_identity (
  tenant_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  provider_name text NOT NULL CHECK(provider_name='RESEND'),
  provider_account_key uuid NOT NULL,
  external_id uuid NOT NULL
    CHECK(external_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  payload_fingerprint bytea CHECK(
    payload_fingerprint IS NULL OR octet_length(payload_fingerprint)=32
  ),
  provider_reference text
    CHECK(provider_reference IS NULL OR char_length(provider_reference) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY(tenant_id,attempt_id),
  UNIQUE(provider_name,provider_account_key,external_id),
  FOREIGN KEY(tenant_id,attempt_id)
    REFERENCES email_delivery_attempt(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX email_provider_delivery_reference
  ON email_provider_delivery_identity(provider_name,provider_account_key,provider_reference)
  WHERE provider_reference IS NOT NULL;

CREATE TABLE email_delivery_suppression (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  reason text NOT NULL CHECK(reason IN ('BOUNCE','COMPLAINT')),
  source_attempt_id uuid NOT NULL,
  source text NOT NULL CHECK(source IN ('SEND','RECONCILE','CALLBACK')),
  provider_event_id text CHECK(
    provider_event_id IS NULL OR char_length(provider_event_id) BETWEEN 1 AND 300
  ),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY(tenant_id,membership_id),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES membership(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(tenant_id,source_attempt_id)
    REFERENCES email_delivery_attempt(tenant_id,id) ON DELETE RESTRICT,
  CHECK((source='CALLBACK')=(provider_event_id IS NOT NULL))
);

ALTER TABLE email_provider_delivery_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_provider_delivery_identity FORCE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_suppression ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_suppression FORCE ROW LEVEL SECURITY;
CREATE POLICY email_provider_delivery_identity_tenant ON email_provider_delivery_identity
  USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY email_delivery_suppression_tenant ON email_delivery_suppression
  USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
REVOKE ALL ON email_provider_delivery_identity,email_delivery_suppression
  FROM PUBLIC,fideleo_app,fideleo_worker;

CREATE FUNCTION fideleo_prepare_email_provider_identity(
  input_tenant uuid,
  input_attempt uuid,
  input_owner uuid,
  input_fence bigint,
  input_provider text,
  input_account uuid,
  input_stamp timestamptz
)
RETURNS TABLE(external_id uuid,provider_reference text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
DECLARE a public.email_delivery_attempt; mapped public.email_provider_delivery_identity;
BEGIN
  IF input_tenant IS NULL OR input_attempt IS NULL OR input_owner IS NULL
    OR input_fence IS NULL OR input_provider<>'RESEND' OR input_account IS NULL
    OR input_stamp IS NULL OR NOT isfinite(input_stamp)
  THEN RAISE EXCEPTION 'Invalid provider identity request.' USING ERRCODE='P5001'; END IF;
  SELECT * INTO a FROM public.email_delivery_attempt
    WHERE tenant_id=input_tenant AND id=input_attempt FOR UPDATE;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status<>'READY'
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;

  INSERT INTO public.email_provider_delivery_identity(
    tenant_id,attempt_id,provider_name,provider_account_key,external_id,created_at,updated_at
  ) VALUES(
    input_tenant,input_attempt,input_provider,input_account,gen_random_uuid(),input_stamp,input_stamp
  ) ON CONFLICT(tenant_id,attempt_id) DO NOTHING;

  SELECT * INTO mapped FROM public.email_provider_delivery_identity
    WHERE tenant_id=input_tenant AND attempt_id=input_attempt
      AND provider_name=input_provider AND provider_account_key=input_account;
  IF NOT FOUND
  THEN RAISE EXCEPTION 'Provider identity conflict.' USING ERRCODE='P5003'; END IF;
  RETURN QUERY SELECT mapped.external_id,mapped.provider_reference;
END $$;
REVOKE ALL ON FUNCTION fideleo_prepare_email_provider_identity(uuid,uuid,uuid,bigint,text,uuid,timestamptz)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_prepare_email_provider_identity(uuid,uuid,uuid,bigint,text,uuid,timestamptz)
  TO fideleo_worker;

CREATE FUNCTION fideleo_record_email_provider_reference(
  input_tenant uuid,
  input_attempt uuid,
  input_owner uuid,
  input_fence bigint,
  input_provider text,
  input_account uuid,
  input_external uuid,
  input_reference text,
  input_stamp timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
DECLARE a public.email_delivery_attempt; changed integer; existing text;
BEGIN
  IF input_tenant IS NULL OR input_attempt IS NULL OR input_owner IS NULL
    OR input_fence IS NULL OR input_provider<>'RESEND'
    OR input_account IS NULL OR input_external IS NULL
    OR input_reference IS NULL OR char_length(input_reference) NOT BETWEEN 1 AND 300
    OR input_stamp IS NULL OR NOT isfinite(input_stamp)
  THEN RAISE EXCEPTION 'Invalid provider reference.' USING ERRCODE='P5001'; END IF;
  SELECT * INTO a FROM public.email_delivery_attempt
    WHERE tenant_id=input_tenant AND id=input_attempt FOR SHARE;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status<>'READY'
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  UPDATE public.email_provider_delivery_identity SET
      provider_reference=input_reference,updated_at=input_stamp
    WHERE tenant_id=input_tenant AND attempt_id=input_attempt
      AND provider_name=input_provider AND provider_account_key=input_account
      AND external_id=input_external AND provider_reference IS NULL;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed=1 THEN RETURN true; END IF;
  SELECT provider_reference INTO existing FROM public.email_provider_delivery_identity
    WHERE tenant_id=input_tenant AND attempt_id=input_attempt
      AND provider_name=input_provider AND provider_account_key=input_account
      AND external_id=input_external;
  IF existing IS NOT DISTINCT FROM input_reference THEN RETURN false; END IF;
  RAISE EXCEPTION 'Provider reference conflict.' USING ERRCODE='P5003';
END $$;
REVOKE ALL ON FUNCTION fideleo_record_email_provider_reference(uuid,uuid,uuid,bigint,text,uuid,uuid,text,timestamptz)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_record_email_provider_reference(uuid,uuid,uuid,bigint,text,uuid,uuid,text,timestamptz)
  TO fideleo_worker;

CREATE FUNCTION fideleo_bind_email_provider_payload(
  input_tenant uuid,
  input_attempt uuid,
  input_owner uuid,
  input_fence bigint,
  input_provider text,
  input_account uuid,
  input_external uuid,
  input_fingerprint text,
  input_stamp timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
DECLARE a public.email_delivery_attempt; changed integer; existing text;
BEGIN
  IF input_tenant IS NULL OR input_attempt IS NULL OR input_owner IS NULL
    OR input_fence IS NULL OR input_provider<>'RESEND'
    OR input_account IS NULL OR input_external IS NULL
    OR input_fingerprint IS NULL OR input_fingerprint !~ '^[0-9a-f]{64}$'
    OR input_stamp IS NULL OR NOT isfinite(input_stamp)
  THEN RAISE EXCEPTION 'Invalid provider payload fingerprint.' USING ERRCODE='P5001'; END IF;
  SELECT * INTO a FROM public.email_delivery_attempt
    WHERE tenant_id=input_tenant AND id=input_attempt FOR SHARE;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status<>'READY'
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  UPDATE public.email_provider_delivery_identity SET
      payload_fingerprint=decode(input_fingerprint,'hex'),updated_at=input_stamp
    WHERE tenant_id=input_tenant AND attempt_id=input_attempt
      AND provider_name=input_provider AND provider_account_key=input_account
      AND external_id=input_external AND payload_fingerprint IS NULL;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed=1 THEN RETURN true; END IF;
  SELECT encode(payload_fingerprint,'hex') INTO existing
    FROM public.email_provider_delivery_identity
    WHERE tenant_id=input_tenant AND attempt_id=input_attempt
      AND provider_name=input_provider AND provider_account_key=input_account
      AND external_id=input_external;
  RETURN existing IS NOT DISTINCT FROM input_fingerprint;
END $$;
REVOKE ALL ON FUNCTION fideleo_bind_email_provider_payload(uuid,uuid,uuid,bigint,text,uuid,uuid,text,timestamptz)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_bind_email_provider_payload(uuid,uuid,uuid,bigint,text,uuid,uuid,text,timestamptz)
  TO fideleo_worker;

CREATE FUNCTION fideleo_get_email_provider_identity(
  input_provider_key text,
  input_provider text,
  input_account uuid
)
RETURNS TABLE(external_id uuid,provider_reference text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
BEGIN
  IF input_provider_key IS NULL OR char_length(input_provider_key) NOT BETWEEN 1 AND 300
    OR input_provider<>'RESEND' OR input_account IS NULL
  THEN RAISE EXCEPTION 'Invalid provider identity lookup.' USING ERRCODE='P5001'; END IF;
  RETURN QUERY SELECT i.external_id,i.provider_reference
    FROM public.email_delivery_attempt a
    JOIN public.email_provider_delivery_identity i
      ON i.tenant_id=a.tenant_id AND i.attempt_id=a.id
    WHERE a.provider_key=input_provider_key AND i.provider_name=input_provider
      AND i.provider_account_key=input_account;
END $$;
REVOKE ALL ON FUNCTION fideleo_get_email_provider_identity(text,text,uuid)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_get_email_provider_identity(text,text,uuid)
  TO fideleo_worker;

CREATE OR REPLACE FUNCTION fideleo_admit_email_delivery(input_id uuid,input_owner uuid,input_fence bigint,input_stamp timestamptz)
RETURNS TABLE(decision text,next_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; c public.campaign; p public.email_delivery_policy;
  consent_seq bigint; consent_value text; local_stamp timestamp; release_at timestamptz;
  daily_start timestamptz; used_daily integer; used_rolling integer; actor jsonb; allowed boolean:=true;
BEGIN
  SELECT * INTO a FROM public.email_delivery_attempt WHERE id=input_id FOR UPDATE;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status<>'QUEUED'
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  PERFORM set_config('app.tenant_id',a.tenant_id::text,true); PERFORM set_config('app.customer_id','',true);
  SELECT * INTO p FROM public.email_delivery_policy WHERE tenant_id=a.tenant_id FOR SHARE;
  IF NOT FOUND OR NOT p.enabled OR p.provider_mode<>'SIMULATOR' OR p.timezone IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=p.timezone)
  THEN allowed:=false; END IF;
  SELECT * INTO c FROM public.campaign WHERE tenant_id=a.tenant_id AND id=a.campaign_id FOR SHARE;
  IF NOT FOUND OR c.version<>a.campaign_version OR c.status<>'PREPARED'
    OR NOT EXISTS(SELECT 1 FROM public.campaign_recipient r WHERE r.tenant_id=a.tenant_id
      AND r.campaign_id=a.campaign_id AND r.version=a.campaign_version
      AND r.membership_id=a.membership_id AND r.status='PREPARED')
  THEN allowed:=false; END IF;
  IF allowed THEN
    BEGIN
      actor:=public.fideleo_campaign_actor(a.tenant_id,c.approved_by);
      allowed:=actor IS NOT DISTINCT FROM c.approval_scope
        AND public.fideleo_campaign_actor(a.tenant_id,c.scheduled_by) IS NOT DISTINCT FROM c.scheduling_scope
        AND public.fideleo_segment_visible(a.tenant_id,c.approved_by,c.definition)
        AND public.fideleo_segment_visible(a.tenant_id,c.scheduled_by,c.definition);
    EXCEPTION WHEN insufficient_privilege THEN allowed:=false; END;
  END IF;
  PERFORM x.id FROM public.customer x JOIN public.membership m ON m.customer_id=x.id
    WHERE m.tenant_id=a.tenant_id AND m.id=a.membership_id FOR SHARE OF x;
  PERFORM m.id FROM public.membership m WHERE m.tenant_id=a.tenant_id AND m.id=a.membership_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM public.membership m JOIN public.customer x ON x.id=m.customer_id
    WHERE m.tenant_id=a.tenant_id AND m.id=a.membership_id AND m.status='ACTIVE' AND x.status='ACTIVE')
    OR EXISTS(SELECT 1 FROM public.email_delivery_suppression s
      WHERE s.tenant_id=a.tenant_id AND s.membership_id=a.membership_id)
  THEN allowed:=false; END IF;
  SELECT d.decision_sequence,d.decision INTO consent_seq,consent_value FROM public.consent_decision d
    WHERE d.tenant_id=a.tenant_id AND d.membership_id=a.membership_id AND d.channel='EMAIL'
    ORDER BY d.decision_sequence DESC LIMIT 1;
  IF consent_value IS DISTINCT FROM 'GRANTED' THEN allowed:=false; END IF;
  IF NOT allowed THEN
    UPDATE public.email_delivery_attempt SET status='BLOCKED',outcome_code='ELIGIBILITY_DENIED',
      lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
    UPDATE public.email_delivery_quota_reservation SET state='RELEASED',updated_at=input_stamp
      WHERE attempt_id=a.id AND state='RESERVED';
    RETURN QUERY SELECT 'BLOCKED'::text,NULL::timestamptz; RETURN;
  END IF;

  IF p.quiet_start IS NOT NULL THEN
    local_stamp:=input_stamp AT TIME ZONE p.timezone;
    IF (p.quiet_start<p.quiet_end AND local_stamp::time>=p.quiet_start AND local_stamp::time<p.quiet_end)
      OR (p.quiet_start>p.quiet_end AND (local_stamp::time>=p.quiet_start OR local_stamp::time<p.quiet_end))
      OR p.quiet_start=p.quiet_end
    THEN
      release_at:=((CASE WHEN p.quiet_start>=p.quiet_end AND local_stamp::time>=p.quiet_start
        THEN local_stamp::date+1 ELSE local_stamp::date END)+p.quiet_end) AT TIME ZONE p.timezone;
      UPDATE public.email_delivery_attempt SET available_at=release_at,lease_owner=NULL,lease_expires_at=NULL,
        outcome_code='QUIET_HOURS',updated_at=input_stamp WHERE id=a.id;
      RETURN QUERY SELECT 'DEFERRED'::text,release_at; RETURN;
    END IF;
  END IF;

  IF EXISTS(SELECT 1 FROM public.email_delivery_quota_reservation WHERE attempt_id=a.id
    AND state IN ('RESERVED','COMMITTED')) THEN
    UPDATE public.email_delivery_attempt SET status='READY',consent_sequence=consent_seq,
      outcome_code=NULL,updated_at=input_stamp WHERE id=a.id;
    RETURN QUERY SELECT 'READY'::text,NULL::timestamptz; RETURN;
  END IF;
  daily_start:=date_trunc('day',input_stamp AT TIME ZONE p.timezone) AT TIME ZONE p.timezone;
  SELECT count(*) FILTER(WHERE q.reserved_at>=daily_start),
    count(*) FILTER(WHERE q.reserved_at>=input_stamp-p.rolling_window)
    INTO used_daily,used_rolling FROM public.email_delivery_quota_reservation q
    WHERE q.tenant_id=a.tenant_id AND q.membership_id=a.membership_id AND q.state IN ('RESERVED','COMMITTED');
  IF used_daily>=p.daily_cap OR used_rolling>=p.rolling_cap THEN
    UPDATE public.email_delivery_attempt SET status='BLOCKED',outcome_code='QUOTA_EXCEEDED',
      lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
    RETURN QUERY SELECT 'BLOCKED'::text,NULL::timestamptz; RETURN;
  END IF;
  INSERT INTO public.email_delivery_quota_reservation VALUES(a.id,a.tenant_id,a.membership_id,'RESERVED',input_stamp,input_stamp)
    ON CONFLICT(attempt_id) DO UPDATE SET state='RESERVED',reserved_at=EXCLUDED.reserved_at,updated_at=EXCLUDED.updated_at;
  UPDATE public.email_delivery_attempt SET status='READY',consent_sequence=consent_seq,
    outcome_code=NULL,updated_at=input_stamp WHERE id=a.id;
  RETURN QUERY SELECT 'READY'::text,NULL::timestamptz;
END $$;

CREATE OR REPLACE FUNCTION fideleo_complete_email_send(input_id uuid,input_owner uuid,input_fence bigint,input_stamp timestamptz,
  input_outcome text,input_observed_status text,input_reference text,input_code text,input_retryable boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; p public.email_delivery_policy; next_status text;
BEGIN
  SELECT * INTO a FROM public.email_delivery_attempt WHERE id=input_id FOR UPDATE;
  IF FOUND AND a.status IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED') AND a.fencing_token=input_fence
    AND (a.lease_owner IS NULL OR a.lease_owner=input_owner)
  THEN RETURN a.status; END IF;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status<>'READY'
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  SELECT * INTO p FROM public.email_delivery_policy WHERE tenant_id=a.tenant_id;
  IF input_outcome='OBSERVED' AND input_observed_status IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED') THEN
    next_status:=input_observed_status;
    INSERT INTO public.email_delivery_observation VALUES(gen_random_uuid(),a.tenant_id,a.id,'SEND',NULL,
      input_observed_status,input_reference,input_stamp);
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
    UPDATE public.email_provider_delivery_identity SET provider_reference=input_reference,updated_at=input_stamp
      WHERE tenant_id=a.tenant_id AND attempt_id=a.id
        AND (provider_reference IS NULL OR provider_reference=input_reference);
    IF input_observed_status IN ('BOUNCED','COMPLAINED') THEN
      INSERT INTO public.email_delivery_suppression(
        tenant_id,membership_id,reason,source_attempt_id,source,provider_event_id,created_at,updated_at
      ) VALUES(
        a.tenant_id,a.membership_id,
        CASE input_observed_status WHEN 'COMPLAINED' THEN 'COMPLAINT' ELSE 'BOUNCE' END,
        a.id,'SEND',NULL,input_stamp,input_stamp
      ) ON CONFLICT(tenant_id,membership_id) DO UPDATE SET
        reason=CASE
          WHEN public.email_delivery_suppression.reason='COMPLAINT' THEN 'COMPLAINT'
          ELSE EXCLUDED.reason END,
        source_attempt_id=EXCLUDED.source_attempt_id,
        source=EXCLUDED.source,
        provider_event_id=EXCLUDED.provider_event_id,
        updated_at=EXCLUDED.updated_at;
    END IF;
  ELSIF input_outcome='UNKNOWN' THEN
    next_status:='UNKNOWN';
  ELSIF input_outcome='REJECTED' THEN
    UPDATE public.email_delivery_quota_reservation SET state='RELEASED',updated_at=input_stamp
      WHERE attempt_id=a.id AND state='RESERVED';
    next_status:=CASE WHEN input_retryable AND a.send_attempts+1<p.max_attempts THEN 'QUEUED' ELSE 'BLOCKED' END;
  ELSE RAISE EXCEPTION 'Invalid send outcome.' USING ERRCODE='P5001'; END IF;
  UPDATE public.email_delivery_attempt SET status=next_status,send_attempts=send_attempts+1,
    provider_reference=CASE WHEN input_outcome='OBSERVED' THEN input_reference ELSE provider_reference END,
    outcome_code=CASE WHEN input_outcome='OBSERVED' THEN NULL ELSE input_code END,
    available_at=input_stamp+CASE WHEN input_outcome='UNKNOWN' THEN p.reconcile_delay ELSE p.retry_delay END,
    lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
  RETURN next_status;
END $$;

CREATE OR REPLACE FUNCTION fideleo_complete_email_reconciliation(input_id uuid,input_owner uuid,input_fence bigint,input_stamp timestamptz,
  input_outcome text,input_observed_status text,input_reference text,input_code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; p public.email_delivery_policy; next_status text;
BEGIN
  SELECT * INTO a FROM public.email_delivery_attempt WHERE id=input_id FOR UPDATE;
  IF FOUND AND a.status IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED') AND a.fencing_token=input_fence
    AND (a.lease_owner IS NULL OR a.lease_owner=input_owner)
  THEN RETURN a.status; END IF;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status NOT IN ('READY','UNKNOWN')
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  SELECT * INTO p FROM public.email_delivery_policy WHERE tenant_id=a.tenant_id;
  IF input_outcome='OBSERVED' AND input_observed_status IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED') THEN
    next_status:=input_observed_status;
    INSERT INTO public.email_delivery_observation VALUES(gen_random_uuid(),a.tenant_id,a.id,'RECONCILE',NULL,
      input_observed_status,input_reference,input_stamp);
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
    IF input_observed_status IN ('BOUNCED','COMPLAINED') THEN
      INSERT INTO public.email_delivery_suppression(
        tenant_id,membership_id,reason,source_attempt_id,source,provider_event_id,created_at,updated_at
      ) VALUES(
        a.tenant_id,a.membership_id,
        CASE input_observed_status WHEN 'COMPLAINED' THEN 'COMPLAINT' ELSE 'BOUNCE' END,
        a.id,'RECONCILE',NULL,input_stamp,input_stamp
      ) ON CONFLICT(tenant_id,membership_id) DO UPDATE SET
        reason=CASE
          WHEN public.email_delivery_suppression.reason='COMPLAINT' THEN 'COMPLAINT'
          ELSE EXCLUDED.reason END,
        source_attempt_id=EXCLUDED.source_attempt_id,
        source=EXCLUDED.source,
        provider_event_id=EXCLUDED.provider_event_id,
        updated_at=EXCLUDED.updated_at;
    END IF;
  ELSIF input_outcome='NOT_FOUND' THEN
    next_status:='QUEUED';
    UPDATE public.email_delivery_quota_reservation SET state='RELEASED',updated_at=input_stamp
      WHERE attempt_id=a.id AND state='RESERVED';
  ELSIF input_outcome='UNKNOWN' THEN next_status:='UNKNOWN';
  ELSE RAISE EXCEPTION 'Invalid reconciliation outcome.' USING ERRCODE='P5001'; END IF;
  UPDATE public.email_delivery_attempt SET status=next_status,
    provider_reference=CASE WHEN input_outcome='OBSERVED' THEN input_reference ELSE provider_reference END,
    outcome_code=CASE WHEN input_outcome='OBSERVED' THEN NULL ELSE input_code END,
    available_at=input_stamp+CASE WHEN input_outcome='NOT_FOUND' THEN p.retry_delay ELSE p.reconcile_delay END,
    lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
  RETURN next_status;
END $$;

CREATE OR REPLACE FUNCTION fideleo_record_email_callback(input_tenant uuid,input_provider_key text,input_event_id text,
  input_status text,input_reference text,input_stamp timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; inserted integer; current_rank integer; incoming_rank integer;
BEGIN
  IF input_event_id IS NULL OR char_length(input_event_id) NOT BETWEEN 1 AND 300
    OR input_status NOT IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED')
    OR input_stamp IS NULL OR NOT isfinite(input_stamp)
  THEN RAISE EXCEPTION 'Invalid callback.' USING ERRCODE='P5001'; END IF;
  SELECT * INTO a FROM public.email_delivery_attempt WHERE tenant_id=input_tenant AND provider_key=input_provider_key FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.email_delivery_observation VALUES(gen_random_uuid(),a.tenant_id,a.id,'CALLBACK',input_event_id,
    input_status,input_reference,input_stamp) ON CONFLICT(tenant_id,provider_event_id) DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT; IF inserted=0 THEN RETURN false; END IF;
  current_rank:=CASE a.status WHEN 'ACCEPTED' THEN 1 WHEN 'DELIVERED' THEN 2
    WHEN 'BOUNCED' THEN 3 WHEN 'COMPLAINED' THEN 4 ELSE 0 END;
  incoming_rank:=CASE input_status WHEN 'ACCEPTED' THEN 1 WHEN 'DELIVERED' THEN 2
    WHEN 'BOUNCED' THEN 3 WHEN 'COMPLAINED' THEN 4 ELSE 0 END;
  IF incoming_rank>current_rank THEN
    UPDATE public.email_delivery_attempt SET status=input_status,provider_reference=input_reference,
      outcome_code=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
  END IF;
  IF input_status IN ('BOUNCED','COMPLAINED') THEN
    INSERT INTO public.email_delivery_suppression(
      tenant_id,membership_id,reason,source_attempt_id,source,provider_event_id,created_at,updated_at
    ) VALUES(
      a.tenant_id,a.membership_id,
      CASE input_status WHEN 'COMPLAINED' THEN 'COMPLAINT' ELSE 'BOUNCE' END,
      a.id,'CALLBACK',input_event_id,input_stamp,input_stamp
    ) ON CONFLICT(tenant_id,membership_id) DO UPDATE SET
      reason=CASE
        WHEN public.email_delivery_suppression.reason='COMPLAINT' THEN 'COMPLAINT'
        ELSE EXCLUDED.reason END,
      source_attempt_id=EXCLUDED.source_attempt_id,
      source=EXCLUDED.source,
      provider_event_id=EXCLUDED.provider_event_id,
      updated_at=EXCLUDED.updated_at;
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION fideleo_record_resend_email_callback(
  input_account uuid,
  input_reference text,
  input_event_id text,
  input_status text,
  input_stamp timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
DECLARE mapped public.email_provider_delivery_identity; a public.email_delivery_attempt;
  inserted integer; current_rank integer; incoming_rank integer;
BEGIN
  IF input_account IS NULL OR input_reference IS NULL
    OR char_length(input_reference) NOT BETWEEN 1 AND 300
    OR input_event_id IS NULL OR char_length(input_event_id) NOT BETWEEN 1 AND 300
    OR input_status NOT IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED')
    OR input_stamp IS NULL OR NOT isfinite(input_stamp)
  THEN RAISE EXCEPTION 'Invalid Resend callback.' USING ERRCODE='P5001'; END IF;
  SELECT * INTO mapped FROM public.email_provider_delivery_identity
    WHERE provider_name='RESEND' AND provider_account_key=input_account
      AND provider_reference=input_reference;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO a FROM public.email_delivery_attempt
    WHERE tenant_id=mapped.tenant_id AND id=mapped.attempt_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.email_delivery_observation VALUES(
    gen_random_uuid(),a.tenant_id,a.id,'CALLBACK',input_event_id,input_status,input_reference,input_stamp
  ) ON CONFLICT(tenant_id,provider_event_id) DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT; IF inserted=0 THEN RETURN false; END IF;
  current_rank:=CASE a.status WHEN 'ACCEPTED' THEN 1 WHEN 'DELIVERED' THEN 2
    WHEN 'BOUNCED' THEN 3 WHEN 'COMPLAINED' THEN 4 ELSE 0 END;
  incoming_rank:=CASE input_status WHEN 'ACCEPTED' THEN 1 WHEN 'DELIVERED' THEN 2
    WHEN 'BOUNCED' THEN 3 WHEN 'COMPLAINED' THEN 4 ELSE 0 END;
  IF incoming_rank>current_rank THEN
    UPDATE public.email_delivery_attempt SET status=input_status,provider_reference=input_reference,
      outcome_code=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
  END IF;
  IF input_status IN ('BOUNCED','COMPLAINED') THEN
    INSERT INTO public.email_delivery_suppression(
      tenant_id,membership_id,reason,source_attempt_id,source,provider_event_id,created_at,updated_at
    ) VALUES(
      a.tenant_id,a.membership_id,
      CASE input_status WHEN 'COMPLAINED' THEN 'COMPLAINT' ELSE 'BOUNCE' END,
      a.id,'CALLBACK',input_event_id,input_stamp,input_stamp
    ) ON CONFLICT(tenant_id,membership_id) DO UPDATE SET
      reason=CASE
        WHEN public.email_delivery_suppression.reason='COMPLAINT' THEN 'COMPLAINT'
        ELSE EXCLUDED.reason END,
      source_attempt_id=EXCLUDED.source_attempt_id,
      source=EXCLUDED.source,
      provider_event_id=EXCLUDED.provider_event_id,
      updated_at=EXCLUDED.updated_at;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION fideleo_record_resend_email_callback(uuid,text,text,text,timestamptz)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_record_resend_email_callback(uuid,text,text,text,timestamptz)
  TO fideleo_worker;
