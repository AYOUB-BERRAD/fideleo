CREATE TABLE activity (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  store_id uuid NOT NULL,
  program_version_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('VISIT', 'PURCHASE')),
  source text NOT NULL CHECK (source IN ('STAFF', 'POS')),
  source_ref text NOT NULL CHECK (
    char_length(source_ref) BETWEEN 1 AND 200
    AND source_ref = btrim(source_ref)
    AND source_ref !~ '[[:cntrl:]]'
  ),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('RECEIVED', 'ACCEPTED', 'REJECTED')),
  observed_minor bigint,
  currency text,
  unit text NOT NULL CHECK (unit IN ('POINTS', 'VISITS')),
  earned_quantity bigint NOT NULL CHECK (earned_quantity > 0),
  CONSTRAINT activity_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT activity_tenant_source_ref_key UNIQUE (tenant_id, source, source_ref),
  CONSTRAINT activity_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT activity_store_fkey FOREIGN KEY (tenant_id, store_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT activity_program_version_fkey FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT activity_timestamps_check CHECK (received_at >= occurred_at),
  CONSTRAINT activity_source_shape_check CHECK (
    (source = 'STAFF' AND kind = 'VISIT' AND observed_minor IS NULL AND currency IS NULL)
    OR
    (source = 'POS' AND kind = 'PURCHASE' AND observed_minor > 0 AND currency ~ '^[A-Z]{3}$')
  )
);

CREATE INDEX activity_membership_occurred_idx
  ON activity (tenant_id, membership_id, occurred_at, id);

CREATE FUNCTION fideleo_activity_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Activity history is immutable.' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER activity_immutable
BEFORE UPDATE OR DELETE ON activity
FOR EACH ROW EXECUTE FUNCTION fideleo_activity_immutable();

CREATE FUNCTION fideleo_insert_accepted_activity(
  input_id uuid,
  input_tenant_id uuid,
  input_membership_id uuid,
  input_store_id uuid,
  input_program_version_id uuid,
  input_kind text,
  input_source text,
  input_source_ref text,
  input_occurred_at timestamptz,
  input_received_at timestamptz,
  input_observed_minor bigint,
  input_currency text,
  input_unit text,
  input_earned_quantity bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  version_mode text;
  calculated_earned_quantity bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Activity scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_id IS NULL OR input_membership_id IS NULL OR input_store_id IS NULL
    OR input_program_version_id IS NULL OR input_received_at < input_occurred_at
    OR input_source_ref IS NULL OR char_length(input_source_ref) NOT BETWEEN 1 AND 200
    OR input_source_ref IS DISTINCT FROM btrim(input_source_ref)
    OR input_source_ref ~ '[[:cntrl:]]' OR input_earned_quantity <= 0
    OR input_unit NOT IN ('POINTS', 'VISITS')
    OR NOT (
      (input_source = 'STAFF' AND input_kind = 'VISIT'
        AND input_observed_minor IS NULL AND input_currency IS NULL)
      OR
      (input_source = 'POS' AND input_kind = 'PURCHASE'
        AND input_observed_minor > 0 AND input_currency ~ '^[A-Z]{3}$')
    )
  THEN
    RAISE EXCEPTION 'Activity input is invalid.' USING ERRCODE = 'P2901';
  END IF;

  PERFORM 1 FROM public.membership
  WHERE tenant_id = input_tenant_id AND id = input_membership_id AND status = 'ACTIVE'
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership is not eligible.' USING ERRCODE = 'P2902';
  END IF;

  PERFORM 1 FROM public.store
  WHERE tenant_id = input_tenant_id AND id = input_store_id AND status = 'ACTIVE'
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Store is not operational.' USING ERRCODE = 'P2903';
  END IF;

  SELECT version.mode INTO version_mode
  FROM public.program_version version
  JOIN public.loyalty_program program
    ON program.tenant_id = version.tenant_id AND program.id = version.program_id
  WHERE version.tenant_id = input_tenant_id
    AND version.id = input_program_version_id
    AND version.status IN ('PUBLISHED', 'RETIRED')
    AND version.published_at <= input_occurred_at
    AND version.effective_from <= input_occurred_at
    AND (version.retired_at IS NULL OR input_occurred_at < version.retired_at)
    AND program.status = 'ACTIVE'
  FOR KEY SHARE OF version, program;
  IF version_mode IS NULL OR version_mode IS DISTINCT FROM input_unit THEN
    RAISE EXCEPTION 'Published program version is not available.' USING ERRCODE = 'P2904';
  END IF;

  SELECT CASE version_mode
    WHEN 'POINTS' THEN sum((rule.config ->> 'units')::bigint)
    WHEN 'VISITS' THEN count(*)::bigint
  END
  INTO calculated_earned_quantity
  FROM public.earning_rule rule
  WHERE rule.tenant_id = input_tenant_id
    AND rule.program_version_id = input_program_version_id
    AND rule.trigger = 'QUALIFYING_ACTIVITY';
  IF calculated_earned_quantity IS NULL
    OR calculated_earned_quantity IS DISTINCT FROM input_earned_quantity
  THEN
    RAISE EXCEPTION 'Activity gain does not match the published rules.' USING ERRCODE = 'P2901';
  END IF;

  INSERT INTO public.activity (
    id, tenant_id, membership_id, store_id, program_version_id, kind, source, source_ref,
    occurred_at, received_at, status, observed_minor, currency, unit, earned_quantity
  ) VALUES (
    input_id, input_tenant_id, input_membership_id, input_store_id, input_program_version_id,
    input_kind, input_source, input_source_ref, input_occurred_at, input_received_at, 'ACCEPTED',
    input_observed_minor, input_currency, input_unit, input_earned_quantity
  )
  ON CONFLICT (tenant_id, source, source_ref) DO NOTHING;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION fideleo_activity_commit_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.program_version version
    JOIN public.loyalty_account account
      ON account.tenant_id = NEW.tenant_id
      AND account.membership_id = NEW.membership_id
      AND account.program_id = version.program_id
      AND account.unit = NEW.unit
    JOIN public.ledger_entry entry
      ON entry.tenant_id = account.tenant_id
      AND entry.account_id = account.id
      AND entry.entry_kind = 'CREDIT'
      AND entry.quantity = NEW.earned_quantity
      AND entry.source_key = 'activity:' || NEW.id::text
      AND entry.occurred_at = NEW.occurred_at
    JOIN public.outbox_event event
      ON event.tenant_id = NEW.tenant_id
      AND event.aggregate_type = 'activity'
      AND event.aggregate_id = NEW.id
      AND event.aggregate_version = 1
      AND event.event_type = 'activity.accepted'
      AND event.event_version = 1
      AND event.payload ->> 'activityId' = NEW.id::text
      AND event.payload ->> 'membershipId' = NEW.membership_id::text
      AND event.payload ->> 'storeId' = NEW.store_id::text
      AND event.payload ->> 'programVersionId' = NEW.program_version_id::text
      AND event.payload ->> 'unit' = NEW.unit
      AND event.payload ->> 'ledgerEntryId' = entry.id::text
      AND event.payload ->> 'accountId' = account.id::text
      AND event.payload ->> 'earnedQuantity' = NEW.earned_quantity::text
    WHERE NEW.status = 'ACCEPTED'
      AND version.tenant_id = NEW.tenant_id AND version.id = NEW.program_version_id
  ) THEN
    RAISE EXCEPTION 'Accepted Activity requires its ledger credit and durable event.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER activity_commit_integrity
AFTER INSERT ON activity DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_activity_commit_integrity();

CREATE FUNCTION fideleo_activity_ledger_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  activity_id uuid;
BEGIN
  IF NEW.source_key ~ '^activity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    activity_id := substring(NEW.source_key FROM 10)::uuid;
    IF NOT EXISTS (
      SELECT 1
      FROM public.activity value
      JOIN public.program_version version
        ON version.tenant_id = value.tenant_id AND version.id = value.program_version_id
      JOIN public.loyalty_account account
        ON account.tenant_id = value.tenant_id
        AND account.id = NEW.account_id
        AND account.membership_id = value.membership_id
        AND account.program_id = version.program_id
        AND account.unit = value.unit
      WHERE value.tenant_id = NEW.tenant_id
        AND value.id = activity_id
        AND value.status = 'ACCEPTED'
        AND NEW.entry_kind = 'CREDIT'
        AND value.earned_quantity = NEW.quantity
        AND value.occurred_at = NEW.occurred_at
    ) THEN
      RAISE EXCEPTION 'Activity ledger credit requires its accepted Activity.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER activity_ledger_integrity
AFTER INSERT ON ledger_entry DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_activity_ledger_integrity();

CREATE FUNCTION fideleo_complete_idempotent_replay(
  input_tenant_id uuid,
  input_reservation_token uuid,
  input_original_record_id uuid,
  input_activity_id uuid,
  input_completed_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_record public.idempotency_record%ROWTYPE;
  original_record public.idempotency_record%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_activity_id IS NULL
    OR input_completed_at IS NULL
  THEN
    RAISE EXCEPTION 'Idempotency replay scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO current_record FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id AND reservation_token = input_reservation_token
    AND status = 'PROCESSING' FOR UPDATE;
  SELECT * INTO original_record FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id AND id = input_original_record_id
    AND status = 'COMPLETED' FOR SHARE;
  IF current_record.id IS NULL OR original_record.id IS NULL
    OR current_record.command_name IS DISTINCT FROM original_record.command_name
    OR original_record.result IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM public.outbox_event
      WHERE tenant_id = input_tenant_id AND idempotency_record_id = original_record.id
        AND aggregate_type = 'activity' AND aggregate_id = input_activity_id
        AND aggregate_version = 1 AND event_type = 'activity.accepted'
    )
  THEN
    RAISE EXCEPTION 'Idempotency source replay is not available.' USING ERRCODE = 'P3102';
  END IF;
  UPDATE public.idempotency_record
  SET status = 'COMPLETED', result = original_record.result,
      updated_at = input_completed_at, completed_at = input_completed_at
  WHERE id = current_record.id;
  RETURN original_record.result;
END;
$$;

-- FID-29 has no downstream consumer yet. Keep its event durable without inventing a fake delivery.
CREATE OR REPLACE FUNCTION fideleo_append_outbox_event(
  input_tenant_id uuid, input_reservation_token uuid, input_event_id uuid,
  input_event_type text, input_event_version integer, input_aggregate_type text,
  input_aggregate_id uuid, input_aggregate_version bigint, input_occurred_at timestamptz,
  input_recorded_at timestamptz, input_correlation_id uuid, input_causation_id uuid,
  input_actor_ref text, input_payload jsonb, input_delivery_ids uuid[],
  input_consumer_names text[], input_created_at timestamptz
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
  THEN RAISE EXCEPTION 'Outbox scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO command_record FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id AND reservation_token = input_reservation_token
    AND status = 'PROCESSING' FOR UPDATE;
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
    OR consumer_count <> COALESCE(array_length(input_delivery_ids, 1), 0)
    OR EXISTS (SELECT 1 FROM unnest(input_consumer_names) consumer
      WHERE consumer IS NULL OR consumer !~ '^[a-z0-9._-]{1,100}$')
    OR (SELECT count(*) FROM unnest(input_consumer_names) consumer)
      <> (SELECT count(DISTINCT consumer) FROM unnest(input_consumer_names) consumer)
  THEN RAISE EXCEPTION 'Outbox event is invalid.' USING ERRCODE = 'P3103'; END IF;
  INSERT INTO public.outbox_event (
    id, tenant_id, idempotency_record_id, event_type, event_version, aggregate_type,
    aggregate_id, aggregate_version, occurred_at, recorded_at, correlation_id,
    causation_id, actor_ref, payload, created_at
  ) VALUES (
    input_event_id, input_tenant_id, command_record.id, input_event_type, input_event_version,
    input_aggregate_type, input_aggregate_id, input_aggregate_version, input_occurred_at,
    input_recorded_at, input_correlation_id, input_causation_id, input_actor_ref,
    input_payload, input_created_at
  ) ON CONFLICT (tenant_id, aggregate_type, aggregate_id, aggregate_version, event_type)
    DO NOTHING RETURNING * INTO existing_event;
  IF NOT FOUND THEN
    SELECT * INTO existing_event FROM public.outbox_event
    WHERE tenant_id = input_tenant_id AND aggregate_type = input_aggregate_type
      AND aggregate_id = input_aggregate_id AND aggregate_version = input_aggregate_version
      AND event_type = input_event_type;
    IF existing_event.id IS DISTINCT FROM input_event_id
      OR existing_event.idempotency_record_id IS DISTINCT FROM command_record.id
      OR existing_event.event_version IS DISTINCT FROM input_event_version
      OR existing_event.payload IS DISTINCT FROM input_payload
    THEN RAISE EXCEPTION 'Outbox logical event conflicts with existing content.' USING ERRCODE = 'P3103';
    END IF;
  END IF;
  INSERT INTO public.outbox_delivery (
    id, tenant_id, event_id, consumer_name, status, attempt_count, available_at,
    lease_owner, lease_expires_at, enqueued_at, completed_at, last_error_code, created_at, updated_at
  ) SELECT delivery_id, input_tenant_id, existing_event.id, consumer_name,
    'PENDING', 0, input_created_at, NULL, NULL, NULL, NULL, NULL, input_created_at, input_created_at
  FROM unnest(input_delivery_ids, input_consumer_names) pair(delivery_id, consumer_name)
  ON CONFLICT (event_id, consumer_name) DO NOTHING;
  RETURN existing_event.id;
END;
$$;

ALTER TABLE activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity FORCE ROW LEVEL SECURITY;
CREATE POLICY activity_business_policy ON activity
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

GRANT SELECT ON activity TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON activity FROM fideleo_app;
REVOKE ALL ON FUNCTION fideleo_insert_accepted_activity(uuid, uuid, uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, bigint, text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_insert_accepted_activity(uuid, uuid, uuid, uuid, uuid, text, text, text, timestamptz, timestamptz, bigint, text, text, bigint) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_complete_idempotent_replay(uuid, uuid, uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_complete_idempotent_replay(uuid, uuid, uuid, uuid, timestamptz) TO fideleo_app;
ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
