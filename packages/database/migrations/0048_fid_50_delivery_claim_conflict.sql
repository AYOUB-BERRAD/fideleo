-- FID-50: disambiguate the conflict action in the bounded delivery claim function.
-- 0047 is immutable; this replacement preserves its pagination anti-join.
CREATE OR REPLACE FUNCTION fideleo_claim_email_deliveries(
  input_owner uuid,
  input_stamp timestamptz,
  input_lease_ms integer,
  input_limit integer
)
RETURNS TABLE(
  id uuid,
  tenant_id uuid,
  campaign_id uuid,
  campaign_version integer,
  membership_id uuid,
  provider_key text,
  fencing_token bigint,
  action text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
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
  ON CONFLICT DO NOTHING;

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

REVOKE ALL ON FUNCTION fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)
  TO fideleo_worker;
