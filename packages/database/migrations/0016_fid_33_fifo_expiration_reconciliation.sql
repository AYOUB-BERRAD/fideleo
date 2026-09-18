-- FID-33 keeps the ledger as the accounting source of truth. Lots, allocations and holds are
-- append-only operational projections maintained only by the narrow functions below.

ALTER TABLE program_version
  DROP CONSTRAINT program_version_expires_after_days_fid_28_check;
ALTER TABLE program_version
  ADD CONSTRAINT program_version_expires_after_days_fid_33_check
  CHECK (expires_after_days IS NULL OR expires_after_days BETWEEN 1 AND 36500);

GRANT UPDATE (expires_after_days) ON program_version TO fideleo_app;

CREATE TABLE point_lot (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  credit_entry_id uuid NOT NULL,
  granted_quantity bigint NOT NULL CHECK (granted_quantity > 0),
  expires_at timestamptz,
  created_at timestamptz NOT NULL,
  CONSTRAINT point_lot_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT point_lot_tenant_credit_entry_key UNIQUE (tenant_id, credit_entry_id),
  CONSTRAINT point_lot_account_fkey FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT point_lot_credit_fkey FOREIGN KEY (tenant_id, credit_entry_id)
    REFERENCES ledger_entry(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX point_lot_fifo_idx
  ON point_lot (tenant_id, account_id, expires_at ASC NULLS LAST, created_at, id);

CREATE TABLE ledger_allocation (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  debit_entry_id uuid NOT NULL,
  point_lot_id uuid NOT NULL,
  quantity bigint NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL,
  CONSTRAINT ledger_allocation_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT ledger_allocation_debit_lot_key
    UNIQUE (tenant_id, debit_entry_id, point_lot_id),
  CONSTRAINT ledger_allocation_account_fkey FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT ledger_allocation_debit_fkey FOREIGN KEY (tenant_id, debit_entry_id)
    REFERENCES ledger_entry(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT ledger_allocation_lot_fkey FOREIGN KEY (tenant_id, point_lot_id)
    REFERENCES point_lot(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX ledger_allocation_lot_idx
  ON ledger_allocation (tenant_id, point_lot_id, created_at, id);

CREATE TABLE loyalty_hold (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  source_key text NOT NULL CHECK (
    char_length(source_key) BETWEEN 1 AND 200
    AND source_key = btrim(source_key)
    AND source_key !~ '[[:cntrl:]]'
  ),
  quantity bigint NOT NULL CHECK (quantity > 0),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'RELEASED', 'EXPIRED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  released_at timestamptz,
  expired_at timestamptz,
  CONSTRAINT loyalty_hold_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loyalty_hold_source_key UNIQUE (tenant_id, account_id, source_key),
  CONSTRAINT loyalty_hold_account_fkey FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loyalty_hold_lifecycle_check CHECK (
    expires_at > created_at
    AND updated_at >= created_at
    AND (
      (status = 'ACTIVE' AND released_at IS NULL AND expired_at IS NULL)
      OR (status = 'RELEASED' AND released_at IS NOT NULL AND expired_at IS NULL
          AND released_at >= created_at)
      OR (status = 'EXPIRED' AND released_at IS NULL AND expired_at IS NOT NULL
          AND expired_at >= expires_at)
    )
  )
);

CREATE INDEX loyalty_hold_due_idx
  ON loyalty_hold (expires_at, tenant_id, account_id, id) WHERE status = 'ACTIVE';

CREATE TABLE loyalty_hold_allocation (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  hold_id uuid NOT NULL,
  point_lot_id uuid NOT NULL,
  quantity bigint NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL,
  CONSTRAINT loyalty_hold_allocation_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loyalty_hold_allocation_hold_lot_key UNIQUE (tenant_id, hold_id, point_lot_id),
  CONSTRAINT loyalty_hold_allocation_account_fkey FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loyalty_hold_allocation_hold_fkey FOREIGN KEY (tenant_id, hold_id)
    REFERENCES loyalty_hold(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loyalty_hold_allocation_lot_fkey FOREIGN KEY (tenant_id, point_lot_id)
    REFERENCES point_lot(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX loyalty_hold_allocation_lot_idx
  ON loyalty_hold_allocation (tenant_id, point_lot_id, created_at, id);

-- This append-only history is the authoritative order in which FIFO operations acquired the
-- account lock. Timestamps remain business/audit data; sequence is the serialization order.
CREATE TABLE loyalty_fifo_operation (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  operation_kind text NOT NULL CHECK (
    operation_kind IN (
      'CREDIT', 'DEBIT', 'ADJUSTMENT', 'EXPIRATION',
      'HOLD', 'HOLD_RELEASE', 'HOLD_EXPIRE'
    )
  ),
  resource_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT loyalty_fifo_operation_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loyalty_fifo_operation_account_sequence_key
    UNIQUE (tenant_id, account_id, sequence),
  CONSTRAINT loyalty_fifo_operation_resource_key
    UNIQUE (tenant_id, account_id, operation_kind, resource_id),
  CONSTRAINT loyalty_fifo_operation_account_fkey FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX loyalty_fifo_operation_resource_idx
  ON loyalty_fifo_operation (tenant_id, account_id, resource_id);

CREATE FUNCTION fideleo_fifo_projection_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'FIFO projection history is append-only.' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER point_lot_append_only
BEFORE UPDATE OR DELETE ON point_lot
FOR EACH ROW EXECUTE FUNCTION fideleo_fifo_projection_append_only();
CREATE TRIGGER ledger_allocation_append_only
BEFORE UPDATE OR DELETE ON ledger_allocation
FOR EACH ROW EXECUTE FUNCTION fideleo_fifo_projection_append_only();
CREATE TRIGGER loyalty_hold_allocation_append_only
BEFORE UPDATE OR DELETE ON loyalty_hold_allocation
FOR EACH ROW EXECUTE FUNCTION fideleo_fifo_projection_append_only();
CREATE TRIGGER loyalty_fifo_operation_append_only
BEFORE UPDATE OR DELETE ON loyalty_fifo_operation
FOR EACH ROW EXECUTE FUNCTION fideleo_fifo_projection_append_only();

CREATE FUNCTION fideleo_loyalty_hold_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Loyalty hold history cannot be deleted.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.account_id IS DISTINCT FROM OLD.account_id
    OR NEW.source_key IS DISTINCT FROM OLD.source_key
    OR NEW.quantity IS DISTINCT FROM OLD.quantity
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Loyalty hold structural fields are immutable.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'ACTIVE' OR NEW.status NOT IN ('RELEASED', 'EXPIRED') THEN
    RAISE EXCEPTION 'Loyalty hold transition is invalid.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER loyalty_hold_guard
BEFORE UPDATE OR DELETE ON loyalty_hold
FOR EACH ROW EXECUTE FUNCTION fideleo_loyalty_hold_guard();

CREATE FUNCTION fideleo_point_lot_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ledger_entry entry
    WHERE entry.tenant_id = NEW.tenant_id
      AND entry.id = NEW.credit_entry_id
      AND entry.account_id = NEW.account_id
      AND entry.entry_kind = 'CREDIT'
      AND entry.quantity = NEW.granted_quantity
      AND entry.recorded_at = NEW.created_at
  ) THEN
    RAISE EXCEPTION 'Point lot requires its exact positive credit.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER point_lot_integrity
AFTER INSERT ON point_lot DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_point_lot_integrity();

CREATE FUNCTION fideleo_ledger_allocation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  debit_total bigint;
  lot_total bigint;
  debit_quantity bigint;
  lot_quantity bigint;
  protected_total bigint;
BEGIN
  SELECT -entry.quantity INTO debit_quantity
  FROM public.ledger_entry entry
  WHERE entry.tenant_id = NEW.tenant_id AND entry.id = NEW.debit_entry_id
    AND entry.account_id = NEW.account_id AND entry.entry_kind = 'DEBIT';
  SELECT lot.granted_quantity INTO lot_quantity
  FROM public.point_lot lot
  WHERE lot.tenant_id = NEW.tenant_id AND lot.id = NEW.point_lot_id
    AND lot.account_id = NEW.account_id
  FOR UPDATE;
  IF debit_quantity IS NULL OR lot_quantity IS NULL THEN
    RAISE EXCEPTION 'Ledger allocation tenant/account relation is invalid.'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT COALESCE(sum(quantity), 0)::bigint INTO debit_total
  FROM public.ledger_allocation
  WHERE tenant_id = NEW.tenant_id AND debit_entry_id = NEW.debit_entry_id;
  SELECT COALESCE(sum(quantity), 0)::bigint INTO lot_total
  FROM public.ledger_allocation
  WHERE tenant_id = NEW.tenant_id AND point_lot_id = NEW.point_lot_id;
  SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO protected_total
  FROM public.loyalty_hold_allocation allocation
  JOIN public.loyalty_hold hold
    ON hold.tenant_id = allocation.tenant_id AND hold.id = allocation.hold_id
  WHERE allocation.tenant_id = NEW.tenant_id AND allocation.point_lot_id = NEW.point_lot_id
    AND hold.status = 'ACTIVE' AND NEW.created_at < hold.expires_at;
  IF debit_total > debit_quantity OR lot_total > lot_quantity
    OR lot_total + protected_total > lot_quantity
  THEN
    RAISE EXCEPTION 'Ledger allocation exceeds its debit or lot.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ledger_allocation_integrity
AFTER INSERT ON ledger_allocation DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_ledger_allocation_integrity();

CREATE FUNCTION fideleo_ledger_projection_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  projected bigint;
BEGIN
  IF NEW.entry_kind = 'CREDIT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.point_lot lot
      WHERE lot.tenant_id = NEW.tenant_id AND lot.credit_entry_id = NEW.id
        AND lot.account_id = NEW.account_id AND lot.granted_quantity = NEW.quantity
        AND lot.created_at = NEW.recorded_at
    ) THEN
      RAISE EXCEPTION 'Every credit requires exactly one matching point lot.'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END IF;

  SELECT COALESCE(sum(quantity), 0)::bigint INTO projected
  FROM public.ledger_allocation
  WHERE tenant_id = NEW.tenant_id AND debit_entry_id = NEW.id;
  IF projected > -NEW.quantity
    OR (NEW.source_key NOT LIKE 'adjustment:%' AND projected <> -NEW.quantity)
  THEN
    RAISE EXCEPTION 'Debit FIFO projection is incomplete or over-allocated.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ledger_projection_integrity
AFTER INSERT ON ledger_entry DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_ledger_projection_integrity();

CREATE FUNCTION fideleo_hold_allocation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  hold_quantity bigint;
  hold_total bigint;
  lot_quantity bigint;
  ledger_total bigint;
  active_hold_total bigint;
BEGIN
  SELECT hold.quantity INTO hold_quantity
  FROM public.loyalty_hold hold
  WHERE hold.tenant_id = NEW.tenant_id AND hold.id = NEW.hold_id
    AND hold.account_id = NEW.account_id;
  SELECT lot.granted_quantity INTO lot_quantity FROM public.point_lot lot
  WHERE lot.tenant_id = NEW.tenant_id AND lot.id = NEW.point_lot_id
    AND lot.account_id = NEW.account_id
  FOR UPDATE;
  IF hold_quantity IS NULL OR lot_quantity IS NULL THEN
    RAISE EXCEPTION 'Hold allocation tenant/account relation is invalid.'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT COALESCE(sum(quantity), 0)::bigint INTO hold_total
  FROM public.loyalty_hold_allocation
  WHERE tenant_id = NEW.tenant_id AND hold_id = NEW.hold_id;
  IF hold_total <> hold_quantity THEN
    RAISE EXCEPTION 'A hold must be allocated exactly.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(sum(quantity), 0)::bigint INTO ledger_total
  FROM public.ledger_allocation
  WHERE tenant_id = NEW.tenant_id AND point_lot_id = NEW.point_lot_id;
  SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO active_hold_total
  FROM public.loyalty_hold_allocation allocation
  JOIN public.loyalty_hold hold
    ON hold.tenant_id = allocation.tenant_id AND hold.id = allocation.hold_id
  WHERE allocation.tenant_id = NEW.tenant_id AND allocation.point_lot_id = NEW.point_lot_id
    AND hold.status = 'ACTIVE' AND NEW.created_at < hold.expires_at;
  IF ledger_total + active_hold_total > lot_quantity THEN
    RAISE EXCEPTION 'Active holds and ledger allocations exceed their lot.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER loyalty_hold_allocation_integrity
AFTER INSERT ON loyalty_hold_allocation DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_hold_allocation_integrity();

CREATE FUNCTION fideleo_hold_projection_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.quantity IS DISTINCT FROM (
    SELECT COALESCE(sum(quantity), 0)::bigint
    FROM public.loyalty_hold_allocation
    WHERE tenant_id = NEW.tenant_id AND hold_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'A loyalty hold requires an exact allocation projection.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER loyalty_hold_projection_integrity
AFTER INSERT OR UPDATE ON loyalty_hold DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_hold_projection_integrity();

-- Internal only. Every caller already owns the account FOR UPDATE lock, so max(sequence)+1 is
-- gap-free for committed operations and cannot race within one account. A replay returns the
-- existing sequence and never appends a second history row.
CREATE FUNCTION fideleo_append_loyalty_fifo_operation(
  input_tenant_id uuid,
  input_account_id uuid,
  input_operation_kind text,
  input_resource_id uuid,
  input_occurred_at timestamptz,
  input_recorded_at timestamptz
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  existing_operation public.loyalty_fifo_operation%ROWTYPE;
  next_sequence bigint;
BEGIN
  IF input_operation_kind NOT IN (
      'CREDIT', 'DEBIT', 'ADJUSTMENT', 'EXPIRATION',
      'HOLD', 'HOLD_RELEASE', 'HOLD_EXPIRE'
    )
    OR input_tenant_id IS NULL OR input_account_id IS NULL OR input_resource_id IS NULL
    OR input_occurred_at IS NULL OR input_recorded_at IS NULL
  THEN
    RAISE EXCEPTION 'FIFO operation input is invalid.' USING ERRCODE = 'P3307';
  END IF;

  -- Reentrant for supported callers and defensive for every future internal caller: sequence
  -- allocation is physically serialized by the account row before max(sequence)+1 is computed.
  PERFORM 1 FROM public.loyalty_account account
  WHERE account.tenant_id = input_tenant_id AND account.id = input_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3302';
  END IF;

  SELECT operation.* INTO existing_operation
  FROM public.loyalty_fifo_operation operation
  WHERE operation.tenant_id = input_tenant_id
    AND operation.account_id = input_account_id
    AND operation.operation_kind = input_operation_kind
    AND operation.resource_id = input_resource_id;
  IF FOUND THEN
    IF existing_operation.occurred_at IS DISTINCT FROM input_occurred_at
      OR existing_operation.recorded_at IS DISTINCT FROM input_recorded_at
    THEN
      RAISE EXCEPTION 'FIFO operation replay has different content.' USING ERRCODE = 'P3307';
    END IF;
    RETURN existing_operation.sequence;
  END IF;

  IF input_operation_kind IN ('HOLD', 'HOLD_RELEASE', 'HOLD_EXPIRE') THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.loyalty_hold hold
      WHERE hold.tenant_id = input_tenant_id AND hold.account_id = input_account_id
        AND hold.id = input_resource_id
        AND CASE input_operation_kind
          WHEN 'HOLD' THEN hold.created_at = input_occurred_at
            AND hold.created_at = input_recorded_at
          WHEN 'HOLD_RELEASE' THEN hold.status = 'RELEASED'
            AND hold.released_at = input_occurred_at
            AND hold.released_at = input_recorded_at
          WHEN 'HOLD_EXPIRE' THEN hold.status = 'EXPIRED'
            AND hold.expired_at = input_occurred_at
            AND hold.expired_at = input_recorded_at
          ELSE false
        END
    ) THEN
      RAISE EXCEPTION 'FIFO hold operation has no matching hold lifecycle state.'
        USING ERRCODE = 'P3307';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.ledger_entry entry
    WHERE entry.tenant_id = input_tenant_id AND entry.account_id = input_account_id
      AND entry.id = input_resource_id
      AND entry.occurred_at = input_occurred_at AND entry.recorded_at = input_recorded_at
      AND CASE input_operation_kind
        WHEN 'CREDIT' THEN entry.entry_kind = 'CREDIT'
        WHEN 'ADJUSTMENT' THEN entry.entry_kind = 'DEBIT'
          AND entry.source_key LIKE 'adjustment:%'
        WHEN 'EXPIRATION' THEN entry.entry_kind = 'DEBIT'
          AND entry.source_key LIKE 'expiration:%'
        WHEN 'DEBIT' THEN entry.entry_kind = 'DEBIT'
          AND entry.source_key NOT LIKE 'adjustment:%'
          AND entry.source_key NOT LIKE 'expiration:%'
        ELSE false
      END
  ) THEN
    RAISE EXCEPTION 'FIFO ledger operation has no matching entry.' USING ERRCODE = 'P3307';
  END IF;

  SELECT COALESCE(max(operation.sequence), 0) + 1 INTO next_sequence
  FROM public.loyalty_fifo_operation operation
  WHERE operation.tenant_id = input_tenant_id AND operation.account_id = input_account_id;
  INSERT INTO public.loyalty_fifo_operation (
    id, tenant_id, account_id, sequence, operation_kind, resource_id,
    occurred_at, recorded_at, created_at
  ) VALUES (
    gen_random_uuid(), input_tenant_id, input_account_id, next_sequence,
    input_operation_kind, input_resource_id, input_occurred_at, input_recorded_at,
    input_recorded_at
  );
  RETURN next_sequence;
END;
$$;

-- This internal helper is deliberately not granted. Its caller has already locked the account;
-- it locks lots in FIFO order, expires ended holds, and posts deterministic expiration slices.
CREATE FUNCTION fideleo_expire_account_lots_internal(
  input_tenant_id uuid,
  input_account_id uuid,
  input_now timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  lot_record public.point_lot%ROWTYPE;
  hold_record public.loyalty_hold%ROWTYPE;
  allocated_quantity bigint;
  protected_quantity bigint;
  expired_before bigint;
  expirable_quantity bigint;
  new_balance bigint;
  active_holds bigint;
  entry_id uuid;
  command_id uuid;
  event_id uuid;
  expiration_key text;
  tranche_count integer := 0;
BEGIN
  IF input_now IS NULL THEN
    RAISE EXCEPTION 'Expiration timestamp is invalid.' USING ERRCODE = 'P3308';
  END IF;

  -- The account is already locked by every supported caller. Lock and transition due holds in a
  -- deterministic order, then append their terminal state to the same per-account FIFO timeline.
  FOR hold_record IN
    SELECT hold.* FROM public.loyalty_hold hold
    WHERE hold.tenant_id = input_tenant_id AND hold.account_id = input_account_id
      AND hold.status = 'ACTIVE' AND hold.expires_at <= input_now
    ORDER BY hold.expires_at, hold.id
    FOR UPDATE
  LOOP
    UPDATE public.loyalty_hold
    SET status = 'EXPIRED', updated_at = input_now, expired_at = input_now
    WHERE tenant_id = input_tenant_id AND id = hold_record.id;
    PERFORM public.fideleo_append_loyalty_fifo_operation(
      input_tenant_id, input_account_id, 'HOLD_EXPIRE', hold_record.id,
      input_now, input_now
    );
  END LOOP;

  FOR lot_record IN
    SELECT lot.* FROM public.point_lot lot
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
      AND lot.expires_at IS NOT NULL AND lot.expires_at <= input_now
    ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
    FOR UPDATE
  LOOP
    SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO allocated_quantity
    FROM public.ledger_allocation allocation
    WHERE allocation.tenant_id = input_tenant_id
      AND allocation.point_lot_id = lot_record.id;
    SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO protected_quantity
    FROM public.loyalty_hold_allocation allocation
    JOIN public.loyalty_hold hold
      ON hold.tenant_id = allocation.tenant_id AND hold.id = allocation.hold_id
    WHERE allocation.tenant_id = input_tenant_id
      AND allocation.point_lot_id = lot_record.id
      AND hold.status = 'ACTIVE' AND input_now < hold.expires_at;
    expirable_quantity := lot_record.granted_quantity - allocated_quantity - protected_quantity;
    IF expirable_quantity <= 0 THEN CONTINUE; END IF;

    SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO expired_before
    FROM public.ledger_allocation allocation
    JOIN public.ledger_entry entry
      ON entry.tenant_id = allocation.tenant_id AND entry.id = allocation.debit_entry_id
    WHERE allocation.tenant_id = input_tenant_id
      AND allocation.point_lot_id = lot_record.id
      AND entry.source_key LIKE 'expiration:' || lot_record.id::text || ':%';
    expiration_key := 'expiration:' || lot_record.id::text || ':' || expired_before::text;

    -- A committed source means this exact cursor already won. Recompute on the next worker pass.
    IF EXISTS (
      SELECT 1 FROM public.ledger_entry
      WHERE tenant_id = input_tenant_id AND account_id = input_account_id
        AND source_key = expiration_key
    ) THEN CONTINUE; END IF;

    entry_id := gen_random_uuid();
    command_id := gen_random_uuid();
    event_id := gen_random_uuid();
    INSERT INTO public.ledger_entry (
      id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
    ) VALUES (
      entry_id, input_tenant_id, input_account_id, 'DEBIT', -expirable_quantity,
      expiration_key, input_now, input_now
    );
    INSERT INTO public.ledger_allocation (
      id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
    ) VALUES (
      gen_random_uuid(), input_tenant_id, input_account_id, entry_id, lot_record.id,
      expirable_quantity, input_now
    );
    PERFORM public.fideleo_append_loyalty_fifo_operation(
      input_tenant_id, input_account_id, 'EXPIRATION', entry_id, input_now, input_now
    );
    UPDATE public.loyalty_account
    SET balance = balance - expirable_quantity, version = version + 1, updated_at = input_now
    WHERE tenant_id = input_tenant_id AND id = input_account_id
    RETURNING balance INTO new_balance;

    SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO active_holds
    FROM public.loyalty_hold_allocation allocation
    JOIN public.loyalty_hold hold
      ON hold.tenant_id = allocation.tenant_id AND hold.id = allocation.hold_id
    WHERE allocation.tenant_id = input_tenant_id AND allocation.account_id = input_account_id
      AND hold.status = 'ACTIVE' AND input_now < hold.expires_at;

    INSERT INTO public.idempotency_record (
      id, tenant_id, command_name, idempotency_key, request_hash, status,
      reservation_token, result, created_at, updated_at, completed_at
    ) VALUES (
      command_id, input_tenant_id, 'loyalty.expire.v1', expiration_key,
      encode(sha256(convert_to(expiration_key, 'UTF8')), 'hex'), 'COMPLETED', gen_random_uuid(),
      jsonb_build_object('ledgerEntryId', entry_id), input_now, input_now, input_now
    );
    INSERT INTO public.outbox_event (
      id, tenant_id, idempotency_record_id, event_type, event_version, aggregate_type,
      aggregate_id, aggregate_version, occurred_at, recorded_at, correlation_id,
      causation_id, actor_ref, payload, created_at
    ) VALUES (
      event_id, input_tenant_id, command_id, 'loyalty.expired', 1, 'point-lot',
      lot_record.id, expired_before + expirable_quantity, input_now, input_now,
      gen_random_uuid(), NULL, 'worker:expiration',
      jsonb_build_object(
        'lotId', lot_record.id,
        'accountId', input_account_id,
        'ledgerEntryId', entry_id,
        'quantity', expirable_quantity::text,
        'balance', new_balance::text,
        'available', GREATEST(new_balance - active_holds, 0)::text,
        'debt', GREATEST(-new_balance, 0)::text,
        'expiredAt', to_jsonb(input_now)
      ), input_now
    );
    tranche_count := tranche_count + 1;
  END LOOP;
  RETURN tranche_count;
END;
$$;

-- FID-30 remains the sole posting primitive. It now maintains the FIFO projections in the same
-- transaction and preserves the FID-32 account -> Activity -> lots order for adjustments.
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
  lot_record public.point_lot%ROWTYPE;
  debit_record public.ledger_entry%ROWTYPE;
  expires_days integer;
  lot_expires_at timestamptz;
  remaining bigint;
  available_on_lot bigint;
  total_available bigint := 0;
  allocated bigint;
  protected bigint;
  debt_to_absorb bigint;
  is_adjustment boolean;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Loyalty posting scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_entry_kind NOT IN ('CREDIT', 'DEBIT') OR input_quantity = 0
    OR (input_entry_kind = 'CREDIT' AND input_quantity < 0)
    OR (input_entry_kind = 'DEBIT' AND input_quantity > 0)
    OR input_source_key IS NULL OR char_length(input_source_key) NOT BETWEEN 1 AND 200
    OR input_source_key IS DISTINCT FROM btrim(input_source_key)
    OR input_source_key ~ '[[:cntrl:]]' OR input_occurred_at IS NULL
    OR input_recorded_at IS NULL OR input_recorded_at < input_occurred_at
    OR input_source_key LIKE 'expiration:%'
  THEN RAISE EXCEPTION 'Loyalty entry input is invalid.' USING ERRCODE = 'P3001'; END IF;

  SELECT * INTO locked_account FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT * INTO existing_entry FROM public.ledger_entry
  WHERE tenant_id = input_tenant_id AND account_id = input_account_id
    AND source_key = input_source_key;
  IF FOUND THEN
    IF existing_entry.entry_kind IS DISTINCT FROM input_entry_kind
      OR existing_entry.quantity IS DISTINCT FROM input_quantity
      OR existing_entry.occurred_at IS DISTINCT FROM input_occurred_at
    THEN
      RAISE EXCEPTION 'Ledger source key already has different content.' USING ERRCODE = 'P3002';
    END IF;
    IF existing_entry.entry_kind = 'CREDIT' AND NOT EXISTS (
      SELECT 1 FROM public.point_lot
      WHERE tenant_id = input_tenant_id AND credit_entry_id = existing_entry.id
    ) THEN
      RAISE EXCEPTION 'Credit lot projection is missing.' USING ERRCODE = 'P3307';
    END IF;
    RETURN QUERY SELECT existing_entry.id, locked_account.balance,
      locked_account.version, existing_entry.recorded_at;
    RETURN;
  END IF;

  IF input_entry_kind = 'CREDIT' THEN
    IF input_source_key ~* '^activity:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT version.expires_after_days INTO expires_days
      FROM public.activity activity
      JOIN public.program_version version
        ON version.tenant_id = activity.tenant_id AND version.id = activity.program_version_id
      WHERE activity.tenant_id = input_tenant_id
        AND activity.id = substring(input_source_key FROM 10)::uuid
        AND activity.status = 'ACCEPTED';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Activity credit source is invalid.' USING ERRCODE = 'P3001';
      END IF;
    ELSE
      expires_days := NULL;
    END IF;
    lot_expires_at := CASE WHEN expires_days IS NULL THEN NULL
      ELSE input_occurred_at + expires_days * interval '1 day' END;
    INSERT INTO public.ledger_entry (
      id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
    ) VALUES (
      input_entry_id, input_tenant_id, input_account_id, 'CREDIT', input_quantity,
      input_source_key, input_occurred_at, input_recorded_at
    );
    INSERT INTO public.point_lot (
      id, tenant_id, account_id, credit_entry_id, granted_quantity, expires_at, created_at
    ) VALUES (
      gen_random_uuid(), input_tenant_id, input_account_id, input_entry_id,
      input_quantity, lot_expires_at, input_recorded_at
    ) RETURNING * INTO lot_record;

    debt_to_absorb := LEAST(GREATEST(-locked_account.balance, 0), input_quantity);
    remaining := debt_to_absorb;
    FOR debit_record IN
      SELECT entry.* FROM public.ledger_entry entry
      JOIN public.loyalty_fifo_operation operation
        ON operation.tenant_id = entry.tenant_id
        AND operation.account_id = entry.account_id
        AND operation.resource_id = entry.id
        AND operation.operation_kind IN ('DEBIT', 'ADJUSTMENT', 'EXPIRATION')
      WHERE entry.tenant_id = input_tenant_id AND entry.account_id = input_account_id
        AND entry.entry_kind = 'DEBIT'
        AND -entry.quantity > COALESCE((
          SELECT sum(allocation.quantity) FROM public.ledger_allocation allocation
          WHERE allocation.tenant_id = input_tenant_id
            AND allocation.debit_entry_id = entry.id
        ), 0)
      ORDER BY operation.sequence
    LOOP
      EXIT WHEN remaining = 0;
      SELECT -debit_record.quantity - COALESCE(sum(quantity), 0) INTO available_on_lot
      FROM public.ledger_allocation
      WHERE tenant_id = input_tenant_id AND debit_entry_id = debit_record.id;
      available_on_lot := LEAST(remaining, available_on_lot);
      IF available_on_lot > 0 THEN
        INSERT INTO public.ledger_allocation (
          id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
        ) VALUES (
          gen_random_uuid(), input_tenant_id, input_account_id, debit_record.id,
          lot_record.id, available_on_lot, input_recorded_at
        );
        remaining := remaining - available_on_lot;
      END IF;
    END LOOP;
    IF remaining <> 0 THEN
      RAISE EXCEPTION 'Historical loyalty debt cannot be allocated.' USING ERRCODE = 'P3307';
    END IF;
    PERFORM public.fideleo_append_loyalty_fifo_operation(
      input_tenant_id, input_account_id, 'CREDIT', input_entry_id,
      input_occurred_at, input_recorded_at
    );
  ELSE
    is_adjustment := input_source_key ~* '^adjustment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    PERFORM public.fideleo_expire_account_lots_internal(
      input_tenant_id, input_account_id, input_recorded_at
    );
    SELECT * INTO locked_account FROM public.loyalty_account
    WHERE tenant_id = input_tenant_id AND id = input_account_id;
    IF is_adjustment AND EXISTS (
      SELECT 1 FROM public.loyalty_hold hold
      WHERE hold.tenant_id = input_tenant_id AND hold.account_id = input_account_id
        AND hold.status = 'ACTIVE' AND input_recorded_at < hold.expires_at
    ) THEN
      RAISE EXCEPTION 'An active loyalty hold prevents this adjustment.' USING ERRCODE = 'P3310';
    END IF;
    IF NOT is_adjustment AND locked_account.balance < 0 THEN
      RAISE EXCEPTION 'Loyalty debt must be cleared before spending.' USING ERRCODE = 'P3304';
    END IF;
    IF NOT is_adjustment AND locked_account.balance + input_quantity < 0 THEN
      RAISE EXCEPTION 'Ordinary debit cannot create loyalty debt.' USING ERRCODE = 'P3303';
    END IF;

    -- Lock every eligible lot in the canonical FIFO order before checking or allocating.
    PERFORM lot.id FROM public.point_lot lot
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
      AND (lot.expires_at IS NULL OR input_recorded_at < lot.expires_at)
    ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
    FOR UPDATE;
    SELECT COALESCE(sum(GREATEST(lot.granted_quantity
      - COALESCE((SELECT sum(a.quantity) FROM public.ledger_allocation a
                  WHERE a.tenant_id = input_tenant_id AND a.point_lot_id = lot.id), 0)
      - COALESCE((SELECT sum(ha.quantity) FROM public.loyalty_hold_allocation ha
                  JOIN public.loyalty_hold hold
                    ON hold.tenant_id = ha.tenant_id AND hold.id = ha.hold_id
                  WHERE ha.tenant_id = input_tenant_id AND ha.point_lot_id = lot.id
                    AND hold.status = 'ACTIVE' AND input_recorded_at < hold.expires_at), 0), 0)), 0)::bigint
      INTO total_available
    FROM public.point_lot lot
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
      AND (lot.expires_at IS NULL OR input_recorded_at < lot.expires_at);
    IF NOT is_adjustment AND -input_quantity > total_available THEN
      RAISE EXCEPTION 'Requested quantity exceeds available loyalty units.' USING ERRCODE = 'P3303';
    END IF;

    INSERT INTO public.ledger_entry (
      id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
    ) VALUES (
      input_entry_id, input_tenant_id, input_account_id, 'DEBIT', input_quantity,
      input_source_key, input_occurred_at, input_recorded_at
    );
    remaining := LEAST(-input_quantity, total_available);
    FOR lot_record IN
      SELECT lot.* FROM public.point_lot lot
      WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
        AND (lot.expires_at IS NULL OR input_recorded_at < lot.expires_at)
      ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
      FOR UPDATE
    LOOP
      EXIT WHEN remaining = 0;
      SELECT COALESCE(sum(quantity), 0)::bigint INTO allocated
      FROM public.ledger_allocation
      WHERE tenant_id = input_tenant_id AND point_lot_id = lot_record.id;
      SELECT COALESCE(sum(ha.quantity), 0)::bigint INTO protected
      FROM public.loyalty_hold_allocation ha
      JOIN public.loyalty_hold hold
        ON hold.tenant_id = ha.tenant_id AND hold.id = ha.hold_id
      WHERE ha.tenant_id = input_tenant_id AND ha.point_lot_id = lot_record.id
        AND hold.status = 'ACTIVE' AND input_recorded_at < hold.expires_at;
      available_on_lot := LEAST(remaining,
        GREATEST(lot_record.granted_quantity - allocated - protected, 0));
      IF available_on_lot > 0 THEN
        INSERT INTO public.ledger_allocation (
          id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
        ) VALUES (
          gen_random_uuid(), input_tenant_id, input_account_id, input_entry_id,
          lot_record.id, available_on_lot, input_recorded_at
        );
        remaining := remaining - available_on_lot;
      END IF;
    END LOOP;
    IF NOT is_adjustment AND remaining <> 0 THEN
      RAISE EXCEPTION 'Ordinary debit could not be allocated completely.' USING ERRCODE = 'P3307';
    END IF;
    PERFORM public.fideleo_append_loyalty_fifo_operation(
      input_tenant_id, input_account_id,
      CASE WHEN is_adjustment THEN 'ADJUSTMENT' ELSE 'DEBIT' END,
      input_entry_id, input_occurred_at, input_recorded_at
    );
  END IF;

  UPDATE public.loyalty_account
  SET balance = balance + input_quantity, version = version + 1, updated_at = input_recorded_at
  WHERE tenant_id = input_tenant_id AND id = input_account_id
  RETURNING * INTO locked_account;
  RETURN QUERY SELECT input_entry_id, locked_account.balance,
    locked_account.version, input_recorded_at;
END;
$$;

CREATE FUNCTION fideleo_create_loyalty_hold(
  input_tenant_id uuid,
  input_hold_id uuid,
  input_account_id uuid,
  input_source_key text,
  input_quantity bigint,
  input_expires_at timestamptz,
  input_now timestamptz
)
RETURNS TABLE (hold_id uuid, hold_status text, hold_quantity bigint, hold_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  account_record public.loyalty_account%ROWTYPE;
  existing_hold public.loyalty_hold%ROWTYPE;
  lot_record public.point_lot%ROWTYPE;
  remaining bigint;
  allocated bigint;
  protected bigint;
  available_on_lot bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Loyalty hold scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF input_hold_id IS NULL OR input_account_id IS NULL OR input_quantity <= 0
    OR input_source_key IS NULL OR char_length(input_source_key) NOT BETWEEN 1 AND 200
    OR input_source_key IS DISTINCT FROM btrim(input_source_key)
    OR input_source_key ~ '[[:cntrl:]]' OR input_now IS NULL
    OR input_expires_at IS NULL
  THEN RAISE EXCEPTION 'Loyalty hold input is invalid.' USING ERRCODE = 'P3301'; END IF;

  SELECT * INTO account_record FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3302'; END IF;

  -- Settle first, including an expired replay. The existing row is read only after ended holds
  -- have transitioned and their formerly protected expired lots have been debited.
  PERFORM public.fideleo_expire_account_lots_internal(input_tenant_id, input_account_id, input_now);
  SELECT * INTO account_record FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id;
  SELECT * INTO existing_hold FROM public.loyalty_hold
  WHERE tenant_id = input_tenant_id AND account_id = input_account_id
    AND source_key = input_source_key;
  IF FOUND THEN
    IF existing_hold.quantity IS DISTINCT FROM input_quantity
      OR existing_hold.expires_at IS DISTINCT FROM input_expires_at
    THEN RAISE EXCEPTION 'Hold source already has different content.' USING ERRCODE = 'P3305'; END IF;
    RETURN QUERY SELECT existing_hold.id, existing_hold.status,
      existing_hold.quantity, existing_hold.expires_at;
    RETURN;
  END IF;

  IF input_expires_at <= input_now THEN
    RAISE EXCEPTION 'Loyalty hold input is invalid.' USING ERRCODE = 'P3301';
  END IF;

  IF account_record.balance < 0 THEN
    RAISE EXCEPTION 'Loyalty debt must be cleared before reserving.' USING ERRCODE = 'P3304';
  END IF;

  INSERT INTO public.loyalty_hold (
    id, tenant_id, account_id, source_key, quantity, status, expires_at,
    created_at, updated_at, released_at, expired_at
  ) VALUES (
    input_hold_id, input_tenant_id, input_account_id, input_source_key, input_quantity,
    'ACTIVE', input_expires_at, input_now, input_now, NULL, NULL
  );
  remaining := input_quantity;
  FOR lot_record IN
    SELECT lot.* FROM public.point_lot lot
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
      AND (lot.expires_at IS NULL OR input_now < lot.expires_at)
    ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id FOR UPDATE
  LOOP
    EXIT WHEN remaining = 0;
    SELECT COALESCE(sum(quantity), 0)::bigint INTO allocated FROM public.ledger_allocation
    WHERE tenant_id = input_tenant_id AND point_lot_id = lot_record.id;
    SELECT COALESCE(sum(ha.quantity), 0)::bigint INTO protected
    FROM public.loyalty_hold_allocation ha
    JOIN public.loyalty_hold hold
      ON hold.tenant_id = ha.tenant_id AND hold.id = ha.hold_id
    WHERE ha.tenant_id = input_tenant_id AND ha.point_lot_id = lot_record.id
      AND hold.status = 'ACTIVE' AND input_now < hold.expires_at;
    available_on_lot := LEAST(remaining,
      GREATEST(lot_record.granted_quantity - allocated - protected, 0));
    IF available_on_lot > 0 THEN
      INSERT INTO public.loyalty_hold_allocation (
        id, tenant_id, account_id, hold_id, point_lot_id, quantity, created_at
      ) VALUES (
        gen_random_uuid(), input_tenant_id, input_account_id, input_hold_id,
        lot_record.id, available_on_lot, input_now
      );
      remaining := remaining - available_on_lot;
    END IF;
  END LOOP;
  IF remaining <> 0 THEN
    RAISE EXCEPTION 'Requested hold exceeds available loyalty units.' USING ERRCODE = 'P3303';
  END IF;
  PERFORM public.fideleo_append_loyalty_fifo_operation(
    input_tenant_id, input_account_id, 'HOLD', input_hold_id, input_now, input_now
  );
  RETURN QUERY SELECT input_hold_id, 'ACTIVE'::text, input_quantity, input_expires_at;
END;
$$;

CREATE FUNCTION fideleo_release_loyalty_hold(
  input_tenant_id uuid,
  input_hold_id uuid,
  input_now timestamptz
)
RETURNS TABLE (hold_id uuid, hold_status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  hold_record public.loyalty_hold%ROWTYPE;
  hold_account_id uuid;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Loyalty hold scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF input_now IS NULL THEN
    RAISE EXCEPTION 'Loyalty hold input is invalid.' USING ERRCODE = 'P3301';
  END IF;
  SELECT hold.account_id INTO hold_account_id FROM public.loyalty_hold hold
  WHERE hold.tenant_id = input_tenant_id AND hold.id = input_hold_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty hold was not found.' USING ERRCODE = 'P3302'; END IF;
  PERFORM 1 FROM public.loyalty_account account
  WHERE account.tenant_id = input_tenant_id AND account.id = hold_account_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty hold was not found.' USING ERRCODE = 'P3302'; END IF;
  SELECT hold.* INTO hold_record FROM public.loyalty_hold hold
  WHERE hold.tenant_id = input_tenant_id AND hold.id = input_hold_id
    AND hold.account_id = hold_account_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty hold was not found.' USING ERRCODE = 'P3302'; END IF;
  IF hold_record.status <> 'ACTIVE' OR hold_record.expires_at <= input_now THEN
    RAISE EXCEPTION 'Loyalty hold is not active.' USING ERRCODE = 'P3306';
  END IF;
  UPDATE public.loyalty_hold SET status = 'RELEASED', updated_at = input_now,
    released_at = input_now
  WHERE tenant_id = input_tenant_id AND id = input_hold_id;
  PERFORM public.fideleo_append_loyalty_fifo_operation(
    input_tenant_id, hold_account_id, 'HOLD_RELEASE', input_hold_id,
    input_now, input_now
  );
  RETURN QUERY SELECT input_hold_id, 'RELEASED'::text;
END;
$$;

CREATE FUNCTION fideleo_loyalty_position(
  input_tenant_id uuid,
  input_account_id uuid,
  input_now timestamptz
)
RETURNS TABLE (balance bigint, active_holds bigint, available bigint, debt bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE account_record public.loyalty_account%ROWTYPE; held bigint;
BEGIN
  IF input_now IS NULL THEN
    RAISE EXCEPTION 'Loyalty position timestamp is invalid.' USING ERRCODE = 'P3308';
  END IF;
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Loyalty position scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;

  SELECT account.* INTO account_record FROM public.loyalty_account account
  WHERE account.tenant_id = input_tenant_id AND account.id = input_account_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3302'; END IF;

  -- The account lock is retained until the caller transaction commits. Expiration, balance and
  -- holds therefore belong to one serialized snapshot.
  PERFORM public.fideleo_expire_account_lots_internal(input_tenant_id, input_account_id, input_now);
  SELECT account.* INTO account_record FROM public.loyalty_account account
  WHERE account.tenant_id = input_tenant_id AND account.id = input_account_id;
  SELECT COALESCE(sum(allocation.quantity), 0)::bigint INTO held
  FROM public.loyalty_hold_allocation allocation
  JOIN public.loyalty_hold hold
    ON hold.tenant_id = allocation.tenant_id AND hold.id = allocation.hold_id
  WHERE allocation.tenant_id = input_tenant_id AND allocation.account_id = input_account_id
    AND hold.status = 'ACTIVE' AND input_now < hold.expires_at;
  RETURN QUERY SELECT account_record.balance, held, GREATEST(account_record.balance - held, 0),
    GREATEST(-account_record.balance, 0);
END;
$$;

-- Global worker claim: account rows are claimed first, then lots and hold allocations are locked.
CREATE FUNCTION fideleo_process_loyalty_expirations(input_now timestamptz, input_limit integer)
RETURNS TABLE (claimed_accounts integer, expiration_tranches integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE candidate record; claimed integer := 0; tranches integer := 0;
BEGIN
  IF input_now IS NULL OR input_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Expiration claim input is invalid.' USING ERRCODE = 'P3308';
  END IF;
  FOR candidate IN
    SELECT account.tenant_id, account.id
    FROM public.loyalty_account account
    WHERE EXISTS (
      SELECT 1 FROM public.loyalty_hold hold
      WHERE hold.tenant_id = account.tenant_id AND hold.account_id = account.id
        AND hold.status = 'ACTIVE' AND hold.expires_at <= input_now
    ) OR EXISTS (
      SELECT 1 FROM public.point_lot lot
      WHERE lot.tenant_id = account.tenant_id AND lot.account_id = account.id
        AND lot.expires_at IS NOT NULL AND lot.expires_at <= input_now
        AND lot.granted_quantity >
          COALESCE((SELECT sum(a.quantity) FROM public.ledger_allocation a
                    WHERE a.tenant_id = lot.tenant_id AND a.point_lot_id = lot.id), 0)
          + COALESCE((SELECT sum(ha.quantity) FROM public.loyalty_hold_allocation ha
                      JOIN public.loyalty_hold hold
                        ON hold.tenant_id = ha.tenant_id AND hold.id = ha.hold_id
                      WHERE ha.tenant_id = lot.tenant_id AND ha.point_lot_id = lot.id
                        AND hold.status = 'ACTIVE' AND input_now < hold.expires_at), 0)
    )
    ORDER BY account.tenant_id, account.id
    FOR UPDATE SKIP LOCKED
    LIMIT input_limit
  LOOP
    claimed := claimed + 1;
    tranches := tranches + public.fideleo_expire_account_lots_internal(
      candidate.tenant_id, candidate.id, input_now
    );
  END LOOP;
  RETURN QUERY SELECT claimed, tranches;
END;
$$;

-- Backfill is part of this migration transaction. Existing versions never expired, so every
-- historical lot has expires_at NULL and every historical ledger row remains untouched.
DO $$
DECLARE
  account_record record;
  entry_record public.ledger_entry%ROWTYPE;
  lot_record public.point_lot%ROWTYPE;
  debit_record public.ledger_entry%ROWTYPE;
  running_balance bigint;
  remaining bigint;
  capacity bigint;
  final_remaining bigint;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.loyalty_account account
    WHERE account.balance IS DISTINCT FROM (
      SELECT COALESCE(sum(entry.quantity), 0)::bigint FROM public.ledger_entry entry
      WHERE entry.tenant_id = account.tenant_id AND entry.account_id = account.id
    )
  ) THEN
    RAISE EXCEPTION 'FID-33 backfill found a ledger/account balance contradiction.';
  END IF;

  INSERT INTO public.point_lot (
    id, tenant_id, account_id, credit_entry_id, granted_quantity, expires_at, created_at
  )
  SELECT gen_random_uuid(), entry.tenant_id, entry.account_id, entry.id,
    entry.quantity, NULL, entry.recorded_at
  FROM public.ledger_entry entry WHERE entry.entry_kind = 'CREDIT';

  -- Before FID-33 no holds existed and no serialization sequence was persisted. Record the only
  -- available deterministic legacy order once; every post-0016 operation is sequenced live while
  -- holding its account lock.
  INSERT INTO public.loyalty_fifo_operation (
    id, tenant_id, account_id, sequence, operation_kind, resource_id,
    occurred_at, recorded_at, created_at
  )
  SELECT gen_random_uuid(), ordered.tenant_id, ordered.account_id, ordered.sequence,
    CASE
      WHEN ordered.entry_kind = 'CREDIT' THEN 'CREDIT'
      WHEN ordered.source_key LIKE 'adjustment:%' THEN 'ADJUSTMENT'
      WHEN ordered.source_key LIKE 'expiration:%' THEN 'EXPIRATION'
      ELSE 'DEBIT'
    END,
    ordered.id, ordered.occurred_at, ordered.recorded_at, ordered.recorded_at
  FROM (
    SELECT entry.*,
      row_number() OVER (
        PARTITION BY entry.tenant_id, entry.account_id
        ORDER BY entry.recorded_at, entry.id
      )::bigint AS sequence
    FROM public.ledger_entry entry
  ) ordered;

  FOR account_record IN
    SELECT account.tenant_id, account.id, account.balance
    FROM public.loyalty_account account ORDER BY account.tenant_id, account.id
  LOOP
    running_balance := 0;
    FOR entry_record IN
      SELECT entry.* FROM public.ledger_entry entry
      WHERE entry.tenant_id = account_record.tenant_id AND entry.account_id = account_record.id
      ORDER BY entry.recorded_at, entry.id
    LOOP
      IF entry_record.entry_kind = 'CREDIT' THEN
        remaining := LEAST(GREATEST(-running_balance, 0), entry_record.quantity);
        SELECT * INTO lot_record FROM public.point_lot
        WHERE tenant_id = account_record.tenant_id AND credit_entry_id = entry_record.id;
        FOR debit_record IN
          SELECT debit.* FROM public.ledger_entry debit
          WHERE debit.tenant_id = account_record.tenant_id
            AND debit.account_id = account_record.id AND debit.entry_kind = 'DEBIT'
            AND (debit.recorded_at, debit.id) < (entry_record.recorded_at, entry_record.id)
            AND -debit.quantity > COALESCE((
              SELECT sum(a.quantity) FROM public.ledger_allocation a
              WHERE a.tenant_id = debit.tenant_id AND a.debit_entry_id = debit.id
            ), 0)
          ORDER BY debit.recorded_at, debit.id
        LOOP
          EXIT WHEN remaining = 0;
          SELECT -debit_record.quantity - COALESCE(sum(quantity), 0) INTO capacity
          FROM public.ledger_allocation
          WHERE tenant_id = account_record.tenant_id AND debit_entry_id = debit_record.id;
          capacity := LEAST(capacity, remaining);
          IF capacity > 0 THEN
            INSERT INTO public.ledger_allocation (
              id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
            ) VALUES (
              gen_random_uuid(), account_record.tenant_id, account_record.id,
              debit_record.id, lot_record.id, capacity, entry_record.recorded_at
            );
            remaining := remaining - capacity;
          END IF;
        END LOOP;
        IF remaining <> 0 THEN
          RAISE EXCEPTION 'FID-33 backfill cannot explain historical debt for account %.',
            account_record.id;
        END IF;
      ELSE
        remaining := -entry_record.quantity;
        FOR lot_record IN
          SELECT lot.* FROM public.point_lot lot
          JOIN public.ledger_entry credit
            ON credit.tenant_id = lot.tenant_id AND credit.id = lot.credit_entry_id
          WHERE lot.tenant_id = account_record.tenant_id AND lot.account_id = account_record.id
            AND (credit.recorded_at, credit.id) < (entry_record.recorded_at, entry_record.id)
            AND lot.granted_quantity > COALESCE((
              SELECT sum(a.quantity) FROM public.ledger_allocation a
              WHERE a.tenant_id = lot.tenant_id AND a.point_lot_id = lot.id
            ), 0)
          ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
        LOOP
          EXIT WHEN remaining = 0;
          SELECT lot_record.granted_quantity - COALESCE(sum(quantity), 0) INTO capacity
          FROM public.ledger_allocation
          WHERE tenant_id = account_record.tenant_id AND point_lot_id = lot_record.id;
          capacity := LEAST(capacity, remaining);
          IF capacity > 0 THEN
            INSERT INTO public.ledger_allocation (
              id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
            ) VALUES (
              gen_random_uuid(), account_record.tenant_id, account_record.id,
              entry_record.id, lot_record.id, capacity, entry_record.recorded_at
            );
            remaining := remaining - capacity;
          END IF;
        END LOOP;
        IF remaining <> 0 AND entry_record.source_key NOT LIKE 'adjustment:%' THEN
          RAISE EXCEPTION 'FID-33 backfill found an unexplained historical debit for account %.',
            account_record.id;
        END IF;
      END IF;
      running_balance := running_balance + entry_record.quantity;
    END LOOP;
    SELECT COALESCE(sum(lot.granted_quantity - COALESCE((
      SELECT sum(a.quantity) FROM public.ledger_allocation a
      WHERE a.tenant_id = lot.tenant_id AND a.point_lot_id = lot.id
    ), 0)), 0)::bigint INTO final_remaining
    FROM public.point_lot lot
    WHERE lot.tenant_id = account_record.tenant_id AND lot.account_id = account_record.id;
    IF running_balance IS DISTINCT FROM account_record.balance
      OR final_remaining IS DISTINCT FROM GREATEST(account_record.balance, 0)
    THEN
      RAISE EXCEPTION 'FID-33 backfill final reconciliation failed for account %.', account_record.id;
    END IF;
  END LOOP;
END;
$$;

-- Validate every deferred lot/allocation invariant before subsequent ALTER TABLE statements.
-- Any historical contradiction still aborts the whole migration transaction and its backfill.
SET CONSTRAINTS ALL IMMEDIATE;

-- Ops-only reconciliation repairs missing lots and entirely missing allocation projections. Any
-- partial or contradictory allocation history is rejected instead of being rewritten.
CREATE FUNCTION fideleo_reconcile_loyalty_account(
  input_tenant_id uuid,
  input_account_id uuid,
  input_rebuilt_at timestamptz
)
RETURNS TABLE (
  account_balance bigint,
  available bigint,
  debt bigint,
  created_lots integer,
  created_allocations integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  account_record public.loyalty_account%ROWTYPE;
  rebuilt_balance bigint;
  lot_count integer := 0;
  allocation_count integer := 0;
  ledger_count bigint;
  held bigint;
  remaining_lots bigint;
  entry_record public.ledger_entry%ROWTYPE;
  debit_record public.ledger_entry%ROWTYPE;
  hold_record public.loyalty_hold%ROWTYPE;
  lot_record public.point_lot%ROWTYPE;
  event_record record;
  running_balance bigint := 0;
  remaining bigint;
  capacity bigint;
  expected_quantity bigint;
  expiration_cursor bigint;
  expiration_lot_id uuid;
BEGIN
  IF input_rebuilt_at IS NULL THEN
    RAISE EXCEPTION 'Loyalty reconciliation input is invalid.' USING ERRCODE = 'P3309';
  END IF;
  SELECT * INTO account_record FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3302'; END IF;
  SELECT COALESCE(sum(quantity), 0)::bigint INTO rebuilt_balance FROM public.ledger_entry
  WHERE tenant_id = input_tenant_id AND account_id = input_account_id;
  IF account_record.balance IS DISTINCT FROM rebuilt_balance THEN
    UPDATE public.loyalty_account SET balance = rebuilt_balance, updated_at = input_rebuilt_at
    WHERE tenant_id = input_tenant_id AND id = input_account_id;
    account_record.balance := rebuilt_balance;
  END IF;

  INSERT INTO public.point_lot (
    id, tenant_id, account_id, credit_entry_id, granted_quantity, expires_at, created_at
  )
  SELECT gen_random_uuid(), credit.tenant_id, credit.account_id, credit.id, credit.quantity,
    CASE WHEN version.expires_after_days IS NULL THEN NULL
      ELSE credit.occurred_at + version.expires_after_days * interval '1 day' END,
    credit.recorded_at
  FROM public.ledger_entry credit
  LEFT JOIN public.activity activity
    ON credit.source_key = 'activity:' || activity.id::text
    AND activity.tenant_id = credit.tenant_id
  LEFT JOIN public.program_version version
    ON version.tenant_id = activity.tenant_id AND version.id = activity.program_version_id
  WHERE credit.tenant_id = input_tenant_id AND credit.account_id = input_account_id
    AND credit.entry_kind = 'CREDIT'
    AND NOT EXISTS (
      SELECT 1 FROM public.point_lot lot
      WHERE lot.tenant_id = credit.tenant_id AND lot.credit_entry_id = credit.id
    );
  GET DIAGNOSTICS lot_count = ROW_COUNT;

  IF EXISTS (
    SELECT 1 FROM public.point_lot lot
    JOIN public.ledger_entry credit
      ON credit.tenant_id = lot.tenant_id AND credit.id = lot.credit_entry_id
    LEFT JOIN public.activity activity
      ON activity.tenant_id = credit.tenant_id
      AND credit.source_key = 'activity:' || activity.id::text
    LEFT JOIN public.program_version version
      ON version.tenant_id = activity.tenant_id AND version.id = activity.program_version_id
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
      AND (credit.account_id IS DISTINCT FROM input_account_id OR credit.entry_kind <> 'CREDIT'
        OR credit.quantity IS DISTINCT FROM lot.granted_quantity
        OR credit.recorded_at IS DISTINCT FROM lot.created_at
        OR lot.expires_at IS DISTINCT FROM CASE
          WHEN activity.id IS NULL OR version.expires_after_days IS NULL THEN NULL
          ELSE credit.occurred_at + version.expires_after_days * interval '1 day'
        END)
  ) OR EXISTS (
    SELECT 1 FROM public.loyalty_hold hold
    WHERE hold.tenant_id = input_tenant_id AND hold.account_id = input_account_id
      AND hold.quantity IS DISTINCT FROM (
        SELECT COALESCE(sum(a.quantity), 0)::bigint FROM public.loyalty_hold_allocation a
        WHERE a.tenant_id = hold.tenant_id AND a.hold_id = hold.id
      )
  ) THEN
    RAISE EXCEPTION 'Loyalty reconstruction found contradictory projections.' USING ERRCODE = 'P3309';
  END IF;

  -- Sequence, not timestamps or UUIDs, is the persisted serialization history. Missing, duplicate
  -- or misclassified operations are contradictions because their real order cannot be inferred.
  IF EXISTS (
    SELECT 1 FROM public.ledger_entry entry
    WHERE entry.tenant_id = input_tenant_id AND entry.account_id = input_account_id
      AND NOT EXISTS (
        SELECT 1 FROM public.loyalty_fifo_operation operation
        WHERE operation.tenant_id = entry.tenant_id
          AND operation.account_id = entry.account_id
          AND operation.resource_id = entry.id
          AND operation.occurred_at = entry.occurred_at
          AND operation.recorded_at = entry.recorded_at
          AND operation.operation_kind = CASE
            WHEN entry.entry_kind = 'CREDIT' THEN 'CREDIT'
            WHEN entry.source_key LIKE 'adjustment:%' THEN 'ADJUSTMENT'
            WHEN entry.source_key LIKE 'expiration:%' THEN 'EXPIRATION'
            ELSE 'DEBIT'
          END
      )
  ) OR EXISTS (
    SELECT 1 FROM public.loyalty_hold hold
    WHERE hold.tenant_id = input_tenant_id AND hold.account_id = input_account_id
      AND (
        NOT EXISTS (
          SELECT 1 FROM public.loyalty_fifo_operation operation
          WHERE operation.tenant_id = hold.tenant_id
            AND operation.account_id = hold.account_id
            AND operation.operation_kind = 'HOLD'
            AND operation.resource_id = hold.id
            AND operation.occurred_at = hold.created_at
            AND operation.recorded_at = hold.created_at
        )
        OR (hold.status = 'ACTIVE' AND EXISTS (
          SELECT 1 FROM public.loyalty_fifo_operation operation
          WHERE operation.tenant_id = hold.tenant_id
            AND operation.account_id = hold.account_id
            AND operation.resource_id = hold.id
            AND operation.operation_kind IN ('HOLD_RELEASE', 'HOLD_EXPIRE')
        ))
        OR (hold.status = 'RELEASED' AND NOT EXISTS (
          SELECT 1 FROM public.loyalty_fifo_operation operation
          WHERE operation.tenant_id = hold.tenant_id
            AND operation.account_id = hold.account_id
            AND operation.resource_id = hold.id
            AND operation.operation_kind = 'HOLD_RELEASE'
            AND operation.occurred_at = hold.released_at
            AND operation.recorded_at = hold.released_at
        ))
        OR (hold.status = 'EXPIRED' AND NOT EXISTS (
          SELECT 1 FROM public.loyalty_fifo_operation operation
          WHERE operation.tenant_id = hold.tenant_id
            AND operation.account_id = hold.account_id
            AND operation.resource_id = hold.id
            AND operation.operation_kind = 'HOLD_EXPIRE'
            AND operation.occurred_at = hold.expired_at
            AND operation.recorded_at = hold.expired_at
        ))
      )
  ) OR EXISTS (
    SELECT 1 FROM public.loyalty_fifo_operation operation
    WHERE operation.tenant_id = input_tenant_id AND operation.account_id = input_account_id
      AND NOT (
        (operation.operation_kind = 'HOLD' AND EXISTS (
          SELECT 1 FROM public.loyalty_hold hold
          WHERE hold.tenant_id = operation.tenant_id
            AND hold.account_id = operation.account_id AND hold.id = operation.resource_id
            AND hold.created_at = operation.recorded_at
            AND hold.created_at = operation.occurred_at
        )) OR (operation.operation_kind = 'HOLD_RELEASE' AND EXISTS (
          SELECT 1 FROM public.loyalty_hold hold
          WHERE hold.tenant_id = operation.tenant_id
            AND hold.account_id = operation.account_id AND hold.id = operation.resource_id
            AND hold.status = 'RELEASED'
            AND hold.released_at = operation.recorded_at
            AND hold.released_at = operation.occurred_at
        )) OR (operation.operation_kind = 'HOLD_EXPIRE' AND EXISTS (
          SELECT 1 FROM public.loyalty_hold hold
          WHERE hold.tenant_id = operation.tenant_id
            AND hold.account_id = operation.account_id AND hold.id = operation.resource_id
            AND hold.status = 'EXPIRED'
            AND hold.expired_at = operation.recorded_at
            AND hold.expired_at = operation.occurred_at
        )) OR (operation.operation_kind NOT IN ('HOLD', 'HOLD_RELEASE', 'HOLD_EXPIRE') AND EXISTS (
          SELECT 1 FROM public.ledger_entry entry
          WHERE entry.tenant_id = operation.tenant_id
            AND entry.account_id = operation.account_id AND entry.id = operation.resource_id
            AND entry.occurred_at = operation.occurred_at
            AND entry.recorded_at = operation.recorded_at
            AND operation.operation_kind = CASE
              WHEN entry.entry_kind = 'CREDIT' THEN 'CREDIT'
              WHEN entry.source_key LIKE 'adjustment:%' THEN 'ADJUSTMENT'
              WHEN entry.source_key LIKE 'expiration:%' THEN 'EXPIRATION'
              ELSE 'DEBIT'
            END
        ))
      )
  ) THEN
    RAISE EXCEPTION 'Loyalty reconstruction found contradictory FIFO operation history.'
      USING ERRCODE = 'P3309';
  END IF;

  SELECT count(*) INTO ledger_count FROM public.ledger_allocation
  WHERE tenant_id = input_tenant_id AND account_id = input_account_id;
  IF ledger_count = 0 AND EXISTS (
    SELECT 1 FROM public.ledger_entry WHERE tenant_id = input_tenant_id
      AND account_id = input_account_id AND entry_kind = 'DEBIT'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.loyalty_hold WHERE tenant_id = input_tenant_id
      AND account_id = input_account_id
  ) AND NOT EXISTS (
    SELECT 1 FROM public.ledger_entry WHERE tenant_id = input_tenant_id
      AND account_id = input_account_id AND source_key LIKE 'expiration:%'
  ) THEN
    -- Reuse the proven migration replay in a scoped recursive call by refusing ambiguity: the
    -- deterministic empty-allocation case is repaired by replaying entries through temporary debt.
    -- The loop is intentionally duplicated in compact form to keep ledger rows immutable.
    DECLARE
      entry_record public.ledger_entry%ROWTYPE;
      debit_record public.ledger_entry%ROWTYPE;
      lot_record public.point_lot%ROWTYPE;
      running bigint := 0;
      remaining bigint;
      capacity bigint;
    BEGIN
      FOR event_record IN
        SELECT operation.sequence, operation.resource_id
        FROM public.loyalty_fifo_operation operation
        WHERE operation.tenant_id = input_tenant_id
          AND operation.account_id = input_account_id
          AND operation.operation_kind <> 'HOLD'
        ORDER BY operation.sequence
      LOOP
        SELECT * INTO entry_record FROM public.ledger_entry
        WHERE tenant_id = input_tenant_id AND id = event_record.resource_id;
        IF entry_record.entry_kind = 'CREDIT' THEN
          remaining := LEAST(GREATEST(-running, 0), entry_record.quantity);
          SELECT * INTO lot_record FROM public.point_lot
          WHERE tenant_id = input_tenant_id AND credit_entry_id = entry_record.id;
          FOR debit_record IN SELECT debit.* FROM public.ledger_entry debit
            JOIN public.loyalty_fifo_operation debit_operation
              ON debit_operation.tenant_id = debit.tenant_id
              AND debit_operation.account_id = debit.account_id
              AND debit_operation.resource_id = debit.id
              AND debit_operation.operation_kind IN ('DEBIT', 'ADJUSTMENT', 'EXPIRATION')
            WHERE debit.tenant_id = input_tenant_id AND debit.account_id = input_account_id
              AND debit.entry_kind = 'DEBIT'
              AND debit_operation.sequence < event_record.sequence
              AND -debit.quantity > COALESCE((SELECT sum(a.quantity)
                FROM public.ledger_allocation a WHERE a.tenant_id = input_tenant_id
                  AND a.debit_entry_id = debit.id), 0)
            ORDER BY debit_operation.sequence
          LOOP
            EXIT WHEN remaining = 0;
            SELECT -debit_record.quantity - COALESCE(sum(quantity), 0) INTO capacity
            FROM public.ledger_allocation WHERE tenant_id = input_tenant_id
              AND debit_entry_id = debit_record.id;
            capacity := LEAST(capacity, remaining);
            IF capacity > 0 THEN
              INSERT INTO public.ledger_allocation VALUES (
                gen_random_uuid(), input_tenant_id, input_account_id, debit_record.id,
                lot_record.id, capacity, entry_record.recorded_at
              );
              allocation_count := allocation_count + 1; remaining := remaining - capacity;
            END IF;
          END LOOP;
          IF remaining <> 0 THEN
            RAISE EXCEPTION 'Loyalty reconstruction cannot explain historical debt.'
              USING ERRCODE = 'P3309';
          END IF;
        ELSE
          remaining := -entry_record.quantity;
          FOR lot_record IN SELECT lot.* FROM public.point_lot lot
            JOIN public.loyalty_fifo_operation credit_operation
              ON credit_operation.tenant_id = lot.tenant_id
              AND credit_operation.account_id = lot.account_id
              AND credit_operation.resource_id = lot.credit_entry_id
              AND credit_operation.operation_kind = 'CREDIT'
            WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
              AND credit_operation.sequence < event_record.sequence
              AND (lot.expires_at IS NULL OR entry_record.recorded_at < lot.expires_at)
              AND lot.granted_quantity > COALESCE((SELECT sum(a.quantity)
                FROM public.ledger_allocation a WHERE a.tenant_id = input_tenant_id
                  AND a.point_lot_id = lot.id), 0)
            ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
          LOOP
            EXIT WHEN remaining = 0;
            SELECT lot_record.granted_quantity - COALESCE(sum(quantity), 0) INTO capacity
            FROM public.ledger_allocation WHERE tenant_id = input_tenant_id
              AND point_lot_id = lot_record.id;
            capacity := LEAST(capacity, remaining);
            IF capacity > 0 THEN
              INSERT INTO public.ledger_allocation VALUES (
                gen_random_uuid(), input_tenant_id, input_account_id, entry_record.id,
                lot_record.id, capacity, entry_record.recorded_at
              );
              allocation_count := allocation_count + 1; remaining := remaining - capacity;
            END IF;
          END LOOP;
          IF remaining <> 0 AND entry_record.source_key NOT LIKE 'adjustment:%' THEN
            RAISE EXCEPTION 'Loyalty reconstruction cannot allocate an ordinary debit.'
              USING ERRCODE = 'P3309';
          END IF;
        END IF;
        running := running + entry_record.quantity;
      END LOOP;
    END;
  ELSIF EXISTS (
    SELECT 1 FROM public.ledger_entry debit
    WHERE debit.tenant_id = input_tenant_id AND debit.account_id = input_account_id
      AND debit.entry_kind = 'DEBIT'
      AND -debit.quantity < (SELECT COALESCE(sum(a.quantity), 0) FROM public.ledger_allocation a
        WHERE a.tenant_id = debit.tenant_id AND a.debit_entry_id = debit.id)
  ) THEN
    RAISE EXCEPTION 'Loyalty reconstruction found contradictory allocations.' USING ERRCODE = 'P3309';
  END IF;

  -- A reconciliation position is canonical only after all slices due at rebuilt_at are settled.
  -- Any contradiction detected below aborts this transaction, including these tentative effects.
  PERFORM public.fideleo_expire_account_lots_internal(
    input_tenant_id, input_account_id, input_rebuilt_at
  );
  SELECT * INTO account_record FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id;

  DROP TABLE IF EXISTS pg_temp.fideleo_expected_ledger_allocation;
  DROP TABLE IF EXISTS pg_temp.fideleo_expected_hold_allocation;
  DROP TABLE IF EXISTS pg_temp.fideleo_expected_hold_state;
  CREATE TEMP TABLE fideleo_expected_ledger_allocation (
    debit_entry_id uuid NOT NULL,
    point_lot_id uuid NOT NULL,
    quantity bigint NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (debit_entry_id, point_lot_id)
  ) ON COMMIT DROP;
  CREATE TEMP TABLE fideleo_expected_hold_allocation (
    hold_id uuid NOT NULL,
    point_lot_id uuid NOT NULL,
    quantity bigint NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (hold_id, point_lot_id)
  ) ON COMMIT DROP;
  CREATE TEMP TABLE fideleo_expected_hold_state (
    hold_id uuid PRIMARY KEY,
    status text NOT NULL CHECK (status IN ('ACTIVE', 'RELEASED', 'EXPIRED'))
  ) ON COMMIT DROP;

  -- Replay the actual order allocated while each writer held the account lock. Business timestamps
  -- and UUIDs deliberately have no ordering role here.
  FOR event_record IN
    SELECT operation.sequence, operation.operation_kind, operation.resource_id
    FROM public.loyalty_fifo_operation operation
    WHERE operation.tenant_id = input_tenant_id AND operation.account_id = input_account_id
    ORDER BY operation.sequence
  LOOP
    IF event_record.operation_kind IN ('HOLD_RELEASE', 'HOLD_EXPIRE') THEN
      UPDATE pg_temp.fideleo_expected_hold_state
      SET status = CASE event_record.operation_kind
        WHEN 'HOLD_RELEASE' THEN 'RELEASED'
        ELSE 'EXPIRED'
      END
      WHERE hold_id = event_record.resource_id AND status = 'ACTIVE';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Loyalty reconstruction found an invalid hold transition sequence.'
          USING ERRCODE = 'P3309';
      END IF;
    ELSIF event_record.operation_kind <> 'HOLD' THEN
      SELECT * INTO entry_record FROM public.ledger_entry
      WHERE tenant_id = input_tenant_id AND id = event_record.resource_id;

      IF entry_record.entry_kind = 'CREDIT' THEN
        SELECT * INTO lot_record FROM public.point_lot
        WHERE tenant_id = input_tenant_id AND credit_entry_id = entry_record.id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Loyalty reconstruction found a missing credit lot.'
            USING ERRCODE = 'P3309';
        END IF;
        remaining := LEAST(GREATEST(-running_balance, 0), entry_record.quantity);
        FOR debit_record IN
          SELECT debit.* FROM public.ledger_entry debit
          JOIN public.loyalty_fifo_operation debit_operation
            ON debit_operation.tenant_id = debit.tenant_id
            AND debit_operation.account_id = debit.account_id
            AND debit_operation.resource_id = debit.id
            AND debit_operation.operation_kind IN ('DEBIT', 'ADJUSTMENT', 'EXPIRATION')
          WHERE debit.tenant_id = input_tenant_id AND debit.account_id = input_account_id
            AND debit.entry_kind = 'DEBIT'
            AND debit_operation.sequence < event_record.sequence
            AND -debit.quantity > COALESCE((
              SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_ledger_allocation expected
              WHERE expected.debit_entry_id = debit.id
            ), 0)
          ORDER BY debit_operation.sequence
        LOOP
          EXIT WHEN remaining = 0;
          SELECT -debit_record.quantity - COALESCE(sum(expected.quantity), 0)::bigint
            INTO capacity
          FROM pg_temp.fideleo_expected_ledger_allocation expected
          WHERE expected.debit_entry_id = debit_record.id;
          capacity := LEAST(capacity, remaining);
          IF capacity > 0 THEN
            INSERT INTO pg_temp.fideleo_expected_ledger_allocation (
              debit_entry_id, point_lot_id, quantity, created_at
            ) VALUES (debit_record.id, lot_record.id, capacity, entry_record.recorded_at);
            remaining := remaining - capacity;
          END IF;
        END LOOP;
        IF remaining <> 0 THEN
          RAISE EXCEPTION 'Loyalty reconstruction cannot explain historical debt.'
            USING ERRCODE = 'P3309';
        END IF;
      ELSIF entry_record.source_key LIKE 'expiration:%' THEN
        IF entry_record.source_key !~* '^expiration:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]+$' THEN
          RAISE EXCEPTION 'Loyalty reconstruction found an invalid expiration source.'
            USING ERRCODE = 'P3309';
        END IF;
        expiration_lot_id := split_part(entry_record.source_key, ':', 2)::uuid;
        expiration_cursor := split_part(entry_record.source_key, ':', 3)::bigint;
        SELECT COALESCE(sum(expected.quantity), 0)::bigint INTO expected_quantity
        FROM pg_temp.fideleo_expected_ledger_allocation expected
        JOIN public.ledger_entry debit
          ON debit.tenant_id = input_tenant_id AND debit.id = expected.debit_entry_id
        WHERE expected.point_lot_id = expiration_lot_id
          AND debit.source_key LIKE 'expiration:' || expiration_lot_id::text || ':%';
        IF expiration_cursor IS DISTINCT FROM expected_quantity THEN
          RAISE EXCEPTION 'Loyalty reconstruction found an invalid expiration cursor.'
            USING ERRCODE = 'P3309';
        END IF;
        SELECT lot.* INTO lot_record FROM public.point_lot lot
        WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
          AND lot.id = expiration_lot_id AND lot.expires_at <= entry_record.recorded_at;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Loyalty reconstruction found an invalid expiration lot.'
            USING ERRCODE = 'P3309';
        END IF;
        SELECT lot_record.granted_quantity
          - COALESCE((SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_ledger_allocation expected
              WHERE expected.point_lot_id = lot_record.id), 0)
          - COALESCE((SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_hold_allocation expected
              JOIN pg_temp.fideleo_expected_hold_state hold_state
                ON hold_state.hold_id = expected.hold_id
              WHERE expected.point_lot_id = lot_record.id
                AND hold_state.status = 'ACTIVE'), 0)
          INTO capacity;
        IF capacity < -entry_record.quantity THEN
          RAISE EXCEPTION 'Loyalty reconstruction found an excessive expiration slice.'
            USING ERRCODE = 'P3309';
        END IF;
        INSERT INTO pg_temp.fideleo_expected_ledger_allocation (
          debit_entry_id, point_lot_id, quantity, created_at
        ) VALUES (entry_record.id, lot_record.id, -entry_record.quantity, entry_record.recorded_at);
      ELSE
        remaining := -entry_record.quantity;
        FOR lot_record IN
          SELECT lot.* FROM public.point_lot lot
          JOIN public.loyalty_fifo_operation credit_operation
            ON credit_operation.tenant_id = lot.tenant_id
            AND credit_operation.account_id = lot.account_id
            AND credit_operation.resource_id = lot.credit_entry_id
            AND credit_operation.operation_kind = 'CREDIT'
          WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
            AND credit_operation.sequence < event_record.sequence
            AND (lot.expires_at IS NULL OR entry_record.recorded_at < lot.expires_at)
            AND lot.granted_quantity >
              COALESCE((SELECT sum(expected.quantity)
                FROM pg_temp.fideleo_expected_ledger_allocation expected
                WHERE expected.point_lot_id = lot.id), 0)
              + COALESCE((SELECT sum(expected.quantity)
                FROM pg_temp.fideleo_expected_hold_allocation expected
                JOIN pg_temp.fideleo_expected_hold_state hold_state
                  ON hold_state.hold_id = expected.hold_id
                WHERE expected.point_lot_id = lot.id
                  AND hold_state.status = 'ACTIVE'), 0)
          ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
        LOOP
          EXIT WHEN remaining = 0;
          SELECT lot_record.granted_quantity
            - COALESCE((SELECT sum(expected.quantity)
                FROM pg_temp.fideleo_expected_ledger_allocation expected
                WHERE expected.point_lot_id = lot_record.id), 0)
            - COALESCE((SELECT sum(expected.quantity)
                FROM pg_temp.fideleo_expected_hold_allocation expected
                JOIN pg_temp.fideleo_expected_hold_state hold_state
                  ON hold_state.hold_id = expected.hold_id
                WHERE expected.point_lot_id = lot_record.id
                  AND hold_state.status = 'ACTIVE'), 0)
            INTO capacity;
          capacity := LEAST(GREATEST(capacity, 0), remaining);
          IF capacity > 0 THEN
            INSERT INTO pg_temp.fideleo_expected_ledger_allocation (
              debit_entry_id, point_lot_id, quantity, created_at
            ) VALUES (entry_record.id, lot_record.id, capacity, entry_record.recorded_at);
            remaining := remaining - capacity;
          END IF;
        END LOOP;
        IF remaining <> 0 AND entry_record.source_key NOT LIKE 'adjustment:%' THEN
          RAISE EXCEPTION 'Loyalty reconstruction cannot allocate an ordinary debit.'
            USING ERRCODE = 'P3309';
        END IF;
      END IF;
      running_balance := running_balance + entry_record.quantity;
    ELSE
      SELECT * INTO hold_record FROM public.loyalty_hold
      WHERE tenant_id = input_tenant_id AND id = event_record.resource_id;
      remaining := hold_record.quantity;
      FOR lot_record IN
        SELECT lot.* FROM public.point_lot lot
        JOIN public.loyalty_fifo_operation credit_operation
          ON credit_operation.tenant_id = lot.tenant_id
          AND credit_operation.account_id = lot.account_id
          AND credit_operation.resource_id = lot.credit_entry_id
          AND credit_operation.operation_kind = 'CREDIT'
        WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
          AND credit_operation.sequence < event_record.sequence
          AND (lot.expires_at IS NULL OR hold_record.created_at < lot.expires_at)
          AND lot.granted_quantity >
            COALESCE((SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_ledger_allocation expected
              WHERE expected.point_lot_id = lot.id), 0)
            + COALESCE((SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_hold_allocation expected
              JOIN pg_temp.fideleo_expected_hold_state prior_hold_state
                ON prior_hold_state.hold_id = expected.hold_id
              WHERE expected.point_lot_id = lot.id
                AND prior_hold_state.status = 'ACTIVE'), 0)
        ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
      LOOP
        EXIT WHEN remaining = 0;
        SELECT lot_record.granted_quantity
          - COALESCE((SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_ledger_allocation expected
              WHERE expected.point_lot_id = lot_record.id), 0)
          - COALESCE((SELECT sum(expected.quantity)
              FROM pg_temp.fideleo_expected_hold_allocation expected
              JOIN pg_temp.fideleo_expected_hold_state prior_hold_state
                ON prior_hold_state.hold_id = expected.hold_id
              WHERE expected.point_lot_id = lot_record.id
                AND prior_hold_state.status = 'ACTIVE'), 0)
          INTO capacity;
        capacity := LEAST(GREATEST(capacity, 0), remaining);
        IF capacity > 0 THEN
          INSERT INTO pg_temp.fideleo_expected_hold_allocation (
            hold_id, point_lot_id, quantity, created_at
          ) VALUES (hold_record.id, lot_record.id, capacity, hold_record.created_at);
          remaining := remaining - capacity;
        END IF;
      END LOOP;
      IF remaining <> 0 THEN
        RAISE EXCEPTION 'Loyalty reconstruction cannot allocate a hold exactly.'
          USING ERRCODE = 'P3309';
      END IF;
      INSERT INTO pg_temp.fideleo_expected_hold_state (hold_id, status)
      VALUES (hold_record.id, 'ACTIVE');
    END IF;
  END LOOP;

  IF running_balance IS DISTINCT FROM account_record.balance
    OR (SELECT count(*) FROM public.ledger_allocation
        WHERE tenant_id = input_tenant_id AND account_id = input_account_id)
      IS DISTINCT FROM (SELECT count(*) FROM pg_temp.fideleo_expected_ledger_allocation)
    OR EXISTS (
      SELECT 1
      FROM public.ledger_allocation stored
      FULL JOIN pg_temp.fideleo_expected_ledger_allocation expected
        ON expected.debit_entry_id = stored.debit_entry_id
        AND expected.point_lot_id = stored.point_lot_id
      WHERE (stored.tenant_id = input_tenant_id AND stored.account_id = input_account_id
          OR stored.id IS NULL)
        AND (stored.id IS NULL OR expected.debit_entry_id IS NULL
          OR stored.quantity IS DISTINCT FROM expected.quantity
          OR stored.created_at IS DISTINCT FROM expected.created_at)
    )
    OR (SELECT count(*) FROM public.loyalty_hold_allocation
        WHERE tenant_id = input_tenant_id AND account_id = input_account_id)
      IS DISTINCT FROM (SELECT count(*) FROM pg_temp.fideleo_expected_hold_allocation)
    OR EXISTS (
      SELECT 1
      FROM public.loyalty_hold_allocation stored
      FULL JOIN pg_temp.fideleo_expected_hold_allocation expected
        ON expected.hold_id = stored.hold_id AND expected.point_lot_id = stored.point_lot_id
      WHERE (stored.tenant_id = input_tenant_id AND stored.account_id = input_account_id
          OR stored.id IS NULL)
        AND (stored.id IS NULL OR expected.hold_id IS NULL
          OR stored.quantity IS DISTINCT FROM expected.quantity
          OR stored.created_at IS DISTINCT FROM expected.created_at)
    )
  THEN
    RAISE EXCEPTION 'Loyalty reconstruction found a non-FIFO projection.'
      USING ERRCODE = 'P3309';
  END IF;

  SELECT COALESCE(sum(lot.granted_quantity - COALESCE((
    SELECT sum(a.quantity) FROM public.ledger_allocation a
    WHERE a.tenant_id = lot.tenant_id AND a.point_lot_id = lot.id
  ), 0)), 0)::bigint INTO remaining_lots
  FROM public.point_lot lot
  WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id;
  IF remaining_lots IS DISTINCT FROM GREATEST(account_record.balance, 0) THEN
    RAISE EXCEPTION 'Loyalty reconstruction remaining lots contradict the ledger balance.'
      USING ERRCODE = 'P3309';
  END IF;

  SELECT COALESCE(sum(a.quantity), 0)::bigint INTO held
  FROM public.loyalty_hold_allocation a JOIN public.loyalty_hold hold
    ON hold.tenant_id = a.tenant_id AND hold.id = a.hold_id
  WHERE a.tenant_id = input_tenant_id AND a.account_id = input_account_id
    AND hold.status = 'ACTIVE' AND input_rebuilt_at < hold.expires_at;
  RETURN QUERY SELECT account_record.balance, GREATEST(account_record.balance - held, 0),
    GREATEST(-account_record.balance, 0), lot_count, allocation_count;
END;
$$;

ALTER TABLE point_lot ENABLE ROW LEVEL SECURITY;
ALTER TABLE point_lot FORCE ROW LEVEL SECURITY;
CREATE POLICY point_lot_business_policy ON point_lot
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
ALTER TABLE ledger_allocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_allocation FORCE ROW LEVEL SECURITY;
CREATE POLICY ledger_allocation_business_policy ON ledger_allocation
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
ALTER TABLE loyalty_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY loyalty_hold_business_policy ON loyalty_hold
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
ALTER TABLE loyalty_hold_allocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_hold_allocation FORCE ROW LEVEL SECURITY;
CREATE POLICY loyalty_hold_allocation_business_policy ON loyalty_hold_allocation
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
ALTER TABLE loyalty_fifo_operation ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_fifo_operation FORCE ROW LEVEL SECURITY;
CREATE POLICY loyalty_fifo_operation_business_policy ON loyalty_fifo_operation
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

GRANT SELECT ON point_lot, ledger_allocation, loyalty_hold, loyalty_hold_allocation,
  loyalty_fifo_operation TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON point_lot, ledger_allocation, loyalty_hold, loyalty_hold_allocation,
  loyalty_fifo_operation FROM fideleo_app;
REVOKE ALL ON point_lot, ledger_allocation, loyalty_hold, loyalty_hold_allocation,
  loyalty_fifo_operation FROM fideleo_worker;

REVOKE ALL ON FUNCTION fideleo_append_loyalty_fifo_operation(
  uuid, uuid, text, uuid, timestamptz, timestamptz
) FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_expire_account_lots_internal(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_expire_account_lots_internal(uuid, uuid, timestamptz)
  FROM fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_create_loyalty_hold(uuid, uuid, uuid, text, bigint, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_create_loyalty_hold(uuid, uuid, uuid, text, bigint, timestamptz, timestamptz) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_release_loyalty_hold(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_release_loyalty_hold(uuid, uuid, timestamptz) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_loyalty_position(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_loyalty_position(uuid, uuid, timestamptz) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_process_loyalty_expirations(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_process_loyalty_expirations(timestamptz, integer) TO fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_reconcile_loyalty_account(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_reconcile_loyalty_account(uuid, uuid, timestamptz)
  FROM fideleo_app, fideleo_worker;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
ALTER ROLE fideleo_worker NOSUPERUSER NOBYPASSRLS;
