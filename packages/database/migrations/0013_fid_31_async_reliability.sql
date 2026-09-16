CREATE TABLE idempotency_record (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  command_name text NOT NULL
    CHECK (char_length(command_name) BETWEEN 1 AND 100 AND command_name ~ '^[a-z0-9._-]+$'),
  idempotency_key text NOT NULL
    CHECK (
      char_length(idempotency_key) BETWEEN 1 AND 200
      AND idempotency_key = btrim(idempotency_key)
      AND idempotency_key !~ '[[:cntrl:]]'
    ),
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED')),
  reservation_token uuid NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  completed_at timestamptz,
  CONSTRAINT idempotency_record_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT idempotency_record_scope_key UNIQUE (tenant_id, command_name, idempotency_key),
  CONSTRAINT idempotency_record_state_check CHECK (
    (status = 'PROCESSING' AND result IS NULL AND completed_at IS NULL)
    OR (status = 'COMPLETED' AND result IS NOT NULL AND completed_at IS NOT NULL)
  ),
  CONSTRAINT idempotency_record_result_size_check
    CHECK (result IS NULL OR octet_length(result::text) <= 65536),
  CONSTRAINT idempotency_record_timestamps_check CHECK (
    updated_at >= created_at AND (completed_at IS NULL OR completed_at >= created_at)
  )
);

CREATE TABLE outbox_event (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  idempotency_record_id uuid NOT NULL,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 120),
  event_version integer NOT NULL CHECK (event_version > 0),
  aggregate_type text NOT NULL CHECK (char_length(aggregate_type) BETWEEN 1 AND 100),
  aggregate_id uuid NOT NULL,
  aggregate_version bigint NOT NULL CHECK (aggregate_version > 0),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  correlation_id uuid NOT NULL,
  causation_id uuid,
  actor_ref text NOT NULL
    CHECK (char_length(actor_ref) BETWEEN 1 AND 200 AND actor_ref !~ '[[:cntrl:]]'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL,
  CONSTRAINT outbox_event_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT outbox_event_idempotency_fkey
    FOREIGN KEY (tenant_id, idempotency_record_id)
    REFERENCES idempotency_record(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT outbox_event_logical_key
    UNIQUE (tenant_id, aggregate_type, aggregate_id, aggregate_version, event_type),
  CONSTRAINT outbox_event_timestamps_check CHECK (
    recorded_at >= occurred_at AND created_at >= recorded_at
  )
);

CREATE TABLE outbox_delivery (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  consumer_name text NOT NULL
    CHECK (char_length(consumer_name) BETWEEN 1 AND 100 AND consumer_name ~ '^[a-z0-9._-]+$'),
  status text NOT NULL CHECK (status IN ('PENDING', 'LEASED', 'ENQUEUED', 'COMPLETED')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL,
  lease_owner text,
  lease_expires_at timestamptz,
  enqueued_at timestamptz,
  completed_at timestamptz,
  last_error_code text
    CHECK (
      last_error_code IS NULL
      OR (char_length(last_error_code) BETWEEN 1 AND 80 AND last_error_code ~ '^[A-Z0-9_]+$')
    ),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT outbox_delivery_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT outbox_delivery_tenant_event_consumer_key UNIQUE (tenant_id, event_id, consumer_name),
  CONSTRAINT outbox_delivery_event_consumer_key UNIQUE (event_id, consumer_name),
  CONSTRAINT outbox_delivery_event_fkey
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES outbox_event(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT outbox_delivery_lease_check CHECK (
    (status = 'LEASED' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'LEASED' AND lease_owner IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT outbox_delivery_completion_check CHECK (
    (status = 'COMPLETED' AND completed_at IS NOT NULL)
    OR (status <> 'COMPLETED' AND completed_at IS NULL)
  ),
  CONSTRAINT outbox_delivery_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX outbox_delivery_due_idx
  ON outbox_delivery (available_at, created_at, id)
  WHERE status IN ('PENDING', 'LEASED', 'ENQUEUED');

CREATE TABLE consumer_receipt (
  event_id uuid NOT NULL,
  consumer_name text NOT NULL
    CHECK (char_length(consumer_name) BETWEEN 1 AND 100 AND consumer_name ~ '^[a-z0-9._-]+$'),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  receipt_token uuid NOT NULL,
  processed_at timestamptz,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (event_id, consumer_name),
  CONSTRAINT consumer_receipt_tenant_event_consumer_key UNIQUE (tenant_id, event_id, consumer_name),
  CONSTRAINT consumer_receipt_delivery_fkey
    FOREIGN KEY (tenant_id, event_id, consumer_name)
    REFERENCES outbox_delivery(tenant_id, event_id, consumer_name) ON DELETE RESTRICT,
  CONSTRAINT consumer_receipt_timestamps_check
    CHECK (processed_at IS NULL OR processed_at >= created_at)
);

CREATE FUNCTION fideleo_async_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Committed reliability history is append-only.'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER outbox_event_append_only
BEFORE UPDATE OR DELETE ON outbox_event
FOR EACH ROW EXECUTE FUNCTION fideleo_async_append_only();

CREATE TRIGGER consumer_receipt_no_delete
BEFORE DELETE ON consumer_receipt
FOR EACH ROW EXECUTE FUNCTION fideleo_async_append_only();

CREATE FUNCTION fideleo_begin_idempotent_command(
  input_tenant_id uuid,
  input_record_id uuid,
  input_command_name text,
  input_idempotency_key text,
  input_request_hash text,
  input_reservation_token uuid,
  input_now timestamptz
)
RETURNS TABLE (command_action text, reservation_token uuid, command_result jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  command_record public.idempotency_record%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Idempotency scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_record_id IS NULL OR input_reservation_token IS NULL OR input_now IS NULL
    OR input_command_name IS NULL OR input_command_name !~ '^[a-z0-9._-]{1,100}$'
    OR input_idempotency_key IS NULL OR char_length(input_idempotency_key) NOT BETWEEN 1 AND 200
    OR input_idempotency_key IS DISTINCT FROM btrim(input_idempotency_key)
    OR input_idempotency_key ~ '[[:cntrl:]]'
    OR input_request_hash IS NULL OR input_request_hash !~ '^[a-f0-9]{64}$'
  THEN
    RAISE EXCEPTION 'Idempotency input is invalid.' USING ERRCODE = 'P3103';
  END IF;

  INSERT INTO public.idempotency_record (
    id, tenant_id, command_name, idempotency_key, request_hash, status,
    reservation_token, result, created_at, updated_at, completed_at
  ) VALUES (
    input_record_id, input_tenant_id, input_command_name, input_idempotency_key,
    input_request_hash, 'PROCESSING', input_reservation_token, NULL, input_now, input_now, NULL
  )
  ON CONFLICT (tenant_id, command_name, idempotency_key) DO NOTHING
  RETURNING * INTO command_record;

  IF FOUND THEN
    RETURN QUERY SELECT 'EXECUTE'::text, command_record.reservation_token, NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO command_record
  FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id
    AND command_name = input_command_name
    AND idempotency_key = input_idempotency_key
  FOR UPDATE;

  IF command_record.request_hash IS DISTINCT FROM input_request_hash THEN
    RAISE EXCEPTION 'Idempotency key was reused with different content.' USING ERRCODE = 'P3101';
  END IF;
  IF command_record.status <> 'COMPLETED' OR command_record.result IS NULL THEN
    RAISE EXCEPTION 'Idempotency command is not replayable.' USING ERRCODE = 'P3102';
  END IF;
  RETURN QUERY SELECT 'REPLAY'::text, NULL::uuid, command_record.result;
END;
$$;

CREATE FUNCTION fideleo_append_outbox_event(
  input_tenant_id uuid,
  input_reservation_token uuid,
  input_event_id uuid,
  input_event_type text,
  input_event_version integer,
  input_aggregate_type text,
  input_aggregate_id uuid,
  input_aggregate_version bigint,
  input_occurred_at timestamptz,
  input_recorded_at timestamptz,
  input_correlation_id uuid,
  input_causation_id uuid,
  input_actor_ref text,
  input_payload jsonb,
  input_delivery_ids uuid[],
  input_consumer_names text[],
  input_created_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  command_record public.idempotency_record%ROWTYPE;
  existing_event public.outbox_event%ROWTYPE;
  consumer_count integer;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Outbox scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO command_record
  FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id
    AND reservation_token = input_reservation_token
    AND status = 'PROCESSING'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Idempotency reservation is invalid.' USING ERRCODE = 'P3103';
  END IF;

  consumer_count := COALESCE(array_length(input_consumer_names, 1), 0);
  IF input_event_id IS NULL OR input_aggregate_id IS NULL OR input_correlation_id IS NULL
    OR input_event_type IS NULL OR char_length(input_event_type) NOT BETWEEN 1 AND 120
    OR input_event_version IS NULL OR input_event_version <= 0
    OR input_aggregate_type IS NULL OR char_length(input_aggregate_type) NOT BETWEEN 1 AND 100
    OR input_aggregate_version IS NULL OR input_aggregate_version <= 0
    OR input_occurred_at IS NULL OR input_recorded_at IS NULL OR input_created_at IS NULL
    OR input_recorded_at < input_occurred_at OR input_created_at < input_recorded_at
    OR input_actor_ref IS NULL OR char_length(input_actor_ref) NOT BETWEEN 1 AND 200
    OR input_actor_ref ~ '[[:cntrl:]]'
    OR input_payload IS NULL OR jsonb_typeof(input_payload) <> 'object'
    OR consumer_count = 0
    OR consumer_count <> COALESCE(array_length(input_delivery_ids, 1), 0)
    OR EXISTS (
      SELECT 1 FROM unnest(input_consumer_names) consumer
      WHERE consumer IS NULL OR consumer !~ '^[a-z0-9._-]{1,100}$'
    )
    OR (SELECT count(*) FROM unnest(input_consumer_names) consumer)
      <> (SELECT count(DISTINCT consumer) FROM unnest(input_consumer_names) consumer)
  THEN
    RAISE EXCEPTION 'Outbox event is invalid.' USING ERRCODE = 'P3103';
  END IF;

  INSERT INTO public.outbox_event (
    id, tenant_id, idempotency_record_id, event_type, event_version,
    aggregate_type, aggregate_id, aggregate_version, occurred_at, recorded_at,
    correlation_id, causation_id, actor_ref, payload, created_at
  ) VALUES (
    input_event_id, input_tenant_id, command_record.id, input_event_type, input_event_version,
    input_aggregate_type, input_aggregate_id, input_aggregate_version, input_occurred_at,
    input_recorded_at, input_correlation_id, input_causation_id, input_actor_ref,
    input_payload, input_created_at
  )
  ON CONFLICT (tenant_id, aggregate_type, aggregate_id, aggregate_version, event_type) DO NOTHING
  RETURNING * INTO existing_event;

  IF NOT FOUND THEN
    SELECT * INTO existing_event
    FROM public.outbox_event
    WHERE tenant_id = input_tenant_id
      AND aggregate_type = input_aggregate_type
      AND aggregate_id = input_aggregate_id
      AND aggregate_version = input_aggregate_version
      AND event_type = input_event_type;
    IF existing_event.id IS DISTINCT FROM input_event_id
      OR existing_event.idempotency_record_id IS DISTINCT FROM command_record.id
      OR existing_event.event_version IS DISTINCT FROM input_event_version
      OR existing_event.payload IS DISTINCT FROM input_payload
    THEN
      RAISE EXCEPTION 'Outbox logical event conflicts with existing content.' USING ERRCODE = 'P3103';
    END IF;
  END IF;

  INSERT INTO public.outbox_delivery (
    id, tenant_id, event_id, consumer_name, status, attempt_count, available_at,
    lease_owner, lease_expires_at, enqueued_at, completed_at, last_error_code,
    created_at, updated_at
  )
  SELECT delivery_id, input_tenant_id, existing_event.id, consumer_name,
    'PENDING', 0, input_created_at, NULL, NULL, NULL, NULL, NULL,
    input_created_at, input_created_at
  FROM unnest(input_delivery_ids, input_consumer_names) pair(delivery_id, consumer_name)
  ON CONFLICT (event_id, consumer_name) DO NOTHING;

  RETURN existing_event.id;
END;
$$;

CREATE FUNCTION fideleo_complete_idempotent_command(
  input_tenant_id uuid,
  input_reservation_token uuid,
  input_result jsonb,
  input_completed_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  command_id uuid;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Idempotency completion scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_result IS NULL OR input_completed_at IS NULL
    OR octet_length(input_result::text) > 65536
  THEN
    RAISE EXCEPTION 'Idempotency result is invalid.' USING ERRCODE = 'P3103';
  END IF;

  SELECT id INTO command_id
  FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id
    AND reservation_token = input_reservation_token
    AND status = 'PROCESSING'
  FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.outbox_event
    WHERE tenant_id = input_tenant_id AND idempotency_record_id = command_id
  ) THEN
    RAISE EXCEPTION 'Idempotency command has no durable outbox event.' USING ERRCODE = 'P3103';
  END IF;

  UPDATE public.idempotency_record
  SET status = 'COMPLETED', result = input_result, updated_at = input_completed_at,
      completed_at = input_completed_at
  WHERE id = command_id;
END;
$$;

CREATE FUNCTION fideleo_claim_outbox_deliveries(
  input_lease_owner text,
  input_now timestamptz,
  input_lease_duration interval,
  input_limit integer
)
RETURNS TABLE (
  delivery_id uuid,
  event_id uuid,
  consumer_name text,
  tenant_id uuid,
  attempt_count integer,
  lease_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_lease_owner IS NULL OR input_lease_owner !~ '^[A-Za-z0-9._:-]{1,100}$'
    OR input_now IS NULL OR input_lease_duration < interval '1 second'
    OR input_lease_duration > interval '10 minutes'
    OR input_limit NOT BETWEEN 1 AND 100
  THEN
    RAISE EXCEPTION 'Delivery claim input is invalid.' USING ERRCODE = 'P3103';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT delivery.id
    FROM public.outbox_delivery delivery
    WHERE delivery.available_at <= input_now
      AND (
        delivery.status IN ('PENDING', 'ENQUEUED')
        OR (delivery.status = 'LEASED' AND delivery.lease_expires_at <= input_now)
      )
    ORDER BY delivery.available_at, delivery.created_at, delivery.id
    FOR UPDATE SKIP LOCKED
    LIMIT input_limit
  )
  UPDATE public.outbox_delivery delivery
  SET status = 'LEASED', lease_owner = input_lease_owner,
      lease_expires_at = input_now + input_lease_duration,
      attempt_count = delivery.attempt_count + 1, updated_at = input_now
  FROM candidates
  WHERE delivery.id = candidates.id
  RETURNING delivery.id, delivery.event_id, delivery.consumer_name, delivery.tenant_id,
    delivery.attempt_count, delivery.lease_expires_at;
END;
$$;

CREATE FUNCTION fideleo_mark_outbox_enqueued(
  input_delivery_id uuid,
  input_lease_owner text,
  input_now timestamptz,
  input_visible_again_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_now IS NULL OR input_visible_again_at <= input_now
    OR input_visible_again_at > input_now + interval '1 day'
  THEN
    RAISE EXCEPTION 'Delivery enqueue input is invalid.' USING ERRCODE = 'P3103';
  END IF;
  UPDATE public.outbox_delivery
  SET status = 'ENQUEUED', available_at = input_visible_again_at,
      lease_owner = NULL, lease_expires_at = NULL, enqueued_at = input_now,
      last_error_code = NULL, updated_at = input_now
  WHERE id = input_delivery_id AND status = 'LEASED'
    AND lease_owner = input_lease_owner AND lease_expires_at > input_now;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery lease was lost or expired.' USING ERRCODE = 'P3105';
  END IF;
END;
$$;

CREATE FUNCTION fideleo_retry_outbox_delivery(
  input_delivery_id uuid,
  input_lease_owner text,
  input_now timestamptz,
  input_available_at timestamptz,
  input_error_code text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_now IS NULL OR input_available_at < input_now
    OR input_available_at > input_now + interval '1 day'
    OR input_error_code IS NULL OR input_error_code !~ '^[A-Z0-9_]{1,80}$'
  THEN
    RAISE EXCEPTION 'Delivery retry input is invalid.' USING ERRCODE = 'P3103';
  END IF;
  UPDATE public.outbox_delivery
  SET status = 'PENDING', available_at = input_available_at,
      lease_owner = NULL, lease_expires_at = NULL, last_error_code = input_error_code,
      updated_at = input_now
  WHERE id = input_delivery_id AND status = 'LEASED'
    AND lease_owner = input_lease_owner AND lease_expires_at > input_now;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery lease was lost or expired.' USING ERRCODE = 'P3105';
  END IF;
END;
$$;

CREATE FUNCTION fideleo_prepare_event_consumption(
  input_event_id uuid,
  input_consumer_name text,
  input_receipt_token uuid,
  input_now timestamptz
)
RETURNS TABLE (
  already_processed boolean,
  tenant_id uuid,
  event_type text,
  event_version integer,
  aggregate_type text,
  aggregate_id uuid,
  aggregate_version bigint,
  occurred_at timestamptz,
  recorded_at timestamptz,
  correlation_id uuid,
  causation_id uuid,
  actor_ref text,
  payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  event_record public.outbox_event%ROWTYPE;
  delivery_record public.outbox_delivery%ROWTYPE;
BEGIN
  IF input_event_id IS NULL OR input_receipt_token IS NULL OR input_now IS NULL
    OR input_consumer_name IS NULL OR input_consumer_name !~ '^[a-z0-9._-]{1,100}$'
  THEN
    RAISE EXCEPTION 'Consumer input is invalid.' USING ERRCODE = 'P3103';
  END IF;

  SELECT * INTO delivery_record
  FROM public.outbox_delivery
  WHERE event_id = input_event_id AND consumer_name = input_consumer_name
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery is not available.' USING ERRCODE = 'P3104';
  END IF;

  SELECT * INTO event_record FROM public.outbox_event WHERE id = input_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event is invalid.' USING ERRCODE = 'P3103';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.consumer_receipt
    WHERE event_id = input_event_id AND consumer_name = input_consumer_name
      AND processed_at IS NOT NULL
  ) THEN
    UPDATE public.outbox_delivery
    SET status = 'COMPLETED', lease_owner = NULL, lease_expires_at = NULL,
        completed_at = COALESCE(completed_at, input_now), updated_at = input_now
    WHERE id = delivery_record.id AND status <> 'COMPLETED';
    RETURN QUERY SELECT true, event_record.tenant_id, event_record.event_type,
      event_record.event_version, event_record.aggregate_type, event_record.aggregate_id,
      event_record.aggregate_version, event_record.occurred_at, event_record.recorded_at,
      event_record.correlation_id, event_record.causation_id, event_record.actor_ref,
      event_record.payload;
    RETURN;
  END IF;

  INSERT INTO public.consumer_receipt (
    event_id, consumer_name, tenant_id, receipt_token, processed_at, created_at
  ) VALUES (
    input_event_id, input_consumer_name, event_record.tenant_id,
    input_receipt_token, NULL, input_now
  );

  RETURN QUERY SELECT false, event_record.tenant_id, event_record.event_type,
    event_record.event_version, event_record.aggregate_type, event_record.aggregate_id,
    event_record.aggregate_version, event_record.occurred_at, event_record.recorded_at,
    event_record.correlation_id, event_record.causation_id, event_record.actor_ref,
    event_record.payload;
END;
$$;

CREATE FUNCTION fideleo_complete_event_consumption(
  input_event_id uuid,
  input_consumer_name text,
  input_receipt_token uuid,
  input_processed_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  receipt_tenant_id uuid;
BEGIN
  UPDATE public.consumer_receipt
  SET processed_at = input_processed_at
  WHERE event_id = input_event_id AND consumer_name = input_consumer_name
    AND receipt_token = input_receipt_token AND processed_at IS NULL
  RETURNING tenant_id INTO receipt_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Consumer receipt reservation was lost.' USING ERRCODE = 'P3105';
  END IF;

  UPDATE public.outbox_delivery
  SET status = 'COMPLETED', lease_owner = NULL, lease_expires_at = NULL,
      completed_at = input_processed_at, updated_at = input_processed_at
  WHERE tenant_id = receipt_tenant_id AND event_id = input_event_id
    AND consumer_name = input_consumer_name;
END;
$$;

ALTER TABLE idempotency_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_record FORCE ROW LEVEL SECURITY;
CREATE POLICY idempotency_record_business_policy ON idempotency_record
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

ALTER TABLE outbox_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_event FORCE ROW LEVEL SECURITY;
CREATE POLICY outbox_event_business_policy ON outbox_event
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

ALTER TABLE outbox_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY outbox_delivery_business_policy ON outbox_delivery
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

ALTER TABLE consumer_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE consumer_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY consumer_receipt_business_policy ON consumer_receipt
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

GRANT SELECT ON idempotency_record, outbox_event, outbox_delivery, consumer_receipt TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON idempotency_record, outbox_event, outbox_delivery, consumer_receipt FROM fideleo_app;
REVOKE ALL ON idempotency_record, outbox_event, outbox_delivery, consumer_receipt FROM fideleo_worker;

REVOKE ALL ON FUNCTION fideleo_begin_idempotent_command(uuid, uuid, text, text, text, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_append_outbox_event(uuid, uuid, uuid, text, integer, text, uuid, bigint, timestamptz, timestamptz, uuid, uuid, text, jsonb, uuid[], text[], timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_complete_idempotent_command(uuid, uuid, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_begin_idempotent_command(uuid, uuid, text, text, text, uuid, timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_append_outbox_event(uuid, uuid, uuid, text, integer, text, uuid, bigint, timestamptz, timestamptz, uuid, uuid, text, jsonb, uuid[], text[], timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_complete_idempotent_command(uuid, uuid, jsonb, timestamptz) TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_claim_outbox_deliveries(text, timestamptz, interval, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_mark_outbox_enqueued(uuid, text, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_retry_outbox_delivery(uuid, text, timestamptz, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_prepare_event_consumption(uuid, text, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_complete_event_consumption(uuid, text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_claim_outbox_deliveries(text, timestamptz, interval, integer) TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_mark_outbox_enqueued(uuid, text, timestamptz, timestamptz) TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_retry_outbox_delivery(uuid, text, timestamptz, timestamptz, text) TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_prepare_event_consumption(uuid, text, uuid, timestamptz) TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_complete_event_consumption(uuid, text, uuid, timestamptz) TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_post_loyalty_entry(uuid, uuid, uuid, text, bigint, text, timestamptz, timestamptz) TO fideleo_worker;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
ALTER ROLE fideleo_worker NOSUPERUSER NOBYPASSRLS;
