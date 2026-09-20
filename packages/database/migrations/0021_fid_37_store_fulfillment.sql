-- FID-37: in-store fulfillment of an active Redemption. PostgreSQL remains the source of truth.

ALTER TABLE redemption
  ADD COLUMN fulfillment_nonce text,
  ADD COLUMN fulfilled_at timestamptz,
  ADD COLUMN fulfilled_by_staff_membership_id uuid,
  ADD COLUMN fulfillment_ledger_entry_id uuid;

UPDATE redemption
SET fulfillment_nonce = replace(gen_random_uuid()::text, '-', '');

ALTER TABLE redemption
  ALTER COLUMN fulfillment_nonce SET NOT NULL,
  ALTER COLUMN fulfillment_nonce SET DEFAULT
    replace(gen_random_uuid()::text, '-', ''),
  ADD CONSTRAINT redemption_fulfillment_nonce_key UNIQUE (fulfillment_nonce),
  ADD CONSTRAINT redemption_fulfillment_nonce_check
    CHECK (fulfillment_nonce ~ '^[A-Za-z0-9_-]{32}$'),
  ADD CONSTRAINT redemption_fulfilled_staff_fkey
    FOREIGN KEY (tenant_id, fulfilled_by_staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT redemption_fulfillment_ledger_entry_fkey
    FOREIGN KEY (tenant_id, fulfillment_ledger_entry_id)
    REFERENCES ledger_entry(tenant_id, id) ON DELETE RESTRICT;

-- The nonce is a short-lived bearer secret. Customer and Staff access is limited to the scoped
-- SECURITY DEFINER projections/command below; no runtime role keeps raw table visibility.
REVOKE SELECT ON redemption FROM fideleo_app;

ALTER TABLE redemption
  DROP CONSTRAINT redemption_status_check,
  DROP CONSTRAINT redemption_lifecycle_check,
  DROP CONSTRAINT redemption_timestamps_check,
  ADD CONSTRAINT redemption_status_check
    CHECK (status IN ('RESERVED', 'CANCELLED', 'EXPIRED', 'FULFILLED')),
  ADD CONSTRAINT redemption_lifecycle_check CHECK (
    (status = 'RESERVED' AND cancelled_at IS NULL AND expired_at IS NULL
      AND fulfilled_at IS NULL AND fulfilled_by_staff_membership_id IS NULL
      AND fulfillment_ledger_entry_id IS NULL)
    OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL AND expired_at IS NULL
      AND fulfilled_at IS NULL AND fulfilled_by_staff_membership_id IS NULL
      AND fulfillment_ledger_entry_id IS NULL)
    OR (status = 'EXPIRED' AND expired_at IS NOT NULL AND cancelled_at IS NULL
      AND fulfilled_at IS NULL AND fulfilled_by_staff_membership_id IS NULL
      AND fulfillment_ledger_entry_id IS NULL)
    OR (status = 'FULFILLED' AND fulfilled_at IS NOT NULL AND cancelled_at IS NULL
      AND expired_at IS NULL AND fulfilled_by_staff_membership_id IS NOT NULL
      AND ((cost_units = 0 AND fulfillment_ledger_entry_id IS NULL)
        OR (cost_units > 0 AND fulfillment_ledger_entry_id IS NOT NULL)))
  ),
  ADD CONSTRAINT redemption_timestamps_check CHECK (
    updated_at >= created_at AND created_at = reserved_at
    AND (cancelled_at IS NULL OR cancelled_at >= reserved_at)
    AND (expired_at IS NULL OR expired_at >= expires_at)
    AND (fulfilled_at IS NULL OR (fulfilled_at >= reserved_at AND fulfilled_at < expires_at))
  );

CREATE OR REPLACE FUNCTION fideleo_redemption_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Redemption history is append-only.' USING ERRCODE = 'P3608';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
    OR NEW.account_id IS DISTINCT FROM OLD.account_id
    OR NEW.reward_id IS DISTINCT FROM OLD.reward_id
    OR NEW.reward_version_id IS DISTINCT FROM OLD.reward_version_id
    OR NEW.stock_id IS DISTINCT FROM OLD.stock_id OR NEW.store_id IS DISTINCT FROM OLD.store_id
    OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.hold_id IS DISTINCT FROM OLD.hold_id
    OR NEW.intent_key IS DISTINCT FROM OLD.intent_key OR NEW.unit IS DISTINCT FROM OLD.unit
    OR NEW.cost_units IS DISTINCT FROM OLD.cost_units OR NEW.reserved_at IS DISTINCT FROM OLD.reserved_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.fulfillment_nonce IS DISTINCT FROM OLD.fulfillment_nonce
  THEN RAISE EXCEPTION 'Redemption structural fields are immutable.' USING ERRCODE = 'P3608'; END IF;
  IF OLD.status <> 'RESERVED' OR NEW.status NOT IN ('CANCELLED', 'EXPIRED', 'FULFILLED') THEN
    RAISE EXCEPTION 'Redemption transition is invalid.' USING ERRCODE = 'P3608';
  END IF;
  IF NEW.status <> 'FULFILLED' AND (
    NEW.fulfilled_at IS DISTINCT FROM OLD.fulfilled_at
    OR NEW.fulfilled_by_staff_membership_id IS DISTINCT FROM OLD.fulfilled_by_staff_membership_id
    OR NEW.fulfillment_ledger_entry_id IS DISTINCT FROM OLD.fulfillment_ledger_entry_id
  ) THEN
    RAISE EXCEPTION 'Redemption fulfillment fields are immutable.' USING ERRCODE = 'P3608';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_redemption_integrity()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.loyalty_account a
      WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.account_id
        AND a.membership_id=NEW.membership_id AND a.unit=NEW.unit)
    OR NOT EXISTS (SELECT 1 FROM public.reward_version v
      WHERE v.tenant_id=NEW.tenant_id AND v.id=NEW.reward_version_id
        AND v.reward_id=NEW.reward_id AND v.unit=NEW.unit AND v.cost_units=NEW.cost_units)
    OR NOT EXISTS (SELECT 1 FROM public.reward_store_stock s
      WHERE s.tenant_id=NEW.tenant_id AND s.id=NEW.stock_id
        AND s.reward_id=NEW.reward_id AND s.store_id=NEW.store_id)
    OR (NEW.grant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.reward_grant g
      WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.grant_id
        AND g.membership_id=NEW.membership_id AND g.reward_version_id=NEW.reward_version_id))
    OR (NEW.hold_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.loyalty_hold h
      WHERE h.tenant_id=NEW.tenant_id AND h.id=NEW.hold_id AND h.account_id=NEW.account_id
        AND h.quantity=NEW.cost_units AND h.expires_at=NEW.expires_at
        AND h.source_key='redemption:' || NEW.id::text
        AND ((NEW.status='RESERVED' AND h.status='ACTIVE')
          OR (NEW.status IN ('CANCELLED','FULFILLED') AND h.status='RELEASED')
          OR (NEW.status='EXPIRED' AND h.status='EXPIRED'))))
    OR (NEW.status='FULFILLED' AND NOT EXISTS (
      SELECT 1 FROM public.staff_membership staff
      WHERE staff.tenant_id=NEW.tenant_id AND staff.id=NEW.fulfilled_by_staff_membership_id
    ))
    OR (NEW.fulfillment_ledger_entry_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.ledger_entry entry
      WHERE entry.tenant_id=NEW.tenant_id AND entry.id=NEW.fulfillment_ledger_entry_id
        AND entry.account_id=NEW.account_id AND entry.entry_kind='DEBIT'
        AND entry.quantity=-NEW.cost_units
        AND entry.source_key='redemption:' || NEW.id::text
    ))
  THEN RAISE EXCEPTION 'Redemption relation is inconsistent.' USING ERRCODE='P3610'; END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_redemption_event_integrity()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE expected_type text; expected_version bigint;
BEGIN
  expected_type := CASE NEW.status
    WHEN 'RESERVED' THEN 'redemption.reserved'
    WHEN 'CANCELLED' THEN 'redemption.cancelled'
    WHEN 'FULFILLED' THEN 'redemption.fulfilled'
    ELSE 'redemption.expired' END;
  expected_version := CASE WHEN NEW.status='RESERVED' THEN 1 ELSE 2 END;
  IF NOT EXISTS (SELECT 1 FROM public.outbox_event e WHERE e.tenant_id=NEW.tenant_id
    AND e.aggregate_type='redemption' AND e.aggregate_id=NEW.id
    AND e.aggregate_version=expected_version AND e.event_type=expected_type
    AND e.event_version=1 AND e.payload->>'redemptionId'=NEW.id::text
    AND e.payload->>'status'=NEW.status)
  THEN RAISE EXCEPTION 'Redemption transition requires its durable event.' USING ERRCODE='check_violation'; END IF;
  RETURN NULL;
END;
$$;

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'tenant.created', 'tenant.suspended', 'store.created', 'store.updated',
  'reward.created', 'reward.draft-created', 'reward.draft-updated',
  'reward.published', 'reward.archived', 'reward.stock-updated', 'reward.granted',
  'redemption.reserved', 'redemption.cancelled', 'redemption.expired', 'redemption.fulfilled'
));

-- The Customer projection is the only runtime surface returning the short-lived fulfillment code.
CREATE FUNCTION fideleo_redemption_snapshot_v2(input_tenant_id uuid, input_redemption_id uuid)
RETURNS TABLE (
  redemption_id uuid, tenant_id uuid, membership_id uuid, account_id uuid, reward_id uuid,
  reward_version_id uuid, stock_id uuid, store_id uuid, grant_id uuid, hold_id uuid,
  intent_key uuid, unit text, cost_units bigint, redemption_status text,
  reserved_at timestamptz, expires_at timestamptz, cancelled_at timestamptz,
  expired_at timestamptz, fulfilled_at timestamptz, fulfillment_nonce text,
  revision bigint, reward_name text, reward_version integer,
  description text, conditions jsonb, store_name text
)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
  SELECT r.id, r.tenant_id, r.membership_id, r.account_id, r.reward_id,
    r.reward_version_id, r.stock_id, r.store_id, r.grant_id, r.hold_id,
    r.intent_key, r.unit, r.cost_units, r.status, r.reserved_at, r.expires_at,
    r.cancelled_at, r.expired_at, r.fulfilled_at,
    CASE WHEN r.status='RESERVED' THEN r.fulfillment_nonce ELSE NULL END,
    r.revision, reward.name, version.version, version.description, version.conditions, store.name
  FROM public.redemption r
  JOIN public.reward ON reward.tenant_id=r.tenant_id AND reward.id=r.reward_id
  JOIN public.reward_version version ON version.tenant_id=r.tenant_id AND version.id=r.reward_version_id
  JOIN public.store ON store.tenant_id=r.tenant_id AND store.id=r.store_id
  WHERE r.tenant_id=input_tenant_id AND r.id=input_redemption_id
    AND input_tenant_id=public.fideleo_current_tenant_id()
    AND (public.fideleo_current_customer_id() IS NULL OR EXISTS (
      SELECT 1 FROM public.membership m WHERE m.tenant_id=r.tenant_id
        AND m.id=r.membership_id AND m.customer_id=public.fideleo_current_customer_id()
        AND m.status='ACTIVE'
    ))
$$;

CREATE FUNCTION fideleo_list_customer_redemptions_v2(
  input_customer_id uuid,input_membership_id uuid,input_limit integer,
  input_cursor_at timestamptz,input_cursor_id uuid
)
RETURNS TABLE (
  redemption_id uuid, tenant_id uuid, membership_id uuid, account_id uuid, reward_id uuid,
  reward_version_id uuid, stock_id uuid, store_id uuid, grant_id uuid, hold_id uuid,
  intent_key uuid, unit text, cost_units bigint, redemption_status text,
  reserved_at timestamptz, expires_at timestamptz, cancelled_at timestamptz,
  expired_at timestamptz, fulfilled_at timestamptz, fulfillment_nonce text,
  revision bigint, reward_name text, reward_version integer,
  description text, conditions jsonb, store_name text
)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
DECLARE scoped_tenant uuid;
BEGIN
  IF input_limit NOT BETWEEN 1 AND 51 OR ((input_cursor_at IS NULL)<>(input_cursor_id IS NULL))
    OR public.fideleo_current_customer_id() IS DISTINCT FROM input_customer_id
  THEN RAISE EXCEPTION 'Redemption pagination is invalid.' USING ERRCODE='P3601'; END IF;
  SELECT m.tenant_id INTO scoped_tenant FROM public.membership m WHERE m.id=input_membership_id
    AND m.customer_id=input_customer_id AND m.status='ACTIVE';
  IF NOT FOUND OR scoped_tenant IS DISTINCT FROM public.fideleo_current_tenant_id() THEN
    RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602';
  END IF;
  RETURN QUERY SELECT snapshot.* FROM public.redemption r
    CROSS JOIN LATERAL public.fideleo_redemption_snapshot_v2(scoped_tenant,r.id) snapshot
    WHERE r.tenant_id=scoped_tenant AND r.membership_id=input_membership_id
      AND (input_cursor_at IS NULL OR (r.reserved_at,r.id)<(input_cursor_at,input_cursor_id))
    ORDER BY r.reserved_at DESC,r.id DESC LIMIT input_limit;
END;
$$;

-- Exact conversion of a Redemption hold into ledger consumption. The caller holds account,
-- FIFO lots, hold, stock and Redemption locks. Allocations are copied from the protected lots;
-- no generic FIFO pass can choose different lots after the hold is released.
CREATE FUNCTION fideleo_consume_redemption_hold_locked(
  input_tenant_id uuid,input_redemption_id uuid,input_entry_id uuid,
  input_staff_membership_id uuid,input_now timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r public.redemption%ROWTYPE; allocated bigint; account_row public.loyalty_account%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.redemption
  WHERE tenant_id=input_tenant_id AND id=input_redemption_id FOR UPDATE;
  IF NOT FOUND OR r.status<>'RESERVED' OR r.cost_units<=0 OR r.hold_id IS NULL
    OR input_now IS NULL OR input_now>=r.expires_at
  THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
  SELECT COALESCE(sum(quantity),0)::bigint INTO allocated FROM public.loyalty_hold_allocation
  WHERE tenant_id=input_tenant_id AND hold_id=r.hold_id;
  IF allocated<>r.cost_units THEN
    RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704';
  END IF;
  INSERT INTO public.ledger_entry(id,tenant_id,account_id,entry_kind,quantity,source_key,occurred_at,recorded_at)
  VALUES(input_entry_id,input_tenant_id,r.account_id,'DEBIT',-r.cost_units,
    'redemption:'||r.id::text,input_now,input_now);
  UPDATE public.redemption SET status='FULFILLED',fulfilled_at=input_now,
    fulfilled_by_staff_membership_id=input_staff_membership_id,
    fulfillment_ledger_entry_id=input_entry_id,updated_at=input_now,revision=revision+1
  WHERE tenant_id=input_tenant_id AND id=r.id;
  UPDATE public.loyalty_hold SET status='RELEASED',released_at=input_now,updated_at=input_now
  WHERE tenant_id=input_tenant_id AND id=r.hold_id AND status='ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
  PERFORM public.fideleo_append_loyalty_fifo_operation(
    input_tenant_id,r.account_id,'HOLD_RELEASE',r.hold_id,input_now,input_now
  );
  INSERT INTO public.ledger_allocation(
    id,tenant_id,account_id,debit_entry_id,point_lot_id,quantity,created_at
  ) SELECT gen_random_uuid(),allocation.tenant_id,allocation.account_id,input_entry_id,
      allocation.point_lot_id,allocation.quantity,input_now
    FROM public.loyalty_hold_allocation allocation
    WHERE allocation.tenant_id=input_tenant_id AND allocation.hold_id=r.hold_id
    ORDER BY allocation.created_at,allocation.id;
  PERFORM public.fideleo_append_loyalty_fifo_operation(
    input_tenant_id,r.account_id,'DEBIT',input_entry_id,input_now,input_now
  );
  UPDATE public.loyalty_account SET balance=balance-r.cost_units,version=version+1,updated_at=input_now
  WHERE tenant_id=input_tenant_id AND id=r.account_id AND balance>=r.cost_units
  RETURNING * INTO account_row;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
END;
$$;

-- account -> FIFO lots -> hold -> stock -> Redemption, identical to FID-36. The effective time is
-- captured only after every lock that can delay the decision. At the exact deadline expiration wins.
CREATE FUNCTION fideleo_fulfill_redemption(
  input_tenant_id uuid,input_store_id uuid,input_staff_membership_id uuid,
  input_nonce text,input_actor_ref text,input_request_id uuid,input_entry_id uuid
)
RETURNS TABLE(redemption_id uuid,redemption_status text,expiration_command_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r public.redemption%ROWTYPE; decision_at timestamptz; expiration_id uuid;
  stock_row public.reward_store_stock%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_store_id IS NULL OR input_staff_membership_id IS NULL
    OR input_nonce IS NULL OR input_nonce !~ '^[A-Za-z0-9_-]{32}$'
    OR input_actor_ref IS NULL OR input_request_id IS NULL OR input_entry_id IS NULL
    OR input_actor_ref IS DISTINCT FROM 'staff-membership:'||input_staff_membership_id::text
  THEN RAISE EXCEPTION 'Redemption fulfillment input is invalid.' USING ERRCODE='P3701'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.staff_membership staff
    WHERE staff.tenant_id=input_tenant_id AND staff.id=input_staff_membership_id
      AND staff.status='ACTIVE' AND (
        staff.all_stores OR EXISTS (SELECT 1 FROM public.staff_store_scope scope
          WHERE scope.tenant_id=staff.tenant_id AND scope.staff_membership_id=staff.id
            AND scope.store_id=input_store_id)
      )
  ) THEN RAISE EXCEPTION 'Redemption fulfillment was not found.' USING ERRCODE='P3702'; END IF;
  SELECT * INTO r FROM public.redemption redemption
  WHERE redemption.tenant_id=input_tenant_id AND redemption.store_id=input_store_id
    AND redemption.fulfillment_nonce=input_nonce;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment was not found.' USING ERRCODE='P3702'; END IF;
  PERFORM 1 FROM public.loyalty_account account
  WHERE account.tenant_id=input_tenant_id AND account.id=r.account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
  PERFORM lot.id FROM public.point_lot lot
  WHERE lot.tenant_id=input_tenant_id AND lot.account_id=r.account_id
  ORDER BY lot.expires_at ASC NULLS LAST,lot.created_at,lot.id FOR UPDATE;
  IF r.hold_id IS NOT NULL THEN
    PERFORM 1 FROM public.loyalty_hold hold
    WHERE hold.tenant_id=input_tenant_id AND hold.id=r.hold_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
  END IF;
  SELECT * INTO stock_row FROM public.reward_store_stock stock
  WHERE stock.tenant_id=input_tenant_id AND stock.id=r.stock_id
    AND stock.store_id=input_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
  SELECT * INTO r FROM public.redemption redemption
  WHERE redemption.tenant_id=input_tenant_id AND redemption.id=r.id FOR UPDATE;
  decision_at:=date_trunc('milliseconds',clock_timestamp());
  IF r.status<>'RESERVED' THEN
    RAISE EXCEPTION 'Redemption is no longer reserved.' USING ERRCODE='P3703';
  END IF;
  IF decision_at>=r.expires_at THEN
    IF r.hold_id IS NOT NULL THEN
      UPDATE public.loyalty_hold SET status='EXPIRED',expired_at=decision_at,updated_at=decision_at
      WHERE tenant_id=input_tenant_id AND id=r.hold_id AND status='ACTIVE';
      IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
      PERFORM public.fideleo_append_loyalty_fifo_operation(
        input_tenant_id,r.account_id,'HOLD_EXPIRE',r.hold_id,decision_at,decision_at
      );
    ELSE
      expiration_id:=public.fideleo_expire_zero_redemption_locked(input_tenant_id,r.id,decision_at);
    END IF;
    IF expiration_id IS NULL THEN
      SELECT record.id INTO expiration_id FROM public.idempotency_record record
      WHERE record.tenant_id=input_tenant_id AND record.command_name='redemption.expire.v1'
        AND record.idempotency_key='redemption-expiration:'||r.id::text AND record.status='COMPLETED';
    END IF;
    IF expiration_id IS NULL THEN
      RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704';
    END IF;
    RETURN QUERY SELECT r.id,'EXPIRED'::text,expiration_id;
    RETURN;
  END IF;
  IF r.cost_units>0 THEN
    PERFORM public.fideleo_consume_redemption_hold_locked(
      input_tenant_id,r.id,input_entry_id,input_staff_membership_id,decision_at
    );
  ELSE
    UPDATE public.redemption SET status='FULFILLED',fulfilled_at=decision_at,
      fulfilled_by_staff_membership_id=input_staff_membership_id,
      updated_at=decision_at,revision=revision+1
    WHERE tenant_id=input_tenant_id AND id=r.id;
  END IF;
  UPDATE public.reward_store_stock SET
    reserved_quantity=reserved_quantity-1,
    remaining_quantity=CASE WHEN mode='BOUNDED' THEN remaining_quantity-1 ELSE NULL END,
    revision=revision+1,updated_at=decision_at
  WHERE tenant_id=input_tenant_id AND id=r.stock_id AND reserved_quantity>0
    AND (mode='UNLIMITED' OR remaining_quantity>0);
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption fulfillment projection is inconsistent.' USING ERRCODE='P3704'; END IF;
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'redemption.fulfilled','redemption',
    r.id,'success',input_request_id,decision_at,
    jsonb_build_object('storeId',r.store_id,'staffMembershipId',input_staff_membership_id,
      'costUnits',r.cost_units::text));
  RETURN QUERY SELECT r.id,'FULFILLED'::text,NULL::uuid;
END;
$$;

-- A fulfillment that loses the race to the exact deadline adopts the expiration result and emits
-- no fictitious fulfillment event.
CREATE OR REPLACE FUNCTION fideleo_complete_idempotent_replay(
  input_tenant_id uuid,input_reservation_token uuid,input_original_record_id uuid,
  input_activity_id uuid,input_completed_at timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_record public.idempotency_record%ROWTYPE;
  original_record public.idempotency_record%ROWTYPE; allowed_source boolean;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_activity_id IS NULL OR input_completed_at IS NULL
  THEN RAISE EXCEPTION 'Idempotency replay scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT * INTO current_record FROM public.idempotency_record
  WHERE tenant_id=input_tenant_id AND reservation_token=input_reservation_token
    AND status='PROCESSING' FOR UPDATE;
  SELECT * INTO original_record FROM public.idempotency_record
  WHERE tenant_id=input_tenant_id AND id=input_original_record_id
    AND status='COMPLETED' FOR SHARE;
  allowed_source := current_record.command_name IS NOT DISTINCT FROM original_record.command_name
    OR (current_record.command_name IN ('redemption.cancel.v1','redemption.fulfill.v1')
      AND original_record.command_name='redemption.expire.v1');
  IF current_record.id IS NULL OR original_record.id IS NULL OR NOT allowed_source
    OR original_record.result IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.outbox_event event
      WHERE event.tenant_id=input_tenant_id AND event.idempotency_record_id=original_record.id
        AND event.aggregate_id=input_activity_id AND (
          (event.aggregate_version=1 AND (
            (event.aggregate_type='activity' AND event.event_type='activity.accepted')
            OR (event.aggregate_type='activity-reversal' AND event.event_type='loyalty.adjusted')
            OR (event.aggregate_type='reward-grant' AND event.event_type='reward.granted')
            OR (event.aggregate_type='redemption' AND event.event_type='redemption.reserved')
          )) OR (current_record.command_name IN ('redemption.cancel.v1','redemption.fulfill.v1')
            AND original_record.command_name='redemption.expire.v1'
            AND event.aggregate_type='redemption' AND event.event_type='redemption.expired'
            AND event.aggregate_version=2)
        )
    )
  THEN RAISE EXCEPTION 'Idempotency source replay is not available.' USING ERRCODE='P3102'; END IF;
  UPDATE public.idempotency_record SET status='COMPLETED',result=original_record.result,
    updated_at=input_completed_at,completed_at=input_completed_at WHERE id=current_record.id;
  RETURN original_record.result;
END;
$$;

-- Reconciliation keeps replaying the persisted FIFO sequence. A fulfillment DEBIT is special:
-- it consumes the exact historical allocation of its released Redemption hold, including lots
-- that expired while protected, rather than recomputing generic availability.
CREATE OR REPLACE FUNCTION fideleo_reconcile_loyalty_account(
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
  redemption_hold_id uuid;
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
      ELSIF entry_record.source_key LIKE 'redemption:%' THEN
        -- FID-37 consumes the exact lots protected by the Redemption hold. Those lots may have
        -- expired while the hold was active, so a generic availability replay would be wrong.
        SELECT redemption.hold_id INTO redemption_hold_id
        FROM public.redemption redemption
        WHERE redemption.tenant_id = input_tenant_id
          AND redemption.account_id = input_account_id
          AND redemption.status = 'FULFILLED'
          AND redemption.fulfillment_ledger_entry_id = entry_record.id;
        IF NOT FOUND OR redemption_hold_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM pg_temp.fideleo_expected_hold_state hold_state
            WHERE hold_state.hold_id = redemption_hold_id
              AND hold_state.status = 'RELEASED'
          )
          OR -entry_record.quantity IS DISTINCT FROM (
            SELECT COALESCE(sum(expected.quantity), 0)::bigint
            FROM pg_temp.fideleo_expected_hold_allocation expected
            WHERE expected.hold_id = redemption_hold_id
          )
        THEN
          RAISE EXCEPTION 'Loyalty reconstruction found an invalid Redemption consumption.'
            USING ERRCODE = 'P3309';
        END IF;
        INSERT INTO pg_temp.fideleo_expected_ledger_allocation (
          debit_entry_id, point_lot_id, quantity, created_at
        )
        SELECT entry_record.id, expected.point_lot_id, expected.quantity,
          entry_record.recorded_at
        FROM pg_temp.fideleo_expected_hold_allocation expected
        WHERE expected.hold_id = redemption_hold_id
        ORDER BY expected.point_lot_id;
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


REVOKE ALL ON FUNCTION fideleo_redemption_snapshot_v2(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_list_customer_redemptions_v2(uuid,uuid,integer,timestamptz,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_consume_redemption_hold_locked(uuid,uuid,uuid,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_fulfill_redemption(uuid,uuid,uuid,text,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_redemption_snapshot_v2(uuid,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_list_customer_redemptions_v2(uuid,uuid,integer,timestamptz,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_fulfill_redemption(uuid,uuid,uuid,text,text,uuid,uuid) TO fideleo_app;
