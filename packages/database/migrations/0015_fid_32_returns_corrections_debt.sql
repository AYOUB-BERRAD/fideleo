CREATE TABLE activity_reversal (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  activity_id uuid NOT NULL,
  account_id uuid NOT NULL,
  ledger_entry_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('RETURN', 'CORRECTION')),
  source_ref text NOT NULL CHECK (
    char_length(source_ref) BETWEEN 1 AND 200
    AND source_ref = btrim(source_ref)
    AND source_ref !~ '[[:cntrl:]]'
  ),
  quantity bigint NOT NULL CHECK (quantity > 0),
  reason text NOT NULL CHECK (
    char_length(reason) BETWEEN 1 AND 500
    AND reason = btrim(reason)
    AND reason !~ '[[:cntrl:]]'
  ),
  actor_ref text NOT NULL CHECK (
    char_length(actor_ref) BETWEEN 1 AND 200
    AND actor_ref = btrim(actor_ref)
    AND actor_ref !~ '[[:cntrl:]]'
  ),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  CONSTRAINT activity_reversal_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT activity_reversal_tenant_source_ref_key UNIQUE (tenant_id, source_ref),
  CONSTRAINT activity_reversal_tenant_ledger_entry_key UNIQUE (tenant_id, ledger_entry_id),
  CONSTRAINT activity_reversal_activity_fkey
    FOREIGN KEY (tenant_id, activity_id)
    REFERENCES activity(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT activity_reversal_account_fkey
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT activity_reversal_ledger_entry_fkey
    FOREIGN KEY (tenant_id, ledger_entry_id)
    REFERENCES ledger_entry(tenant_id, id) ON DELETE RESTRICT
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT activity_reversal_timestamps_check CHECK (recorded_at >= occurred_at)
);

CREATE INDEX activity_reversal_activity_recorded_idx
  ON activity_reversal (tenant_id, activity_id, recorded_at, id);

CREATE FUNCTION fideleo_activity_reversal_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Activity reversal history is append-only.'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER activity_reversal_append_only
BEFORE UPDATE OR DELETE ON activity_reversal
FOR EACH ROW EXECUTE FUNCTION fideleo_activity_reversal_append_only();

CREATE FUNCTION fideleo_insert_activity_reversal(
  input_id uuid,
  input_tenant_id uuid,
  input_activity_id uuid,
  input_account_id uuid,
  input_ledger_entry_id uuid,
  input_kind text,
  input_source_ref text,
  input_quantity bigint,
  input_reason text,
  input_actor_ref text,
  input_occurred_at timestamptz,
  input_recorded_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  source_activity public.activity%ROWTYPE;
  source_account public.loyalty_account%ROWTYPE;
  reversed_quantity bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Activity reversal scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_id IS NULL OR input_activity_id IS NULL OR input_account_id IS NULL
    OR input_ledger_entry_id IS NULL OR input_kind NOT IN ('RETURN', 'CORRECTION')
    OR input_source_ref IS NULL OR char_length(input_source_ref) NOT BETWEEN 1 AND 200
    OR input_source_ref IS DISTINCT FROM btrim(input_source_ref)
    OR input_source_ref ~ '[[:cntrl:]]'
    OR input_quantity IS NULL OR input_quantity <= 0
    OR input_reason IS NULL OR char_length(input_reason) NOT BETWEEN 1 AND 500
    OR input_reason IS DISTINCT FROM btrim(input_reason) OR input_reason ~ '[[:cntrl:]]'
    OR input_actor_ref IS NULL OR char_length(input_actor_ref) NOT BETWEEN 1 AND 200
    OR input_actor_ref IS DISTINCT FROM btrim(input_actor_ref)
    OR input_actor_ref ~ '[[:cntrl:]]'
    OR input_occurred_at IS NULL OR input_recorded_at IS NULL
    OR input_recorded_at < input_occurred_at
  THEN
    RAISE EXCEPTION 'Activity reversal input is invalid.' USING ERRCODE = 'P3201';
  END IF;

  -- Every compensation locks its account before its Activity. This serializes both the
  -- account projection and the cumulative bound without relying on application timing.
  SELECT account.* INTO source_account
  FROM public.activity source
  JOIN public.program_version version
    ON version.tenant_id = source.tenant_id AND version.id = source.program_version_id
  JOIN public.loyalty_account account
    ON account.tenant_id = source.tenant_id
   AND account.membership_id = source.membership_id
   AND account.program_id = version.program_id
   AND account.unit = source.unit
  WHERE source.tenant_id = input_tenant_id
    AND source.id = input_activity_id
    AND source.status = 'ACCEPTED'
    AND account.id = input_account_id
  FOR UPDATE OF account;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Accepted Activity or loyalty account was not found.' USING ERRCODE = 'P3203';
  END IF;

  SELECT * INTO source_activity
  FROM public.activity
  WHERE tenant_id = input_tenant_id AND id = input_activity_id AND status = 'ACCEPTED'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Accepted Activity was not found.' USING ERRCODE = 'P3203';
  END IF;

  SELECT COALESCE(sum(quantity), 0)::bigint INTO reversed_quantity
  FROM public.activity_reversal
  WHERE tenant_id = input_tenant_id AND activity_id = input_activity_id;
  IF input_quantity > source_activity.earned_quantity - reversed_quantity THEN
    RAISE EXCEPTION 'Cumulative reversal exceeds the Activity gain.' USING ERRCODE = 'P3202';
  END IF;

  INSERT INTO public.activity_reversal (
    id, tenant_id, activity_id, account_id, ledger_entry_id, kind, source_ref,
    quantity, reason, actor_ref, occurred_at, recorded_at
  ) VALUES (
    input_id, input_tenant_id, input_activity_id, input_account_id, input_ledger_entry_id,
    input_kind, input_source_ref, input_quantity, input_reason, input_actor_ref,
    input_occurred_at, input_recorded_at
  )
  ON CONFLICT (tenant_id, source_ref) DO NOTHING;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION fideleo_activity_reversal_commit_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.activity source
    JOIN public.program_version version
      ON version.tenant_id = source.tenant_id AND version.id = source.program_version_id
    JOIN public.loyalty_account account
      ON account.tenant_id = source.tenant_id
     AND account.id = NEW.account_id
     AND account.membership_id = source.membership_id
     AND account.program_id = version.program_id
     AND account.unit = source.unit
    JOIN public.ledger_entry entry
      ON entry.tenant_id = NEW.tenant_id
     AND entry.id = NEW.ledger_entry_id
     AND entry.account_id = NEW.account_id
     AND entry.entry_kind = 'DEBIT'
     AND entry.quantity = -NEW.quantity
     AND entry.source_key = 'adjustment:' || NEW.id::text
     AND entry.occurred_at = NEW.occurred_at
     AND entry.recorded_at = NEW.recorded_at
    JOIN public.outbox_event event
      ON event.tenant_id = NEW.tenant_id
     AND event.aggregate_type = 'activity-reversal'
     AND event.aggregate_id = NEW.id
     AND event.aggregate_version = 1
     AND event.event_type = 'loyalty.adjusted'
     AND event.event_version = 1
     AND event.actor_ref = NEW.actor_ref
     AND event.payload ->> 'adjustmentId' = NEW.id::text
     AND event.payload ->> 'activityId' = NEW.activity_id::text
     AND event.payload ->> 'accountId' = NEW.account_id::text
     AND event.payload ->> 'ledgerEntryId' = NEW.ledger_entry_id::text
     AND event.payload ->> 'kind' = NEW.kind
     AND event.payload ->> 'unit' = source.unit
     AND event.payload ->> 'quantity' = NEW.quantity::text
     AND event.payload ->> 'balance' = account.balance::text
     AND event.payload ->> 'available' = GREATEST(account.balance, 0)::text
     AND event.payload ->> 'debt' = GREATEST(-account.balance, 0)::text
     AND NOT event.payload ? 'reason'
    WHERE source.tenant_id = NEW.tenant_id
      AND source.id = NEW.activity_id
      AND source.status = 'ACCEPTED'
      AND source.earned_quantity >= (
        SELECT COALESCE(sum(total.quantity), 0)
        FROM public.activity_reversal total
        WHERE total.tenant_id = NEW.tenant_id AND total.activity_id = NEW.activity_id
      )
  ) THEN
    RAISE EXCEPTION 'Activity reversal requires its exact debit and durable event.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER activity_reversal_commit_integrity
AFTER INSERT ON activity_reversal DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_activity_reversal_commit_integrity();

CREATE FUNCTION fideleo_adjustment_ledger_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  reversal_id uuid;
BEGIN
  IF NEW.source_key LIKE 'adjustment:%' THEN
    IF NEW.source_key !~* '^adjustment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Adjustment ledger source is invalid.' USING ERRCODE = 'check_violation';
    END IF;
    reversal_id := substring(NEW.source_key FROM 12)::uuid;
    IF NOT EXISTS (
      SELECT 1
      FROM public.activity_reversal reversal
      WHERE reversal.tenant_id = NEW.tenant_id
        AND reversal.id = reversal_id
        AND reversal.account_id = NEW.account_id
        AND reversal.ledger_entry_id = NEW.id
        AND NEW.entry_kind = 'DEBIT'
        AND NEW.quantity = -reversal.quantity
        AND NEW.occurred_at = reversal.occurred_at
        AND NEW.recorded_at = reversal.recorded_at
    ) THEN
      RAISE EXCEPTION 'Adjustment debit requires its exact Activity reversal.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER adjustment_ledger_integrity
AFTER INSERT ON ledger_entry DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_adjustment_ledger_integrity();

-- FID-30 remains the only posting primitive. FID-32 narrows it so only a validated
-- adjustment-shaped debit may create a negative projection; the deferred trigger above then
-- requires the corresponding reversal.
CREATE OR REPLACE FUNCTION fideleo_post_loyalty_entry(
  input_tenant_id uuid,
  input_entry_id uuid,
  input_account_id uuid,
  input_entry_kind text,
  input_quantity bigint,
  input_source_key text,
  input_occurred_at timestamptz,
  input_recorded_at timestamptz
)
RETURNS TABLE (
  entry_id uuid,
  account_balance bigint,
  account_version bigint,
  entry_recorded_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  locked_account public.loyalty_account%ROWTYPE;
  existing_entry public.ledger_entry%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Loyalty posting scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_entry_kind NOT IN ('CREDIT', 'DEBIT')
    OR input_quantity = 0
    OR (input_entry_kind = 'CREDIT' AND input_quantity < 0)
    OR (input_entry_kind = 'DEBIT' AND input_quantity > 0)
    OR input_source_key IS NULL
    OR char_length(input_source_key) NOT BETWEEN 1 AND 200
    OR input_source_key IS DISTINCT FROM btrim(input_source_key)
    OR input_source_key ~ '[[:cntrl:]]'
    OR input_occurred_at IS NULL
    OR input_recorded_at IS NULL
    OR input_recorded_at < input_occurred_at
  THEN
    RAISE EXCEPTION 'Loyalty entry input is invalid.' USING ERRCODE = 'P3001';
  END IF;

  SELECT * INTO locked_account
  FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT * INTO existing_entry
  FROM public.ledger_entry
  WHERE tenant_id = input_tenant_id
    AND account_id = input_account_id
    AND source_key = input_source_key;
  IF FOUND THEN
    IF existing_entry.entry_kind IS DISTINCT FROM input_entry_kind
      OR existing_entry.quantity IS DISTINCT FROM input_quantity
      OR existing_entry.occurred_at IS DISTINCT FROM input_occurred_at
    THEN
      RAISE EXCEPTION 'Ledger source key already has different content.' USING ERRCODE = 'P3002';
    END IF;
    RETURN QUERY SELECT existing_entry.id, locked_account.balance,
      locked_account.version, existing_entry.recorded_at;
    RETURN;
  END IF;

  IF input_entry_kind = 'DEBIT'
    AND locked_account.balance + input_quantity < 0
    AND input_source_key !~* '^adjustment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    RAISE EXCEPTION 'Only a validated loyalty adjustment may create debt.' USING ERRCODE = 'P3001';
  END IF;

  INSERT INTO public.ledger_entry (
    id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
  ) VALUES (
    input_entry_id, input_tenant_id, input_account_id, input_entry_kind,
    input_quantity, input_source_key, input_occurred_at, input_recorded_at
  );

  UPDATE public.loyalty_account
  SET balance = balance + input_quantity,
      version = version + 1,
      updated_at = input_recorded_at
  WHERE tenant_id = input_tenant_id AND id = input_account_id
  RETURNING * INTO locked_account;

  RETURN QUERY SELECT input_entry_id, locked_account.balance,
    locked_account.version, input_recorded_at;
END;
$$;

-- Source replay now supports both FID-29 Activity and FID-32 reversal aggregates.
CREATE OR REPLACE FUNCTION fideleo_complete_idempotent_replay(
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
        AND aggregate_id = input_activity_id
        AND aggregate_version = 1
        AND (
          (aggregate_type = 'activity' AND event_type = 'activity.accepted')
          OR (aggregate_type = 'activity-reversal' AND event_type = 'loyalty.adjusted')
        )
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

ALTER TABLE activity_reversal ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_reversal FORCE ROW LEVEL SECURITY;
CREATE POLICY activity_reversal_business_policy ON activity_reversal
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

GRANT SELECT ON activity_reversal TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON activity_reversal FROM fideleo_app;
REVOKE ALL ON FUNCTION fideleo_insert_activity_reversal(
  uuid, uuid, uuid, uuid, uuid, text, text, bigint, text, text, timestamptz, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_insert_activity_reversal(
  uuid, uuid, uuid, uuid, uuid, text, text, bigint, text, text, timestamptz, timestamptz
) TO fideleo_app;
ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
