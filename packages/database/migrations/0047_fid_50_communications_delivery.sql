-- FID-50 Phase A: provider-neutral, internal delivery control plane.
-- No provider credentials, endpoint, message address or message body are stored here.
CREATE TABLE email_delivery_policy (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE RESTRICT,
  channel text NOT NULL DEFAULT 'EMAIL' CHECK(channel='EMAIL'),
  enabled boolean NOT NULL DEFAULT false,
  provider_mode text NOT NULL DEFAULT 'NONE' CHECK(provider_mode IN ('NONE','SIMULATOR')),
  timezone text,
  quiet_start time,
  quiet_end time,
  daily_cap integer CHECK(daily_cap BETWEEN 1 AND 1000),
  rolling_cap integer CHECK(rolling_cap BETWEEN 1 AND 5000),
  rolling_window interval NOT NULL DEFAULT interval '7 days'
    CHECK(rolling_window BETWEEN interval '1 day' AND interval '31 days'),
  max_attempts integer NOT NULL DEFAULT 3 CHECK(max_attempts BETWEEN 1 AND 10),
  retry_delay interval NOT NULL DEFAULT interval '5 minutes'
    CHECK(retry_delay BETWEEN interval '1 second' AND interval '1 day'),
  reconcile_delay interval NOT NULL DEFAULT interval '1 minute'
    CHECK(reconcile_delay BETWEEN interval '1 second' AND interval '1 day'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((quiet_start IS NULL)=(quiet_end IS NULL)),
  CHECK(NOT enabled OR (provider_mode='SIMULATOR' AND timezone IS NOT NULL
    AND daily_cap IS NOT NULL AND rolling_cap IS NOT NULL))
);

CREATE TABLE email_delivery_attempt (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  campaign_version integer NOT NULL,
  membership_id uuid NOT NULL,
  provider_key text NOT NULL CHECK(char_length(provider_key) BETWEEN 1 AND 300),
  status text NOT NULL CHECK(status IN ('QUEUED','READY','UNKNOWN','ACCEPTED','DELIVERED','BOUNCED','BLOCKED')),
  send_attempts integer NOT NULL DEFAULT 0 CHECK(send_attempts BETWEEN 0 AND 10),
  available_at timestamptz NOT NULL,
  lease_owner uuid,
  lease_expires_at timestamptz,
  fencing_token bigint NOT NULL DEFAULT 0 CHECK(fencing_token>=0),
  consent_sequence bigint,
  provider_reference text CHECK(provider_reference IS NULL OR char_length(provider_reference)<=300),
  outcome_code text CHECK(outcome_code IS NULL OR outcome_code ~ '^[A-Z0-9_]{1,80}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,campaign_id,campaign_version,membership_id),
  UNIQUE(provider_key),
  FOREIGN KEY(tenant_id) REFERENCES email_delivery_policy(tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY(tenant_id,campaign_id,campaign_version)
    REFERENCES campaign_version(tenant_id,campaign_id,version) ON DELETE RESTRICT,
  FOREIGN KEY(tenant_id,membership_id) REFERENCES membership(tenant_id,id) ON DELETE RESTRICT,
  CHECK((lease_owner IS NULL)=(lease_expires_at IS NULL))
);
CREATE INDEX email_delivery_attempt_due
  ON email_delivery_attempt(available_at,id)
  WHERE status IN ('QUEUED','READY','UNKNOWN');

CREATE TABLE email_delivery_quota_reservation (
  attempt_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('RESERVED','COMMITTED','RELEASED')),
  reserved_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,attempt_id) REFERENCES email_delivery_attempt(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(tenant_id,membership_id) REFERENCES membership(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX email_delivery_quota_member
  ON email_delivery_quota_reservation(tenant_id,membership_id,reserved_at)
  WHERE state IN ('RESERVED','COMMITTED');

CREATE TABLE email_delivery_observation (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  source text NOT NULL CHECK(source IN ('SEND','RECONCILE','CALLBACK')),
  provider_event_id text,
  observed_status text NOT NULL CHECK(observed_status IN ('ACCEPTED','DELIVERED','BOUNCED')),
  provider_reference text CHECK(provider_reference IS NULL OR char_length(provider_reference)<=300),
  observed_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,attempt_id) REFERENCES email_delivery_attempt(tenant_id,id) ON DELETE RESTRICT,
  UNIQUE(tenant_id,provider_event_id)
);

ALTER TABLE email_delivery_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_policy FORCE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_attempt ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_attempt FORCE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_quota_reservation ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_quota_reservation FORCE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_observation ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_delivery_observation FORCE ROW LEVEL SECURITY;
CREATE POLICY email_delivery_policy_tenant ON email_delivery_policy
  USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY email_delivery_attempt_tenant ON email_delivery_attempt
  USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY email_delivery_quota_tenant ON email_delivery_quota_reservation
  USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
CREATE POLICY email_delivery_observation_tenant ON email_delivery_observation
  USING(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL)
  WITH CHECK(tenant_id=fideleo_current_tenant_id() AND fideleo_current_customer_id() IS NULL);
REVOKE ALL ON email_delivery_policy,email_delivery_attempt,email_delivery_quota_reservation,email_delivery_observation
  FROM PUBLIC,fideleo_app,fideleo_worker;
CREATE TRIGGER email_delivery_observation_immutable BEFORE UPDATE OR DELETE ON email_delivery_observation
  FOR EACH ROW EXECUTE FUNCTION fideleo_customer_note_audit_immutable();

CREATE FUNCTION fideleo_claim_email_deliveries(input_owner uuid,input_stamp timestamptz,input_lease_ms integer,input_limit integer)
RETURNS TABLE(id uuid,tenant_id uuid,campaign_id uuid,campaign_version integer,membership_id uuid,
  provider_key text,fencing_token bigint,action text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF input_owner IS NULL OR input_stamp IS NULL OR NOT isfinite(input_stamp)
    OR input_lease_ms NOT BETWEEN 1000 AND 600000 OR input_limit NOT BETWEEN 1 AND 100
  THEN RAISE EXCEPTION 'Invalid delivery claim.' USING ERRCODE='P5001'; END IF;

  INSERT INTO public.email_delivery_attempt(id,tenant_id,campaign_id,campaign_version,membership_id,
    provider_key,status,available_at,created_at,updated_at)
  SELECT gen_random_uuid(),r.tenant_id,r.campaign_id,r.version,r.membership_id,
    'email:'||r.tenant_id::text||':'||r.campaign_id::text||':'||r.version::text||':'||r.membership_id::text,
    'QUEUED',input_stamp,input_stamp,input_stamp
  FROM public.campaign_recipient r
  JOIN public.campaign c ON c.tenant_id=r.tenant_id AND c.id=r.campaign_id AND c.version=r.version
  JOIN public.email_delivery_policy p ON p.tenant_id=r.tenant_id AND p.enabled AND p.provider_mode='SIMULATOR'
  WHERE c.status='PREPARED' AND r.status='PREPARED'
    AND NOT EXISTS (
      SELECT 1 FROM public.email_delivery_attempt existing
      WHERE existing.tenant_id=r.tenant_id AND existing.campaign_id=r.campaign_id
        AND existing.campaign_version=r.version AND existing.membership_id=r.membership_id
    )
  ORDER BY c.prepared_at,c.id,r.membership_id LIMIT input_limit
  ON CONFLICT(tenant_id,campaign_id,campaign_version,membership_id) DO NOTHING;

  RETURN QUERY WITH selected AS (
    SELECT a.id FROM public.email_delivery_attempt a
    WHERE a.status IN ('QUEUED','READY','UNKNOWN') AND a.available_at<=input_stamp
      AND (a.lease_expires_at IS NULL OR a.lease_expires_at<=input_stamp)
    ORDER BY a.available_at,a.id FOR UPDATE SKIP LOCKED LIMIT input_limit
  ), changed AS (
    UPDATE public.email_delivery_attempt a SET lease_owner=input_owner,
      lease_expires_at=input_stamp+(input_lease_ms*interval '1 millisecond'),
      fencing_token=a.fencing_token+1,updated_at=input_stamp
    FROM selected s WHERE a.id=s.id
    RETURNING a.id,a.tenant_id,a.campaign_id,a.campaign_version,a.membership_id,a.provider_key,
      a.fencing_token,a.status
  ) SELECT c.id,c.tenant_id,c.campaign_id,c.campaign_version,c.membership_id,c.provider_key,c.fencing_token,
      CASE WHEN c.status='QUEUED' THEN 'ADMIT' ELSE 'RECONCILE' END
    FROM changed c ORDER BY c.id;
END $$;
REVOKE ALL ON FUNCTION fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer) TO fideleo_worker;

CREATE FUNCTION fideleo_admit_email_delivery(input_id uuid,input_owner uuid,input_fence bigint,input_stamp timestamptz)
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
  -- Match FID-25/49 lifecycle lock order. A consent withdrawal that already owns the
  -- Membership lock commits before the fresh decision is read below.
  PERFORM x.id FROM public.customer x JOIN public.membership m ON m.customer_id=x.id
    WHERE m.tenant_id=a.tenant_id AND m.id=a.membership_id FOR SHARE OF x;
  PERFORM m.id FROM public.membership m WHERE m.tenant_id=a.tenant_id AND m.id=a.membership_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM public.membership m JOIN public.customer x ON x.id=m.customer_id
    WHERE m.tenant_id=a.tenant_id AND m.id=a.membership_id AND m.status='ACTIVE' AND x.status='ACTIVE')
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
REVOKE ALL ON FUNCTION fideleo_admit_email_delivery(uuid,uuid,bigint,timestamptz) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_admit_email_delivery(uuid,uuid,bigint,timestamptz) TO fideleo_worker;

CREATE FUNCTION fideleo_complete_email_send(input_id uuid,input_owner uuid,input_fence bigint,input_stamp timestamptz,
  input_outcome text,input_observed_status text,input_reference text,input_code text,input_retryable boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; p public.email_delivery_policy; next_status text;
BEGIN
  SELECT * INTO a FROM public.email_delivery_attempt WHERE id=input_id FOR UPDATE;
  IF FOUND AND a.status IN ('ACCEPTED','DELIVERED','BOUNCED') AND a.fencing_token=input_fence
    AND (a.lease_owner IS NULL OR a.lease_owner=input_owner)
  THEN RETURN a.status; END IF;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status<>'READY'
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  SELECT * INTO p FROM public.email_delivery_policy WHERE tenant_id=a.tenant_id;
  IF input_outcome='OBSERVED' AND input_observed_status IN ('ACCEPTED','DELIVERED','BOUNCED') THEN
    next_status:=input_observed_status;
    INSERT INTO public.email_delivery_observation VALUES(gen_random_uuid(),a.tenant_id,a.id,'SEND',NULL,
      input_observed_status,input_reference,input_stamp);
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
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
REVOKE ALL ON FUNCTION fideleo_complete_email_send(uuid,uuid,bigint,timestamptz,text,text,text,text,boolean) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_complete_email_send(uuid,uuid,bigint,timestamptz,text,text,text,text,boolean) TO fideleo_worker;

CREATE FUNCTION fideleo_complete_email_reconciliation(input_id uuid,input_owner uuid,input_fence bigint,input_stamp timestamptz,
  input_outcome text,input_observed_status text,input_reference text,input_code text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; p public.email_delivery_policy; next_status text;
BEGIN
  SELECT * INTO a FROM public.email_delivery_attempt WHERE id=input_id FOR UPDATE;
  IF FOUND AND a.status IN ('ACCEPTED','DELIVERED','BOUNCED') AND a.fencing_token=input_fence
    AND (a.lease_owner IS NULL OR a.lease_owner=input_owner)
  THEN RETURN a.status; END IF;
  IF NOT FOUND OR a.lease_owner IS DISTINCT FROM input_owner OR a.fencing_token<>input_fence
    OR a.lease_expires_at<=input_stamp OR a.status NOT IN ('READY','UNKNOWN')
  THEN RAISE EXCEPTION 'Stale delivery lease.' USING ERRCODE='P5002'; END IF;
  SELECT * INTO p FROM public.email_delivery_policy WHERE tenant_id=a.tenant_id;
  IF input_outcome='OBSERVED' AND input_observed_status IN ('ACCEPTED','DELIVERED','BOUNCED') THEN
    next_status:=input_observed_status;
    INSERT INTO public.email_delivery_observation VALUES(gen_random_uuid(),a.tenant_id,a.id,'RECONCILE',NULL,
      input_observed_status,input_reference,input_stamp);
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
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
REVOKE ALL ON FUNCTION fideleo_complete_email_reconciliation(uuid,uuid,bigint,timestamptz,text,text,text,text) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_complete_email_reconciliation(uuid,uuid,bigint,timestamptz,text,text,text,text) TO fideleo_worker;

CREATE FUNCTION fideleo_record_email_callback(input_tenant uuid,input_provider_key text,input_event_id text,
  input_status text,input_reference text,input_stamp timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.email_delivery_attempt; inserted integer;
BEGIN
  IF input_event_id IS NULL OR char_length(input_event_id) NOT BETWEEN 1 AND 300
    OR input_status NOT IN ('ACCEPTED','DELIVERED','BOUNCED') OR input_stamp IS NULL OR NOT isfinite(input_stamp)
  THEN RAISE EXCEPTION 'Invalid callback.' USING ERRCODE='P5001'; END IF;
  SELECT * INTO a FROM public.email_delivery_attempt WHERE tenant_id=input_tenant AND provider_key=input_provider_key FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.email_delivery_observation VALUES(gen_random_uuid(),a.tenant_id,a.id,'CALLBACK',input_event_id,
    input_status,input_reference,input_stamp) ON CONFLICT(tenant_id,provider_event_id) DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT; IF inserted=0 THEN RETURN false; END IF;
  IF a.status NOT IN ('DELIVERED','BOUNCED') AND (a.status<>'ACCEPTED' OR input_status<>'ACCEPTED') THEN
    UPDATE public.email_delivery_attempt SET status=input_status,provider_reference=input_reference,
      outcome_code=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=input_stamp WHERE id=a.id;
    UPDATE public.email_delivery_quota_reservation SET state='COMMITTED',updated_at=input_stamp WHERE attempt_id=a.id;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION fideleo_record_email_callback(uuid,text,text,text,text,timestamptz) FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_record_email_callback(uuid,text,text,text,text,timestamptz) TO fideleo_worker;
