-- FID-36 review fixes: effective decision time and cross-account stock settlement.

CREATE INDEX redemption_stock_due_idx
  ON redemption (tenant_id, stock_id, expires_at, account_id, id)
  WHERE status = 'RESERVED';

-- Expire due commitments for one physical Reward/Store stock without exposing another
-- Customer's reservations. Accounts are always locked before holds/lots and stock.
CREATE FUNCTION fideleo_settle_reward_stock_expirations(
  input_tenant_id uuid,
  input_customer_id uuid,
  input_membership_id uuid,
  input_reward_version_id uuid,
  input_store_id uuid,
  input_limit integer
)
RETURNS TABLE(settled integer, remaining boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  target_stock_id uuid;
  candidate record;
  settled_count integer := 0;
  due_before integer;
  due_after integer;
  decision_at timestamptz;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_limit NOT BETWEEN 1 AND 25
  THEN
    RAISE EXCEPTION 'Redemption stock settlement scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1 FROM public.membership membership
  WHERE membership.tenant_id = input_tenant_id
    AND membership.id = input_membership_id
    AND membership.customer_id = input_customer_id
    AND membership.status = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE = 'P3602';
  END IF;

  SELECT stock.id INTO target_stock_id
  FROM public.reward_version version
  JOIN public.reward_store_stock stock
    ON stock.tenant_id = version.tenant_id
   AND stock.reward_id = version.reward_id
   AND stock.store_id = input_store_id
  WHERE version.tenant_id = input_tenant_id
    AND version.id = input_reward_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reward stock is unavailable.' USING ERRCODE = 'P3606';
  END IF;

  FOR candidate IN
    SELECT due.account_id
    FROM public.redemption due
    WHERE due.tenant_id = input_tenant_id
      AND due.stock_id = target_stock_id
      AND due.status = 'RESERVED'
      AND due.expires_at <= clock_timestamp()
    GROUP BY due.account_id
    ORDER BY due.account_id
    LIMIT input_limit
  LOOP
    -- Never acquire a stock lock before the owning account. The FID-33 expiration primitive
    -- then follows account -> lots/holds -> stock and remains safe with B10 stock edits.
    PERFORM 1 FROM public.loyalty_account account
    WHERE account.tenant_id = input_tenant_id AND account.id = candidate.account_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Redemption projections are inconsistent.' USING ERRCODE = 'P3610';
    END IF;

    PERFORM lot.id FROM public.point_lot lot
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = candidate.account_id
    ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
    FOR UPDATE;

    decision_at := clock_timestamp();
    SELECT count(*)::integer INTO due_before
    FROM public.redemption due
    WHERE due.tenant_id = input_tenant_id
      AND due.stock_id = target_stock_id
      AND due.account_id = candidate.account_id
      AND due.status = 'RESERVED'
      AND due.expires_at <= decision_at;

    PERFORM public.fideleo_expire_account_lots_internal(
      input_tenant_id, candidate.account_id, decision_at
    );
    PERFORM public.fideleo_expire_zero_cost_redemptions_internal(
      input_tenant_id, candidate.account_id, decision_at
    );

    SELECT count(*)::integer INTO due_after
    FROM public.redemption due
    WHERE due.tenant_id = input_tenant_id
      AND due.stock_id = target_stock_id
      AND due.account_id = candidate.account_id
      AND due.status = 'RESERVED'
      AND due.expires_at <= decision_at;
    settled_count := settled_count + due_before - due_after;
  END LOOP;

  RETURN QUERY SELECT settled_count, EXISTS (
    SELECT 1 FROM public.redemption due
    WHERE due.tenant_id = input_tenant_id
      AND due.stock_id = target_stock_id
      AND due.status = 'RESERVED'
      AND due.expires_at <= clock_timestamp()
  );
END;
$$;

-- Called only after the caller has locked the account, every account lot in FIFO order, and the
-- selected stock. It deliberately performs no settlement and allocates against the final time.
CREATE FUNCTION fideleo_create_redemption_hold_locked(
  input_tenant_id uuid,
  input_hold_id uuid,
  input_account_id uuid,
  input_redemption_id uuid,
  input_quantity bigint,
  input_expires_at timestamptz,
  input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  account_record public.loyalty_account%ROWTYPE;
  lot_record public.point_lot%ROWTYPE;
  remaining bigint := input_quantity;
  allocated bigint;
  protected bigint;
  available_on_lot bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_hold_id IS NULL OR input_redemption_id IS NULL OR input_quantity <= 0
    OR input_now IS NULL OR input_expires_at <= input_now
  THEN RAISE EXCEPTION 'Redemption hold input is invalid.' USING ERRCODE = 'P3601'; END IF;

  SELECT * INTO account_record FROM public.loyalty_account account
  WHERE account.tenant_id = input_tenant_id AND account.id = input_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Units are unavailable.' USING ERRCODE = 'P3605'; END IF;
  IF account_record.balance < 0 THEN
    RAISE EXCEPTION 'Loyalty debt must be cleared before reserving.' USING ERRCODE = 'P3304';
  END IF;

  INSERT INTO public.loyalty_hold(
    id,tenant_id,account_id,source_key,quantity,status,expires_at,
    created_at,updated_at,released_at,expired_at
  ) VALUES (
    input_hold_id,input_tenant_id,input_account_id,
    'redemption:' || input_redemption_id::text,input_quantity,'ACTIVE',input_expires_at,
    input_now,input_now,NULL,NULL
  );

  FOR lot_record IN
    SELECT lot.* FROM public.point_lot lot
    WHERE lot.tenant_id = input_tenant_id AND lot.account_id = input_account_id
      AND (lot.expires_at IS NULL OR input_now < lot.expires_at)
    ORDER BY lot.expires_at ASC NULLS LAST, lot.created_at, lot.id
    FOR UPDATE
  LOOP
    EXIT WHEN remaining = 0;
    SELECT COALESCE(sum(allocation.quantity),0)::bigint INTO allocated
    FROM public.ledger_allocation allocation
    WHERE allocation.tenant_id = input_tenant_id AND allocation.point_lot_id = lot_record.id;
    SELECT COALESCE(sum(allocation.quantity),0)::bigint INTO protected
    FROM public.loyalty_hold_allocation allocation
    JOIN public.loyalty_hold hold
      ON hold.tenant_id = allocation.tenant_id AND hold.id = allocation.hold_id
    WHERE allocation.tenant_id = input_tenant_id
      AND allocation.point_lot_id = lot_record.id
      AND hold.status = 'ACTIVE' AND input_now < hold.expires_at;
    available_on_lot := LEAST(
      remaining,
      GREATEST(lot_record.granted_quantity - allocated - protected, 0)
    );
    IF available_on_lot > 0 THEN
      INSERT INTO public.loyalty_hold_allocation(
        id,tenant_id,account_id,hold_id,point_lot_id,quantity,created_at
      ) VALUES (
        gen_random_uuid(),input_tenant_id,input_account_id,input_hold_id,
        lot_record.id,available_on_lot,input_now
      );
      remaining := remaining - available_on_lot;
    END IF;
  END LOOP;
  IF remaining <> 0 THEN
    RAISE EXCEPTION 'Requested hold exceeds available loyalty units.' USING ERRCODE = 'P3303';
  END IF;
  PERFORM public.fideleo_append_loyalty_fifo_operation(
    input_tenant_id,input_account_id,'HOLD',input_hold_id,input_now,input_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_insert_redemption(
  input_id uuid, input_tenant_id uuid, input_customer_id uuid, input_membership_id uuid,
  input_reward_version_id uuid, input_store_id uuid, input_grant_id uuid,
  input_hold_id uuid, input_intent_key uuid, input_actor_ref text, input_request_id uuid
)
RETURNS SETOF public.redemption
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  membership_row public.membership%ROWTYPE;
  version_row public.reward_version%ROWTYPE;
  reward_row public.reward%ROWTYPE;
  account_row public.loyalty_account%ROWTYPE;
  stock_row public.reward_store_stock%ROWTYPE;
  grant_row public.reward_grant%ROWTYPE;
  prelock_at timestamptz;
  decision_at timestamptz;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_id IS NULL OR input_customer_id IS NULL OR input_membership_id IS NULL
    OR input_reward_version_id IS NULL OR input_store_id IS NULL OR input_intent_key IS NULL
    OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Redemption input is invalid.' USING ERRCODE='P3601'; END IF;

  SELECT * INTO membership_row FROM public.membership membership
  WHERE membership.tenant_id=input_tenant_id AND membership.id=input_membership_id
    AND membership.customer_id=input_customer_id AND membership.status='ACTIVE' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602'; END IF;
  SELECT * INTO version_row FROM public.reward_version version
  WHERE version.tenant_id=input_tenant_id AND version.id=input_reward_version_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603'; END IF;
  SELECT * INTO reward_row FROM public.reward reward
  WHERE reward.tenant_id=input_tenant_id AND reward.id=version_row.reward_id;
  IF NOT FOUND OR reward_row.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603';
  END IF;
  SELECT * INTO stock_row FROM public.reward_store_stock stock
  WHERE stock.tenant_id=input_tenant_id AND stock.reward_id=reward_row.id
    AND stock.store_id=input_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward stock is unavailable.' USING ERRCODE='P3606'; END IF;

  -- The account is the serialization root. Catalogue/grant locks follow it, then all lots in
  -- canonical FIFO order, and finally the selected physical stock.
  SELECT * INTO account_row FROM public.loyalty_account account
  WHERE account.tenant_id=input_tenant_id AND account.membership_id=input_membership_id
    AND account.program_id=reward_row.program_id FOR UPDATE;
  IF NOT FOUND OR account_row.unit IS DISTINCT FROM version_row.unit THEN
    RAISE EXCEPTION 'Units are unavailable.' USING ERRCODE='P3605';
  END IF;
  SELECT * INTO reward_row FROM public.reward reward
  WHERE reward.tenant_id=input_tenant_id AND reward.id=reward_row.id FOR SHARE;
  SELECT * INTO version_row FROM public.reward_version version
  WHERE version.tenant_id=input_tenant_id AND version.id=input_reward_version_id
    AND version.reward_id=reward_row.id FOR SHARE;
  IF NOT FOUND OR reward_row.status <> 'ACTIVE'
    OR account_row.unit IS DISTINCT FROM version_row.unit
  THEN RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603'; END IF;
  PERFORM 1 FROM public.store store WHERE store.tenant_id=input_tenant_id
    AND store.id=input_store_id AND store.status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward stock is unavailable.' USING ERRCODE='P3606'; END IF;
  IF input_grant_id IS NOT NULL THEN
    SELECT * INTO grant_row FROM public.reward_grant grant_record
    WHERE grant_record.tenant_id=input_tenant_id AND grant_record.id=input_grant_id
      AND grant_record.membership_id=input_membership_id
      AND grant_record.reward_version_id=input_reward_version_id FOR KEY SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reward grant is not usable.' USING ERRCODE='P3604'; END IF;
  END IF;

  -- Prelock all lots before any due hold can transition and reach its Redemption stock trigger.
  -- This preserves account -> FIFO lots -> hold/stock on every path, including cleanup.
  PERFORM lot.id FROM public.point_lot lot
  WHERE lot.tenant_id=input_tenant_id AND lot.account_id=account_row.id
  ORDER BY lot.expires_at ASC NULLS LAST,lot.created_at,lot.id FOR UPDATE;

  prelock_at := clock_timestamp();
  PERFORM public.fideleo_expire_account_lots_internal(input_tenant_id,account_row.id,prelock_at);
  PERFORM public.fideleo_expire_zero_cost_redemptions_internal(
    input_tenant_id,account_row.id,prelock_at
  );
  SELECT * INTO account_row FROM public.loyalty_account account
  WHERE account.tenant_id=input_tenant_id AND account.id=account_row.id;
  IF account_row.balance < 0 THEN
    RAISE EXCEPTION 'Loyalty debt must be cleared before reserving.' USING ERRCODE='P3304';
  END IF;

  SELECT * INTO stock_row FROM public.reward_store_stock stock
  WHERE stock.tenant_id=input_tenant_id AND stock.id=stock_row.id
    AND stock.reward_id=reward_row.id AND stock.store_id=input_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward stock is unavailable.' USING ERRCODE='P3606'; END IF;

  -- This is the single admissibility point: all locks that can delay the operation are held.
  decision_at := date_trunc('milliseconds',clock_timestamp());
  IF EXISTS (
    SELECT 1 FROM public.redemption due
    WHERE due.tenant_id=input_tenant_id AND due.stock_id=stock_row.id
      AND due.status='RESERVED' AND due.expires_at<=decision_at
  ) THEN
    RAISE EXCEPTION 'Reward stock requires expiration settlement.' USING ERRCODE='P3612';
  END IF;
  IF input_grant_id IS NULL THEN
    IF version_row.status<>'PUBLISHED' OR version_row.published_at>decision_at THEN
      RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603';
    END IF;
  ELSE
    PERFORM public.fideleo_assert_reward_grant_usable(
      input_tenant_id,input_grant_id,input_membership_id,decision_at
    );
    IF EXISTS (SELECT 1 FROM public.redemption redemption
      WHERE redemption.tenant_id=input_tenant_id AND redemption.grant_id=input_grant_id
        AND redemption.status='RESERVED')
    THEN RAISE EXCEPTION 'Reward grant already has an active reservation.' USING ERRCODE='P3609'; END IF;
  END IF;
  IF stock_row.mode='BOUNDED' AND stock_row.reserved_quantity>=stock_row.remaining_quantity THEN
    RAISE EXCEPTION 'Reward stock is insufficient.' USING ERRCODE='P3606';
  END IF;

  IF version_row.cost_units>0 THEN
    PERFORM public.fideleo_create_redemption_hold_locked(
      input_tenant_id,input_hold_id,account_row.id,input_id,version_row.cost_units,
      decision_at+interval '10 minutes',decision_at
    );
  ELSE
    input_hold_id:=NULL;
  END IF;
  UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity+1,
    revision=revision+1,updated_at=decision_at WHERE id=stock_row.id;
  INSERT INTO public.redemption(id,tenant_id,membership_id,account_id,reward_id,
    reward_version_id,stock_id,store_id,grant_id,hold_id,intent_key,unit,cost_units,status,
    reserved_at,expires_at,revision,created_at,updated_at)
  VALUES(input_id,input_tenant_id,input_membership_id,account_row.id,reward_row.id,
    version_row.id,stock_row.id,input_store_id,input_grant_id,input_hold_id,input_intent_key,
    version_row.unit,version_row.cost_units,'RESERVED',decision_at,
    decision_at+interval '10 minutes',1,decision_at,decision_at);
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'redemption.reserved','redemption',
    input_id,'success',input_request_id,decision_at,
    jsonb_build_object('membershipId',input_membership_id,'rewardVersionId',version_row.id,
      'storeId',input_store_id,'grantId',input_grant_id,'costUnits',version_row.cost_units::text));
  RETURN QUERY SELECT * FROM public.redemption redemption
    WHERE redemption.tenant_id=input_tenant_id AND redemption.id=input_id;
EXCEPTION WHEN unique_violation THEN
  IF input_grant_id IS NOT NULL THEN
    RAISE EXCEPTION 'Reward grant already has an active reservation.' USING ERRCODE='P3609';
  END IF;
  RAISE;
END;
$$;

-- Exact cost-zero transition for callers that already hold account -> selected stock. Unlike the
-- account-wide helper, it cannot acquire a second stock after the selected stock is locked.
CREATE FUNCTION fideleo_expire_zero_redemption_locked(
  input_tenant_id uuid,input_redemption_id uuid,input_now timestamptz
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  due public.redemption%ROWTYPE;
  command_id uuid;
  event_id uuid;
  key text;
BEGIN
  SELECT * INTO due FROM public.redemption redemption
  WHERE redemption.tenant_id=input_tenant_id AND redemption.id=input_redemption_id
    AND redemption.status='RESERVED' AND redemption.hold_id IS NULL
    AND redemption.cost_units=0 AND redemption.expires_at<=input_now FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Redemption projections are inconsistent.' USING ERRCODE='P3610';
  END IF;
  UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity-1,
    revision=revision+1,updated_at=input_now
  WHERE tenant_id=due.tenant_id AND id=due.stock_id AND reserved_quantity>0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Redemption stock projection is inconsistent.' USING ERRCODE='P3610';
  END IF;
  UPDATE public.redemption SET status='EXPIRED',expired_at=input_now,updated_at=input_now,
    revision=revision+1 WHERE id=due.id;
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),due.tenant_id,'worker:redemption-expiration','redemption.expired',
    'redemption',due.id,'success',gen_random_uuid(),input_now,'{}'::jsonb);
  key:='redemption-expiration:'||due.id::text;
  command_id:=gen_random_uuid();
  event_id:=gen_random_uuid();
  INSERT INTO public.idempotency_record(id,tenant_id,command_name,idempotency_key,request_hash,
    status,reservation_token,result,created_at,updated_at,completed_at)
  VALUES(command_id,due.tenant_id,'redemption.expire.v1',key,
    encode(sha256(convert_to(key,'UTF8')),'hex'),'COMPLETED',gen_random_uuid(),
    jsonb_build_object('redemptionId',due.id),input_now,input_now,input_now);
  INSERT INTO public.outbox_event(id,tenant_id,idempotency_record_id,event_type,event_version,
    aggregate_type,aggregate_id,aggregate_version,occurred_at,recorded_at,correlation_id,
    causation_id,actor_ref,payload,created_at)
  VALUES(event_id,due.tenant_id,command_id,'redemption.expired',1,'redemption',due.id,2,
    input_now,input_now,gen_random_uuid(),NULL,'worker:redemption-expiration',
    jsonb_build_object('redemptionId',due.id,'membershipId',due.membership_id,
      'rewardVersionId',due.reward_version_id,'storeId',due.store_id,'grantId',due.grant_id,
      'unit',due.unit,'costUnits',due.cost_units::text,'reservedAt',due.reserved_at,
      'expiresAt',due.expires_at,'status','EXPIRED'),input_now)
  ON CONFLICT (tenant_id,aggregate_type,aggregate_id,aggregate_version,event_type) DO NOTHING;
  RETURN command_id;
END;
$$;

-- Cancellation now locks account -> hold -> stock and evaluates time only after the final lock.
-- If the deadline passed while waiting, the canonical expiration transition wins atomically.
CREATE FUNCTION fideleo_cancel_redemption_v2(
  input_tenant_id uuid,input_customer_id uuid,input_membership_id uuid,
  input_redemption_id uuid,input_actor_ref text,input_request_id uuid
)
RETURNS TABLE(redemption_id uuid,redemption_status text,expiration_command_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  redemption_row public.redemption%ROWTYPE;
  decision_at timestamptz;
  expiration_id uuid;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Redemption scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT redemption.* INTO redemption_row FROM public.redemption redemption
  JOIN public.membership membership ON membership.tenant_id=redemption.tenant_id
    AND membership.id=redemption.membership_id
  WHERE redemption.tenant_id=input_tenant_id AND redemption.id=input_redemption_id
    AND redemption.membership_id=input_membership_id
    AND membership.customer_id=input_customer_id AND membership.status='ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602'; END IF;
  PERFORM 1 FROM public.loyalty_account account
  WHERE account.tenant_id=input_tenant_id AND account.id=redemption_row.account_id FOR UPDATE;
  SELECT * INTO redemption_row FROM public.redemption redemption
  WHERE redemption.tenant_id=input_tenant_id AND redemption.id=input_redemption_id;
  IF redemption_row.status<>'RESERVED' THEN
    RAISE EXCEPTION 'Redemption is not reserved.' USING ERRCODE='P3608';
  END IF;
  IF redemption_row.hold_id IS NOT NULL THEN
    PERFORM 1 FROM public.loyalty_hold hold
    WHERE hold.tenant_id=input_tenant_id AND hold.id=redemption_row.hold_id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.reward_store_stock stock
  WHERE stock.tenant_id=input_tenant_id AND stock.id=redemption_row.stock_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption projections are inconsistent.' USING ERRCODE='P3610'; END IF;

  decision_at:=date_trunc('milliseconds',clock_timestamp());
  IF decision_at>=redemption_row.expires_at THEN
    IF redemption_row.hold_id IS NOT NULL THEN
      UPDATE public.loyalty_hold SET status='EXPIRED',expired_at=decision_at,updated_at=decision_at
      WHERE tenant_id=input_tenant_id AND id=redemption_row.hold_id AND status='ACTIVE';
      IF NOT FOUND THEN RAISE EXCEPTION 'Redemption projections are inconsistent.' USING ERRCODE='P3610'; END IF;
      PERFORM public.fideleo_append_loyalty_fifo_operation(
        input_tenant_id,redemption_row.account_id,'HOLD_EXPIRE',redemption_row.hold_id,
        decision_at,decision_at
      );
    ELSE
      expiration_id:=public.fideleo_expire_zero_redemption_locked(
        input_tenant_id,input_redemption_id,decision_at
      );
    END IF;
    IF expiration_id IS NULL THEN
      SELECT record.id INTO expiration_id FROM public.idempotency_record record
      WHERE record.tenant_id=input_tenant_id
        AND record.command_name='redemption.expire.v1'
        AND record.idempotency_key='redemption-expiration:'||input_redemption_id::text
        AND record.status='COMPLETED';
    END IF;
    IF expiration_id IS NULL THEN
      RAISE EXCEPTION 'Redemption projections are inconsistent.' USING ERRCODE='P3610';
    END IF;
    RETURN QUERY SELECT input_redemption_id,'EXPIRED'::text,expiration_id;
    RETURN;
  END IF;

  IF redemption_row.hold_id IS NOT NULL THEN
    UPDATE public.loyalty_hold SET status='RELEASED',released_at=decision_at,updated_at=decision_at
    WHERE tenant_id=input_tenant_id AND id=redemption_row.hold_id AND status='ACTIVE';
    IF NOT FOUND THEN RAISE EXCEPTION 'Redemption projections are inconsistent.' USING ERRCODE='P3610'; END IF;
    PERFORM public.fideleo_append_loyalty_fifo_operation(
      input_tenant_id,redemption_row.account_id,'HOLD_RELEASE',redemption_row.hold_id,
      decision_at,decision_at
    );
  END IF;
  UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity-1,
    revision=revision+1,updated_at=decision_at
  WHERE tenant_id=input_tenant_id AND id=redemption_row.stock_id AND reserved_quantity>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption stock projection is inconsistent.' USING ERRCODE='P3610'; END IF;
  UPDATE public.redemption SET status='CANCELLED',cancelled_at=decision_at,
    updated_at=decision_at,revision=revision+1
  WHERE tenant_id=input_tenant_id AND id=redemption_row.id;
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'redemption.cancelled','redemption',
    redemption_row.id,'success',input_request_id,decision_at,'{}'::jsonb);
  RETURN QUERY SELECT input_redemption_id,'CANCELLED'::text,NULL::uuid;
END;
$$;

-- A cancellation that loses the race to the deadline adopts the already durable expiration
-- result. It publishes no fictitious cancellation event.
CREATE OR REPLACE FUNCTION fideleo_complete_idempotent_replay(
  input_tenant_id uuid,input_reservation_token uuid,input_original_record_id uuid,
  input_activity_id uuid,input_completed_at timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  current_record public.idempotency_record%ROWTYPE;
  original_record public.idempotency_record%ROWTYPE;
  allowed_source boolean;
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
    OR (current_record.command_name='redemption.cancel.v1'
      AND original_record.command_name='redemption.expire.v1');
  IF current_record.id IS NULL OR original_record.id IS NULL OR NOT allowed_source
    OR original_record.result IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.outbox_event event
      WHERE event.tenant_id=input_tenant_id
        AND event.idempotency_record_id=original_record.id
        AND event.aggregate_id=input_activity_id
        AND (
          (event.aggregate_version=1 AND (
            (event.aggregate_type='activity' AND event.event_type='activity.accepted')
            OR (event.aggregate_type='activity-reversal' AND event.event_type='loyalty.adjusted')
            OR (event.aggregate_type='reward-grant' AND event.event_type='reward.granted')
            OR (event.aggregate_type='redemption' AND event.event_type='redemption.reserved')
          ))
          OR (current_record.command_name='redemption.cancel.v1'
            AND original_record.command_name='redemption.expire.v1'
            AND event.aggregate_type='redemption'
            AND event.event_type='redemption.expired'
            AND event.aggregate_version=2)
        )
    )
  THEN RAISE EXCEPTION 'Idempotency source replay is not available.' USING ERRCODE='P3102'; END IF;
  UPDATE public.idempotency_record SET status='COMPLETED',result=original_record.result,
    updated_at=input_completed_at,completed_at=input_completed_at WHERE id=current_record.id;
  RETURN original_record.result;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_settle_reward_stock_expirations(uuid,uuid,uuid,uuid,uuid,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_create_redemption_hold_locked(uuid,uuid,uuid,uuid,bigint,timestamptz,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_expire_zero_redemption_locked(uuid,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_cancel_redemption_v2(uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_settle_reward_stock_expirations(uuid,uuid,uuid,uuid,uuid,integer) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_cancel_redemption_v2(uuid,uuid,uuid,uuid,text,uuid) TO fideleo_app;
