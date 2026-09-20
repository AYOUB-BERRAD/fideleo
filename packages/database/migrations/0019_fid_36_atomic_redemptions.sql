CREATE TABLE redemption (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  account_id uuid NOT NULL,
  reward_id uuid NOT NULL,
  reward_version_id uuid NOT NULL,
  stock_id uuid NOT NULL,
  store_id uuid NOT NULL,
  grant_id uuid,
  hold_id uuid,
  intent_key uuid NOT NULL,
  unit text NOT NULL CHECK (unit IN ('POINTS', 'VISITS')),
  cost_units bigint NOT NULL CHECK (cost_units >= 0),
  status text NOT NULL CHECK (status IN ('RESERVED', 'CANCELLED', 'EXPIRED')),
  reserved_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  expired_at timestamptz,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT redemption_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT redemption_intent_key UNIQUE (tenant_id, membership_id, intent_key),
  CONSTRAINT redemption_hold_key UNIQUE (tenant_id, hold_id),
  CONSTRAINT redemption_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_account_fkey FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_reward_fkey FOREIGN KEY (tenant_id, reward_id)
    REFERENCES reward(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_version_fkey FOREIGN KEY (tenant_id, reward_version_id)
    REFERENCES reward_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_stock_fkey FOREIGN KEY (tenant_id, stock_id)
    REFERENCES reward_store_stock(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_store_fkey FOREIGN KEY (tenant_id, store_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_grant_fkey FOREIGN KEY (tenant_id, grant_id)
    REFERENCES reward_grant(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_hold_fkey FOREIGN KEY (tenant_id, hold_id)
    REFERENCES loyalty_hold(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT redemption_ttl_check CHECK (expires_at = reserved_at + interval '10 minutes'),
  CONSTRAINT redemption_hold_cost_check CHECK ((cost_units = 0) = (hold_id IS NULL)),
  CONSTRAINT redemption_lifecycle_check CHECK (
    (status = 'RESERVED' AND cancelled_at IS NULL AND expired_at IS NULL)
    OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL AND expired_at IS NULL)
    OR (status = 'EXPIRED' AND expired_at IS NOT NULL AND cancelled_at IS NULL)
  ),
  CONSTRAINT redemption_timestamps_check CHECK (
    updated_at >= created_at AND created_at = reserved_at
    AND (cancelled_at IS NULL OR cancelled_at >= reserved_at)
    AND (expired_at IS NULL OR expired_at >= expires_at)
  )
);

CREATE UNIQUE INDEX redemption_one_active_grant_idx
  ON redemption (tenant_id, grant_id) WHERE grant_id IS NOT NULL AND status = 'RESERVED';
CREATE INDEX redemption_membership_page_idx
  ON redemption (tenant_id, membership_id, reserved_at DESC, id DESC);
CREATE INDEX redemption_due_idx
  ON redemption (expires_at, tenant_id, account_id, id) WHERE status = 'RESERVED';

CREATE FUNCTION fideleo_redemption_guard()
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
  THEN RAISE EXCEPTION 'Redemption structural fields are immutable.' USING ERRCODE = 'P3608'; END IF;
  IF OLD.status <> 'RESERVED' OR NEW.status NOT IN ('CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'Redemption transition is invalid.' USING ERRCODE = 'P3608';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER redemption_guard BEFORE UPDATE OR DELETE ON redemption
FOR EACH ROW EXECUTE FUNCTION fideleo_redemption_guard();

CREATE FUNCTION fideleo_redemption_integrity()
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
          OR (NEW.status='CANCELLED' AND h.status='RELEASED')
          OR (NEW.status='EXPIRED' AND h.status='EXPIRED'))))
  THEN RAISE EXCEPTION 'Redemption relation is inconsistent.' USING ERRCODE='P3610'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER redemption_integrity AFTER INSERT OR UPDATE ON redemption
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fideleo_redemption_integrity();

CREATE FUNCTION fideleo_redemption_event_integrity()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE expected_type text; expected_version bigint;
BEGIN
  expected_type := CASE NEW.status WHEN 'RESERVED' THEN 'redemption.reserved'
    WHEN 'CANCELLED' THEN 'redemption.cancelled' ELSE 'redemption.expired' END;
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
CREATE CONSTRAINT TRIGGER redemption_event_integrity AFTER INSERT OR UPDATE ON redemption
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fideleo_redemption_event_integrity();

ALTER TABLE redemption ENABLE ROW LEVEL SECURITY;
ALTER TABLE redemption FORCE ROW LEVEL SECURITY;
CREATE POLICY redemption_business_policy ON redemption USING (
  fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id()
) WITH CHECK (
  fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id()
);
CREATE POLICY redemption_customer_select_policy ON redemption FOR SELECT USING (
  fideleo_current_customer_id() IS NOT NULL
  AND tenant_id = fideleo_current_tenant_id()
  AND EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = redemption.tenant_id
    AND m.id = redemption.membership_id AND m.customer_id = fideleo_current_customer_id()
    AND m.status = 'ACTIVE')
);
REVOKE ALL ON redemption FROM PUBLIC;
GRANT SELECT ON redemption TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON redemption FROM fideleo_app, fideleo_worker;

ALTER TABLE audit_event
  DROP CONSTRAINT audit_event_action_check,
  DROP CONSTRAINT audit_event_resource_type_check,
  ADD CONSTRAINT audit_event_action_check CHECK (action IN (
    'tenant.created', 'tenant.suspended', 'store.created', 'store.updated',
    'reward.created', 'reward.draft-created', 'reward.draft-updated',
    'reward.published', 'reward.archived', 'reward.stock-updated', 'reward.granted',
    'redemption.reserved', 'redemption.cancelled', 'redemption.expired'
  )),
  ADD CONSTRAINT audit_event_resource_type_check CHECK (
    resource_type IN ('tenant', 'store', 'reward', 'reward-stock', 'reward-grant', 'redemption')
  ),
  ADD COLUMN redemption_resource_id uuid GENERATED ALWAYS AS (
    CASE WHEN resource_type = 'redemption' THEN resource_id ELSE NULL END
  ) STORED,
  ADD CONSTRAINT audit_event_redemption_resource_fkey
    FOREIGN KEY (tenant_id, redemption_resource_id)
    REFERENCES redemption(tenant_id, id) ON DELETE RESTRICT;

CREATE FUNCTION fideleo_redemption_snapshot(input_tenant_id uuid, input_redemption_id uuid)
RETURNS TABLE (
  redemption_id uuid, tenant_id uuid, membership_id uuid, account_id uuid, reward_id uuid,
  reward_version_id uuid, stock_id uuid, store_id uuid, grant_id uuid, hold_id uuid,
  intent_key uuid, unit text, cost_units bigint, redemption_status text,
  reserved_at timestamptz, expires_at timestamptz, cancelled_at timestamptz,
  expired_at timestamptz, revision bigint, reward_name text, reward_version integer,
  description text, conditions jsonb, store_name text
)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
  SELECT r.id, r.tenant_id, r.membership_id, r.account_id, r.reward_id,
    r.reward_version_id, r.stock_id, r.store_id, r.grant_id, r.hold_id,
    r.intent_key, r.unit, r.cost_units, r.status, r.reserved_at, r.expires_at,
    r.cancelled_at, r.expired_at, r.revision, reward.name, version.version,
    version.description, version.conditions, store.name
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

CREATE FUNCTION fideleo_insert_redemption(
  input_id uuid, input_tenant_id uuid, input_customer_id uuid, input_membership_id uuid,
  input_reward_version_id uuid, input_store_id uuid, input_grant_id uuid,
  input_hold_id uuid, input_intent_key uuid, input_actor_ref text, input_request_id uuid
)
RETURNS SETOF public.redemption
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  membership_row public.membership%ROWTYPE; version_row public.reward_version%ROWTYPE;
  reward_row public.reward%ROWTYPE; account_row public.loyalty_account%ROWTYPE;
  stock_row public.reward_store_stock%ROWTYPE; grant_row public.reward_grant%ROWTYPE;
  decision_at timestamptz; hold_result record;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_id IS NULL OR input_customer_id IS NULL OR input_membership_id IS NULL
    OR input_reward_version_id IS NULL OR input_store_id IS NULL OR input_intent_key IS NULL
    OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Redemption input is invalid.' USING ERRCODE='P3601'; END IF;

  SELECT * INTO membership_row FROM public.membership WHERE tenant_id=input_tenant_id
    AND id=input_membership_id AND customer_id=input_customer_id AND status='ACTIVE' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602'; END IF;
  SELECT * INTO version_row FROM public.reward_version WHERE tenant_id=input_tenant_id
    AND id=input_reward_version_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603'; END IF;
  SELECT * INTO reward_row FROM public.reward WHERE tenant_id=input_tenant_id
    AND id=version_row.reward_id;
  IF NOT FOUND OR reward_row.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603';
  END IF;
  SELECT * INTO account_row FROM public.loyalty_account WHERE tenant_id=input_tenant_id
    AND membership_id=input_membership_id AND program_id=reward_row.program_id FOR UPDATE;
  IF NOT FOUND OR account_row.unit IS DISTINCT FROM version_row.unit THEN
    RAISE EXCEPTION 'Units are unavailable.' USING ERRCODE='P3605';
  END IF;
  -- Re-lock and re-read the catalogue snapshot after the account serialization point. Publication
  -- follows Reward -> RewardVersion too, so a concurrent publication cannot silently change the
  -- version or cost selected by this reservation.
  SELECT * INTO reward_row FROM public.reward WHERE tenant_id=input_tenant_id
    AND id=reward_row.id FOR SHARE;
  SELECT * INTO version_row FROM public.reward_version WHERE tenant_id=input_tenant_id
    AND id=input_reward_version_id AND reward_id=reward_row.id FOR SHARE;
  IF NOT FOUND OR reward_row.status <> 'ACTIVE'
    OR account_row.unit IS DISTINCT FROM version_row.unit
  THEN RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603'; END IF;
  -- API timestamps are represented with millisecond precision. Persist the authoritative start
  -- at the same precision so `now = expires_at` has exactly the boundary returned to clients.
  decision_at := date_trunc('milliseconds', clock_timestamp());
  PERFORM public.fideleo_expire_account_lots_internal(input_tenant_id, account_row.id, decision_at);
  PERFORM public.fideleo_expire_zero_cost_redemptions_internal(
    input_tenant_id, account_row.id, decision_at
  );
  SELECT * INTO account_row FROM public.loyalty_account WHERE tenant_id=input_tenant_id
    AND id=account_row.id;
  IF account_row.balance < 0 THEN
    RAISE EXCEPTION 'Loyalty debt must be cleared before reserving.' USING ERRCODE='P3304';
  END IF;

  IF input_grant_id IS NULL THEN
    IF version_row.status <> 'PUBLISHED' OR version_row.published_at > decision_at THEN
      RAISE EXCEPTION 'Reward version is unavailable.' USING ERRCODE='P3603';
    END IF;
  ELSE
    PERFORM public.fideleo_assert_reward_grant_usable(
      input_tenant_id, input_grant_id, input_membership_id, decision_at
    );
    SELECT * INTO grant_row FROM public.reward_grant WHERE tenant_id=input_tenant_id
      AND id=input_grant_id AND membership_id=input_membership_id
      AND reward_version_id=input_reward_version_id FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reward grant is not usable.' USING ERRCODE='P3604';
    END IF;
    IF EXISTS (SELECT 1 FROM public.redemption WHERE tenant_id=input_tenant_id
      AND grant_id=input_grant_id AND status='RESERVED')
    THEN RAISE EXCEPTION 'Reward grant already has an active reservation.' USING ERRCODE='P3609'; END IF;
  END IF;

  IF version_row.cost_units > 0 THEN
    SELECT * INTO hold_result FROM public.fideleo_create_loyalty_hold(
      input_tenant_id, input_hold_id, account_row.id, 'redemption:' || input_id::text,
      version_row.cost_units, decision_at + interval '10 minutes', decision_at
    );
  ELSE
    input_hold_id := NULL;
  END IF;

  PERFORM 1 FROM public.store WHERE tenant_id=input_tenant_id AND id=input_store_id
    AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward stock is unavailable.' USING ERRCODE='P3606'; END IF;
  SELECT * INTO stock_row FROM public.reward_store_stock WHERE tenant_id=input_tenant_id
    AND reward_id=reward_row.id AND store_id=input_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward stock is unavailable.' USING ERRCODE='P3606'; END IF;
  IF stock_row.mode='BOUNDED' AND stock_row.reserved_quantity >= stock_row.remaining_quantity THEN
    RAISE EXCEPTION 'Reward stock is insufficient.' USING ERRCODE='P3606';
  END IF;
  UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity+1,
    revision=revision+1, updated_at=decision_at WHERE id=stock_row.id;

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
  RETURN QUERY SELECT * FROM public.redemption WHERE tenant_id=input_tenant_id AND id=input_id;
EXCEPTION WHEN unique_violation THEN
  IF input_grant_id IS NOT NULL THEN
    RAISE EXCEPTION 'Reward grant already has an active reservation.' USING ERRCODE='P3609';
  END IF;
  RAISE;
END;
$$;

CREATE FUNCTION fideleo_cancel_redemption(
  input_tenant_id uuid, input_customer_id uuid, input_membership_id uuid,
  input_redemption_id uuid, input_actor_ref text, input_request_id uuid
)
RETURNS SETOF public.redemption
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE row public.redemption%ROWTYPE; decision_at timestamptz;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Redemption scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT r.* INTO row FROM public.redemption r JOIN public.membership m
    ON m.tenant_id=r.tenant_id AND m.id=r.membership_id
    WHERE r.tenant_id=input_tenant_id AND r.id=input_redemption_id
      AND r.membership_id=input_membership_id AND m.customer_id=input_customer_id
      AND m.status='ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602'; END IF;
  PERFORM 1 FROM public.loyalty_account WHERE tenant_id=input_tenant_id AND id=row.account_id FOR UPDATE;
  SELECT * INTO row FROM public.redemption WHERE tenant_id=input_tenant_id AND id=input_redemption_id;
  decision_at := clock_timestamp();
  IF row.status <> 'RESERVED' OR decision_at >= row.expires_at THEN
    RAISE EXCEPTION 'Redemption is not reserved.' USING ERRCODE='P3608';
  END IF;
  IF row.hold_id IS NOT NULL THEN
    UPDATE public.loyalty_hold SET status='RELEASED',released_at=decision_at,
      updated_at=decision_at WHERE tenant_id=input_tenant_id AND id=row.hold_id AND status='ACTIVE';
    PERFORM public.fideleo_append_loyalty_fifo_operation(input_tenant_id,row.account_id,
      'HOLD_RELEASE',row.hold_id,decision_at,decision_at);
  END IF;
  UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity-1,
    revision=revision+1,updated_at=decision_at
    WHERE tenant_id=input_tenant_id AND id=row.stock_id AND reserved_quantity>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption stock projection is inconsistent.' USING ERRCODE='P3610'; END IF;
  UPDATE public.redemption SET status='CANCELLED',cancelled_at=decision_at,
    updated_at=decision_at,revision=revision+1 WHERE tenant_id=input_tenant_id AND id=row.id;
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'redemption.cancelled','redemption',
    row.id,'success',input_request_id,decision_at,'{}'::jsonb);
  RETURN QUERY SELECT * FROM public.redemption WHERE tenant_id=input_tenant_id AND id=row.id;
END;
$$;

-- Any FID-33 path that expires a linked hold also releases the physical stock and terminalises
-- the Redemption. The outbox event is durable even when the dedicated poller is stopped.
CREATE FUNCTION fideleo_redemption_hold_expiration()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE r public.redemption%ROWTYPE; command_id uuid; event_id uuid; key text;
BEGIN
  IF OLD.status='ACTIVE' AND NEW.status='EXPIRED' THEN
    SELECT * INTO r FROM public.redemption WHERE tenant_id=NEW.tenant_id AND hold_id=NEW.id
      AND status='RESERVED';
    IF FOUND THEN
      UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity-1,
        revision=revision+1,updated_at=NEW.expired_at
        WHERE tenant_id=r.tenant_id AND id=r.stock_id AND reserved_quantity>0;
      IF NOT FOUND THEN RAISE EXCEPTION 'Redemption stock projection is inconsistent.' USING ERRCODE='P3610'; END IF;
      UPDATE public.redemption SET status='EXPIRED',expired_at=NEW.expired_at,
        updated_at=NEW.expired_at,revision=revision+1 WHERE id=r.id;
      INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
        outcome,request_id,occurred_at,details)
      VALUES(gen_random_uuid(),r.tenant_id,'worker:redemption-expiration','redemption.expired',
        'redemption',r.id,'success',gen_random_uuid(),NEW.expired_at,'{}'::jsonb);
      key := 'redemption-expiration:' || r.id::text;
      command_id := gen_random_uuid(); event_id := gen_random_uuid();
      INSERT INTO public.idempotency_record(id,tenant_id,command_name,idempotency_key,request_hash,
        status,reservation_token,result,created_at,updated_at,completed_at)
      VALUES(command_id,r.tenant_id,'redemption.expire.v1',key,
        encode(sha256(convert_to(key,'UTF8')),'hex'),'COMPLETED',gen_random_uuid(),
        jsonb_build_object('redemptionId',r.id),NEW.expired_at,NEW.expired_at,NEW.expired_at)
      ON CONFLICT (tenant_id,command_name,idempotency_key) DO NOTHING;
      INSERT INTO public.outbox_event(id,tenant_id,idempotency_record_id,event_type,event_version,
        aggregate_type,aggregate_id,aggregate_version,occurred_at,recorded_at,correlation_id,
        causation_id,actor_ref,payload,created_at)
      VALUES(event_id,r.tenant_id,command_id,'redemption.expired',1,'redemption',r.id,2,
        NEW.expired_at,NEW.expired_at,gen_random_uuid(),NULL,'worker:redemption-expiration',
        jsonb_build_object('redemptionId',r.id,'membershipId',r.membership_id,
          'rewardVersionId',r.reward_version_id,'storeId',r.store_id,'grantId',r.grant_id,
          'unit',r.unit,'costUnits',r.cost_units::text,'reservedAt',r.reserved_at,
          'expiresAt',r.expires_at,'status','EXPIRED'),NEW.expired_at)
      ON CONFLICT (tenant_id,aggregate_type,aggregate_id,aggregate_version,event_type) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER redemption_hold_expiration BEFORE UPDATE ON loyalty_hold
FOR EACH ROW EXECUTE FUNCTION fideleo_redemption_hold_expiration();

-- Internal only: cost-zero reservations have no hold by design, but their stock commitment must be
-- settled before a subsequent availability calculation even when the worker has been stopped.
CREATE FUNCTION fideleo_expire_zero_cost_redemptions_internal(
  input_tenant_id uuid,input_account_id uuid,input_now timestamptz
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE due public.redemption%ROWTYPE; transitioned integer:=0; command_id uuid;
  event_id uuid; key text;
BEGIN
  FOR due IN SELECT * FROM public.redemption WHERE tenant_id=input_tenant_id
    AND account_id=input_account_id AND status='RESERVED' AND hold_id IS NULL
    AND expires_at<=input_now ORDER BY expires_at,id FOR UPDATE
  LOOP
    UPDATE public.reward_store_stock SET reserved_quantity=reserved_quantity-1,
      revision=revision+1,updated_at=input_now WHERE tenant_id=due.tenant_id
      AND id=due.stock_id AND reserved_quantity>0;
    IF NOT FOUND THEN RAISE EXCEPTION 'Redemption stock projection is inconsistent.' USING ERRCODE='P3610'; END IF;
    UPDATE public.redemption SET status='EXPIRED',expired_at=input_now,updated_at=input_now,
      revision=revision+1 WHERE id=due.id;
    INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
      outcome,request_id,occurred_at,details)
    VALUES(gen_random_uuid(),due.tenant_id,'worker:redemption-expiration','redemption.expired',
      'redemption',due.id,'success',gen_random_uuid(),input_now,'{}'::jsonb);
    key:='redemption-expiration:'||due.id::text; command_id:=gen_random_uuid(); event_id:=gen_random_uuid();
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
        'expiresAt',due.expires_at,'status','EXPIRED'),input_now);
    transitioned:=transitioned+1;
  END LOOP;
  RETURN transitioned;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_release_loyalty_hold(
  input_tenant_id uuid,input_hold_id uuid,input_now timestamptz
)
RETURNS TABLE (hold_id uuid,hold_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE hold_record public.loyalty_hold%ROWTYPE; hold_account_id uuid;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN RAISE EXCEPTION 'Loyalty hold scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  IF input_now IS NULL THEN RAISE EXCEPTION 'Loyalty hold input is invalid.' USING ERRCODE='P3301'; END IF;
  SELECT account_id INTO hold_account_id FROM public.loyalty_hold
    WHERE tenant_id=input_tenant_id AND id=input_hold_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty hold was not found.' USING ERRCODE='P3302'; END IF;
  PERFORM 1 FROM public.loyalty_account WHERE tenant_id=input_tenant_id AND id=hold_account_id FOR UPDATE;
  SELECT * INTO hold_record FROM public.loyalty_hold WHERE tenant_id=input_tenant_id
    AND id=input_hold_id AND account_id=hold_account_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.redemption linked_redemption
    WHERE linked_redemption.tenant_id=input_tenant_id
      AND linked_redemption.hold_id=input_hold_id
      AND linked_redemption.status='RESERVED')
  THEN RAISE EXCEPTION 'A Redemption hold must be released through its Redemption.' USING ERRCODE='P3611'; END IF;
  IF hold_record.status <> 'ACTIVE' OR hold_record.expires_at <= input_now THEN
    RAISE EXCEPTION 'Loyalty hold is not active.' USING ERRCODE='P3306'; END IF;
  UPDATE public.loyalty_hold SET status='RELEASED',updated_at=input_now,released_at=input_now
    WHERE tenant_id=input_tenant_id AND id=input_hold_id;
  PERFORM public.fideleo_append_loyalty_fifo_operation(input_tenant_id,hold_account_id,
    'HOLD_RELEASE',input_hold_id,input_now,input_now);
  RETURN QUERY SELECT input_hold_id,'RELEASED'::text;
END;
$$;

CREATE FUNCTION fideleo_find_redemption_by_intent(
  input_tenant_id uuid,input_membership_id uuid,input_intent_key uuid
)
RETURNS TABLE (redemption_id uuid,reward_version_id uuid,store_id uuid,grant_id uuid,
  idempotency_record_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
  SELECT r.id,r.reward_version_id,r.store_id,r.grant_id,e.idempotency_record_id
  FROM public.redemption r JOIN public.outbox_event e ON e.tenant_id=r.tenant_id
    AND e.aggregate_type='redemption' AND e.aggregate_id=r.id
    AND e.event_type='redemption.reserved' AND e.aggregate_version=1
  WHERE r.tenant_id=input_tenant_id AND r.membership_id=input_membership_id
    AND public.fideleo_current_customer_id() IS NULL
    AND input_tenant_id=public.fideleo_current_tenant_id()
    AND r.intent_key=input_intent_key
$$;

CREATE FUNCTION fideleo_list_customer_redemptions(
  input_customer_id uuid,input_membership_id uuid,input_limit integer,
  input_cursor_at timestamptz,input_cursor_id uuid
)
RETURNS TABLE (
  redemption_id uuid, tenant_id uuid, membership_id uuid, account_id uuid, reward_id uuid,
  reward_version_id uuid, stock_id uuid, store_id uuid, grant_id uuid, hold_id uuid,
  intent_key uuid, unit text, cost_units bigint, redemption_status text,
  reserved_at timestamptz, expires_at timestamptz, cancelled_at timestamptz,
  expired_at timestamptz, revision bigint, reward_name text, reward_version integer,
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
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602'; END IF;
  IF scoped_tenant IS DISTINCT FROM public.fideleo_current_tenant_id() THEN
    RAISE EXCEPTION 'Redemption was not found.' USING ERRCODE='P3602';
  END IF;
  RETURN QUERY SELECT snapshot.* FROM public.redemption r
    CROSS JOIN LATERAL public.fideleo_redemption_snapshot(scoped_tenant,r.id) snapshot
    WHERE r.tenant_id=scoped_tenant AND r.membership_id=input_membership_id
      AND (input_cursor_at IS NULL OR (r.reserved_at,r.id)<(input_cursor_at,input_cursor_id))
    ORDER BY r.reserved_at DESC,r.id DESC LIMIT input_limit;
END;
$$;

CREATE FUNCTION fideleo_process_redemption_expirations(input_limit integer)
RETURNS TABLE(claimed integer,expired integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE candidate record; count_claimed integer:=0; count_expired integer:=0;
  now_at timestamptz; before_expired integer;
BEGIN
  IF input_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Expiration batch is invalid.' USING ERRCODE='P3601'; END IF;
  FOR candidate IN SELECT account.tenant_id,account.id AS account_id
    FROM public.loyalty_account account WHERE EXISTS (
      SELECT 1 FROM public.redemption r WHERE r.tenant_id=account.tenant_id
        AND r.account_id=account.id AND r.status='RESERVED' AND r.expires_at<=clock_timestamp()
    ) ORDER BY account.tenant_id,account.id FOR UPDATE SKIP LOCKED LIMIT input_limit
  LOOP
    PERFORM 1 FROM public.loyalty_account WHERE tenant_id=candidate.tenant_id
      AND id=candidate.account_id FOR UPDATE;
    now_at:=clock_timestamp(); count_claimed:=count_claimed+1;
    SELECT count(*)::integer INTO before_expired FROM public.redemption
      WHERE tenant_id=candidate.tenant_id AND account_id=candidate.account_id
        AND status='RESERVED' AND expires_at<=now_at AND hold_id IS NOT NULL;
    PERFORM public.fideleo_expire_account_lots_internal(candidate.tenant_id,candidate.account_id,now_at);
    count_expired:=count_expired+before_expired+public.fideleo_expire_zero_cost_redemptions_internal(
      candidate.tenant_id,candidate.account_id,now_at
    );
  END LOOP;
  RETURN QUERY SELECT count_claimed,count_expired;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_complete_idempotent_replay(
  input_tenant_id uuid,input_reservation_token uuid,input_original_record_id uuid,
  input_activity_id uuid,input_completed_at timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE current_record public.idempotency_record%ROWTYPE;
  original_record public.idempotency_record%ROWTYPE;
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
  IF current_record.id IS NULL OR original_record.id IS NULL
    OR current_record.command_name IS DISTINCT FROM original_record.command_name
    OR original_record.result IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.outbox_event WHERE tenant_id=input_tenant_id
        AND idempotency_record_id=original_record.id AND aggregate_id=input_activity_id
        AND aggregate_version=1 AND (
          (aggregate_type='activity' AND event_type='activity.accepted')
          OR (aggregate_type='activity-reversal' AND event_type='loyalty.adjusted')
          OR (aggregate_type='reward-grant' AND event_type='reward.granted')
          OR (aggregate_type='redemption' AND event_type='redemption.reserved')
        )
    )
  THEN RAISE EXCEPTION 'Idempotency source replay is not available.' USING ERRCODE='P3102'; END IF;
  UPDATE public.idempotency_record SET status='COMPLETED',result=original_record.result,
    updated_at=input_completed_at,completed_at=input_completed_at WHERE id=current_record.id;
  RETURN original_record.result;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_redemption_snapshot(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_redemption_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_redemption_integrity() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_redemption_event_integrity() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_redemption_hold_expiration() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_expire_zero_cost_redemptions_internal(uuid,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_insert_redemption(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_cancel_redemption(uuid,uuid,uuid,uuid,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_find_redemption_by_intent(uuid,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_list_customer_redemptions(uuid,uuid,integer,timestamptz,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_process_redemption_expirations(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_redemption_snapshot(uuid,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_insert_redemption(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_cancel_redemption(uuid,uuid,uuid,uuid,text,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_find_redemption_by_intent(uuid,uuid,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_list_customer_redemptions(uuid,uuid,integer,timestamptz,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_process_redemption_expirations(integer) TO fideleo_worker;
