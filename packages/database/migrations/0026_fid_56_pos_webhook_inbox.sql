-- FID-56: provider-neutral signed POS ingress and durable inbox.

CREATE TABLE pos_connection (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  provider_key text NOT NULL,
  name text NOT NULL,
  primary_secret_ref text NOT NULL,
  secondary_secret_ref text,
  secondary_secret_valid_until timestamptz,
  status text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT pos_connection_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT pos_connection_provider_name_key UNIQUE (tenant_id, provider_key, name),
  CONSTRAINT pos_connection_provider_key_check CHECK (
    char_length(provider_key) BETWEEN 1 AND 80
    AND provider_key = btrim(provider_key)
    AND provider_key !~ '[[:cntrl:]]'
  ),
  CONSTRAINT pos_connection_name_check CHECK (
    char_length(name) BETWEEN 1 AND 120
    AND name = btrim(name)
    AND name !~ '[[:cntrl:]]'
  ),
  CONSTRAINT pos_connection_primary_secret_ref_check CHECK (
    primary_secret_ref ~ '^POS_WEBHOOK_SECRET_[A-Z0-9_]{1,160}$'
  ),
  CONSTRAINT pos_connection_secondary_secret_check CHECK (
    (secondary_secret_ref IS NULL AND secondary_secret_valid_until IS NULL)
    OR (
      secondary_secret_ref ~ '^POS_WEBHOOK_SECRET_[A-Z0-9_]{1,160}$'
      AND secondary_secret_valid_until IS NOT NULL
      AND secondary_secret_ref <> primary_secret_ref
    )
  ),
  CONSTRAINT pos_connection_status_check CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  CONSTRAINT pos_connection_timestamps_check CHECK (updated_at >= created_at)
);

CREATE TABLE pos_inbox (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL,
  external_event_id text NOT NULL,
  event_type text NOT NULL,
  payload_hash char(64) NOT NULL,
  event_payload jsonb NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL,
  quarantined_at timestamptz,
  quarantine_reason text,
  CONSTRAINT pos_inbox_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT pos_inbox_connection_event_key
    UNIQUE (tenant_id, connection_id, external_event_id),
  CONSTRAINT pos_inbox_connection_fkey
    FOREIGN KEY (tenant_id, connection_id)
    REFERENCES pos_connection(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT pos_inbox_external_event_id_check CHECK (
    char_length(external_event_id) BETWEEN 1 AND 200
    AND external_event_id = btrim(external_event_id)
    AND external_event_id !~ '[[:cntrl:]]'
  ),
  CONSTRAINT pos_inbox_event_type_check CHECK (
    event_type IN ('SaleObserved', 'VisitObserved', 'SaleReversed')
  ),
  CONSTRAINT pos_inbox_payload_hash_check CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT pos_inbox_event_payload_check CHECK (
    jsonb_typeof(event_payload) = 'object'
    AND event_payload ->> 'eventId' = external_event_id
    AND event_payload ->> 'type' = event_type
  ),
  CONSTRAINT pos_inbox_status_check CHECK (status IN ('RECEIVED', 'QUARANTINED')),
  CONSTRAINT pos_inbox_quarantine_check CHECK (
    (status = 'RECEIVED' AND quarantined_at IS NULL AND quarantine_reason IS NULL)
    OR (
      status = 'QUARANTINED'
      AND quarantined_at IS NOT NULL
      AND quarantine_reason = 'PAYLOAD_HASH_CONFLICT'
    )
  )
);

CREATE INDEX pos_inbox_received_idx
  ON pos_inbox (tenant_id, status, received_at, id);

CREATE TABLE pos_inbox_conflict (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  inbox_id uuid NOT NULL,
  conflicting_payload_hash char(64) NOT NULL,
  observed_at timestamptz NOT NULL,
  reason text NOT NULL,
  CONSTRAINT pos_inbox_conflict_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT pos_inbox_conflict_inbox_hash_key
    UNIQUE (tenant_id, inbox_id, conflicting_payload_hash),
  CONSTRAINT pos_inbox_conflict_inbox_fkey
    FOREIGN KEY (tenant_id, inbox_id)
    REFERENCES pos_inbox(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT pos_inbox_conflict_hash_check CHECK (
    conflicting_payload_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT pos_inbox_conflict_reason_check CHECK (reason = 'PAYLOAD_HASH_CONFLICT')
);

CREATE TABLE pos_ingress_rate_bucket (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  window_seconds integer NOT NULL,
  request_count integer NOT NULL,
  CONSTRAINT pos_ingress_rate_bucket_pkey
    PRIMARY KEY (tenant_id, connection_id, window_start, window_seconds),
  CONSTRAINT pos_ingress_rate_bucket_connection_fkey
    FOREIGN KEY (tenant_id, connection_id)
    REFERENCES pos_connection(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT pos_ingress_rate_bucket_window_check CHECK (window_seconds BETWEEN 1 AND 3600),
  CONSTRAINT pos_ingress_rate_bucket_count_check CHECK (request_count >= 1)
);

CREATE INDEX pos_ingress_rate_bucket_expiry_idx
  ON pos_ingress_rate_bucket (window_start, window_seconds);

CREATE FUNCTION fideleo_pos_tenant_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'POS tenant ownership is immutable.' USING ERRCODE = 'P5601';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER pos_connection_tenant_immutable
BEFORE UPDATE ON pos_connection
FOR EACH ROW EXECUTE FUNCTION fideleo_pos_tenant_immutable();

CREATE TRIGGER pos_inbox_tenant_immutable
BEFORE UPDATE ON pos_inbox
FOR EACH ROW EXECUTE FUNCTION fideleo_pos_tenant_immutable();

CREATE TRIGGER pos_inbox_conflict_tenant_immutable
BEFORE UPDATE ON pos_inbox_conflict
FOR EACH ROW EXECUTE FUNCTION fideleo_pos_tenant_immutable();

CREATE TRIGGER pos_ingress_rate_bucket_tenant_immutable
BEFORE UPDATE ON pos_ingress_rate_bucket
FOR EACH ROW EXECUTE FUNCTION fideleo_pos_tenant_immutable();

CREATE FUNCTION fideleo_resolve_active_pos_connection(input_connection_id uuid)
RETURNS TABLE (
  connection_id uuid,
  tenant_id uuid,
  primary_secret_ref text,
  secondary_secret_ref text,
  secondary_secret_valid_until timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
  SELECT connection.id, connection.tenant_id, connection.primary_secret_ref,
         connection.secondary_secret_ref, connection.secondary_secret_valid_until
  FROM public.pos_connection connection
  JOIN public.tenant tenant ON tenant.id = connection.tenant_id
  WHERE connection.id = input_connection_id
    AND connection.status = 'ACTIVE'
    AND tenant.status = 'ACTIVE'
$$;

CREATE FUNCTION fideleo_consume_pos_ingress_quota(
  input_tenant_id uuid,
  input_connection_id uuid,
  input_received_at timestamptz,
  input_window_seconds integer,
  input_request_limit integer
)
RETURNS TABLE (outcome text, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  bucket_start timestamptz;
  updated_count integer;
  retry_seconds integer;
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id
    OR input_received_at IS NULL
    OR input_window_seconds NOT BETWEEN 1 AND 3600
    OR input_request_limit NOT BETWEEN 1 AND 10000
  THEN
    RAISE EXCEPTION 'POS ingress quota context is invalid.' USING ERRCODE = 'P5601';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.pos_connection connection
    JOIN public.tenant tenant ON tenant.id = connection.tenant_id
    WHERE connection.id = input_connection_id
      AND connection.tenant_id = input_tenant_id
      AND connection.status = 'ACTIVE'
      AND tenant.status = 'ACTIVE'
  ) THEN
    RETURN QUERY SELECT 'UNAUTHORIZED'::text, 0;
    RETURN;
  END IF;

  bucket_start := to_timestamp(
    floor(extract(epoch FROM input_received_at) / input_window_seconds) * input_window_seconds
  );

  INSERT INTO public.pos_ingress_rate_bucket (
    tenant_id, connection_id, window_start, window_seconds, request_count
  ) VALUES (
    input_tenant_id, input_connection_id, bucket_start, input_window_seconds, 1
  )
  ON CONFLICT (tenant_id, connection_id, window_start, window_seconds)
  DO UPDATE SET request_count = public.pos_ingress_rate_bucket.request_count + 1
  WHERE public.pos_ingress_rate_bucket.request_count < input_request_limit
  RETURNING request_count INTO updated_count;

  IF updated_count IS NULL THEN
    retry_seconds := greatest(
      1,
      ceil(extract(epoch FROM (bucket_start + make_interval(secs => input_window_seconds) - input_received_at)))::integer
    );
    RETURN QUERY SELECT 'RATE_LIMITED'::text, retry_seconds;
  ELSE
    RETURN QUERY SELECT 'ALLOWED'::text, 0;
  END IF;
END;
$$;

CREATE FUNCTION fideleo_receive_pos_event(
  input_tenant_id uuid,
  input_connection_id uuid,
  input_inbox_id uuid,
  input_conflict_id uuid,
  input_external_event_id text,
  input_event_type text,
  input_payload_hash text,
  input_event_payload jsonb,
  input_received_at timestamptz
)
RETURNS TABLE (inbox_id uuid, outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_inbox public.pos_inbox%ROWTYPE;
  inserted_id uuid;
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id
    OR input_inbox_id IS NULL
    OR input_conflict_id IS NULL
    OR input_external_event_id IS NULL
    OR char_length(input_external_event_id) NOT BETWEEN 1 AND 200
    OR input_external_event_id IS DISTINCT FROM btrim(input_external_event_id)
    OR input_external_event_id ~ '[[:cntrl:]]'
    OR input_event_type NOT IN ('SaleObserved', 'VisitObserved', 'SaleReversed')
    OR input_payload_hash !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(input_event_payload) IS DISTINCT FROM 'object'
    OR input_event_payload ->> 'eventId' IS DISTINCT FROM input_external_event_id
    OR input_event_payload ->> 'type' IS DISTINCT FROM input_event_type
    OR input_received_at IS NULL
  THEN
    RAISE EXCEPTION 'POS inbox candidate is invalid.' USING ERRCODE = 'P5602';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.pos_connection connection
    JOIN public.tenant tenant ON tenant.id = connection.tenant_id
    WHERE connection.id = input_connection_id
      AND connection.tenant_id = input_tenant_id
      AND connection.status = 'ACTIVE'
      AND tenant.status = 'ACTIVE'
  ) THEN
    RETURN QUERY SELECT NULL::uuid, 'UNAUTHORIZED'::text;
    RETURN;
  END IF;

  INSERT INTO public.pos_inbox (
    id, tenant_id, connection_id, external_event_id, event_type, payload_hash,
    event_payload, received_at, status, quarantined_at, quarantine_reason
  ) VALUES (
    input_inbox_id, input_tenant_id, input_connection_id, input_external_event_id,
    input_event_type, input_payload_hash, input_event_payload, input_received_at,
    'RECEIVED', NULL, NULL
  )
  ON CONFLICT (tenant_id, connection_id, external_event_id) DO NOTHING
  RETURNING id INTO inserted_id;

  IF inserted_id IS NOT NULL THEN
    RETURN QUERY SELECT inserted_id, 'RECEIVED'::text;
    RETURN;
  END IF;

  SELECT * INTO current_inbox
  FROM public.pos_inbox inbox
  WHERE inbox.tenant_id = input_tenant_id
    AND inbox.connection_id = input_connection_id
    AND inbox.external_event_id = input_external_event_id
  FOR UPDATE;

  IF current_inbox.payload_hash = input_payload_hash THEN
    RETURN QUERY SELECT current_inbox.id,
      CASE WHEN current_inbox.status = 'QUARANTINED' THEN 'QUARANTINED' ELSE 'DUPLICATE' END;
    RETURN;
  END IF;

  INSERT INTO public.pos_inbox_conflict (
    id, tenant_id, inbox_id, conflicting_payload_hash, observed_at, reason
  ) VALUES (
    input_conflict_id, input_tenant_id, current_inbox.id, input_payload_hash,
    input_received_at, 'PAYLOAD_HASH_CONFLICT'
  )
  ON CONFLICT ON CONSTRAINT pos_inbox_conflict_inbox_hash_key DO NOTHING;

  UPDATE public.pos_inbox
  SET status = 'QUARANTINED',
      quarantined_at = COALESCE(quarantined_at, input_received_at),
      quarantine_reason = 'PAYLOAD_HASH_CONFLICT'
  WHERE tenant_id = input_tenant_id AND id = current_inbox.id;

  RETURN QUERY SELECT current_inbox.id, 'QUARANTINED'::text;
END;
$$;

ALTER TABLE pos_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_connection FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_connection_tenant_policy ON pos_connection
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

ALTER TABLE pos_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_inbox_tenant_policy ON pos_inbox
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

ALTER TABLE pos_inbox_conflict ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_inbox_conflict FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_inbox_conflict_tenant_policy ON pos_inbox_conflict
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

ALTER TABLE pos_ingress_rate_bucket ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_ingress_rate_bucket FORCE ROW LEVEL SECURITY;
CREATE POLICY pos_ingress_rate_bucket_tenant_policy ON pos_ingress_rate_bucket
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

REVOKE ALL ON pos_connection, pos_inbox, pos_inbox_conflict, pos_ingress_rate_bucket FROM PUBLIC;
REVOKE ALL ON pos_connection, pos_inbox, pos_inbox_conflict, pos_ingress_rate_bucket FROM fideleo_app;
REVOKE ALL ON pos_connection, pos_inbox, pos_inbox_conflict, pos_ingress_rate_bucket FROM fideleo_worker;

REVOKE ALL ON FUNCTION fideleo_pos_tenant_immutable() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_resolve_active_pos_connection(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_consume_pos_ingress_quota(uuid, uuid, timestamptz, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_receive_pos_event(uuid, uuid, uuid, uuid, text, text, text, jsonb, timestamptz) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION fideleo_resolve_active_pos_connection(uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_consume_pos_ingress_quota(uuid, uuid, timestamptz, integer, integer) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_receive_pos_event(uuid, uuid, uuid, uuid, text, text, text, jsonb, timestamptz) TO fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
ALTER ROLE fideleo_worker NOSUPERUSER NOBYPASSRLS;
