-- FID-74: server-owned, resumable merchant onboarding orchestration.

CREATE TABLE merchant_onboarding (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'DRAFT',
  current_step text NOT NULL DEFAULT 'BRAND',
  publication_step text NOT NULL DEFAULT 'NONE',
  publication_snapshot_hash text,
  version bigint NOT NULL DEFAULT 1,
  draft_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  store_id uuid,
  program_id uuid,
  program_version_id uuid,
  reward_id uuid,
  reward_version_id uuid,
  started_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  completed_at timestamptz,
  last_actor_ref text NOT NULL,
  CONSTRAINT merchant_onboarding_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT merchant_onboarding_status_check CHECK (status IN ('DRAFT', 'READY', 'COMPLETED')),
  CONSTRAINT merchant_onboarding_step_check CHECK (
    current_step IN ('BRAND', 'STORE', 'PROGRAM', 'REWARD', 'TEAM', 'REVIEW')
  ),
  CONSTRAINT merchant_onboarding_publication_step_check CHECK (
    publication_step IN ('NONE', 'PUBLICATION_RESERVED', 'PROGRAM_PUBLISHED', 'REWARD_PUBLISHED', 'COMPLETED')
  ),
  CONSTRAINT merchant_onboarding_publication_snapshot_check CHECK (
    (publication_step = 'NONE' AND publication_snapshot_hash IS NULL)
    OR (publication_step <> 'NONE' AND publication_snapshot_hash ~ '^[0-9a-f]{64}$')
  ),
  CONSTRAINT merchant_onboarding_version_check CHECK (version >= 1),
  CONSTRAINT merchant_onboarding_payload_check CHECK (
    jsonb_typeof(draft_payload) = 'object' AND pg_column_size(draft_payload) <= 32768
  ),
  CONSTRAINT merchant_onboarding_actor_check CHECK (
    char_length(last_actor_ref) BETWEEN 1 AND 300
    AND last_actor_ref = btrim(last_actor_ref)
    AND last_actor_ref !~ '[[:cntrl:]]'
  ),
  CONSTRAINT merchant_onboarding_timestamps_check CHECK (
    updated_at >= started_at
    AND ((status = 'COMPLETED' AND completed_at IS NOT NULL AND completed_at >= started_at)
      OR (status <> 'COMPLETED' AND completed_at IS NULL))
  ),
  CONSTRAINT merchant_onboarding_lifecycle_check CHECK (
    (publication_step = 'NONE' AND status = 'DRAFT')
    OR (publication_step IN ('PUBLICATION_RESERVED','PROGRAM_PUBLISHED','REWARD_PUBLISHED') AND status = 'READY')
    OR (publication_step = 'COMPLETED' AND status = 'COMPLETED')
  )
);

CREATE UNIQUE INDEX merchant_onboarding_one_active_per_tenant_idx
  ON merchant_onboarding (tenant_id) WHERE status <> 'COMPLETED';
CREATE INDEX merchant_onboarding_activation_idx
  ON merchant_onboarding (status, current_step, updated_at, tenant_id);

ALTER TABLE merchant_onboarding ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_onboarding FORCE ROW LEVEL SECURITY;
CREATE POLICY merchant_onboarding_tenant_policy ON merchant_onboarding
  USING (tenant_id = fideleo_current_tenant_id())
  WITH CHECK (tenant_id = fideleo_current_tenant_id());

-- Every ordinary Business mutation of a resource used by an onboarding publication
-- takes the same transaction-scoped lock as publication reservation. This closes the
-- gap between the last readiness read and the irreversible Program/Reward publishes.
CREATE FUNCTION fideleo_assert_onboarding_resource_mutable(
  input_tenant_id uuid,
  input_resource_kind text,
  input_resource_id uuid,
  input_related_resource_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF (session_user='fideleo_app' AND input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id())
    OR input_resource_id IS NULL
    OR input_resource_kind NOT IN ('PROGRAM_VERSION','REWARD_VERSION','REWARD_STOCK','STORE')
    OR (input_resource_kind = 'REWARD_STOCK' AND input_related_resource_id IS NULL)
  THEN
    RAISE EXCEPTION 'Onboarding resource guard input is invalid.' USING ERRCODE='P7401';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array(input_tenant_id,input_resource_kind,input_resource_id,input_related_resource_id)::text,
    0
  ));

  IF EXISTS (
    SELECT 1
    FROM public.merchant_onboarding onboarding
    WHERE onboarding.tenant_id=input_tenant_id
      AND onboarding.publication_step<>'NONE'
      AND onboarding.status<>'COMPLETED'
      AND CASE input_resource_kind
        WHEN 'PROGRAM_VERSION' THEN onboarding.program_version_id=input_resource_id
        WHEN 'REWARD_VERSION' THEN onboarding.reward_version_id=input_resource_id
        WHEN 'REWARD_STOCK' THEN onboarding.reward_id=input_resource_id
          AND onboarding.store_id=input_related_resource_id
        WHEN 'STORE' THEN onboarding.store_id=input_resource_id
        ELSE false
      END
  ) THEN
    RAISE EXCEPTION 'Onboarding publication is in progress.' USING ERRCODE='P7408';
  END IF;
END;
$$;

CREATE FUNCTION fideleo_onboarding_program_version_freeze_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  -- Publishing the exact frozen DRAFT is the saga's intended irreversible step.
  IF TG_OP='UPDATE' AND OLD.status='DRAFT' AND NEW.status='PUBLISHED'
    AND NEW.mode IS NOT DISTINCT FROM OLD.mode
    AND NEW.timezone IS NOT DISTINCT FROM OLD.timezone
    AND NEW.effective_from IS NOT DISTINCT FROM OLD.effective_from
    AND NEW.expires_after_days IS NOT DISTINCT FROM OLD.expires_after_days
  THEN RETURN NEW; END IF;
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    COALESCE(NEW.tenant_id,OLD.tenant_id),'PROGRAM_VERSION',COALESCE(NEW.id,OLD.id),NULL);
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER onboarding_program_version_freeze_guard
BEFORE UPDATE OR DELETE ON program_version
FOR EACH ROW EXECUTE FUNCTION fideleo_onboarding_program_version_freeze_guard();

CREATE FUNCTION fideleo_onboarding_program_rule_freeze_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    COALESCE(NEW.tenant_id,OLD.tenant_id),'PROGRAM_VERSION',
    COALESCE(NEW.program_version_id,OLD.program_version_id),NULL);
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER onboarding_program_rule_freeze_guard
BEFORE INSERT OR UPDATE OR DELETE ON earning_rule
FOR EACH ROW EXECUTE FUNCTION fideleo_onboarding_program_rule_freeze_guard();

CREATE FUNCTION fideleo_onboarding_store_freeze_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    COALESCE(NEW.tenant_id,OLD.tenant_id),'STORE',COALESCE(NEW.id,OLD.id),NULL);
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER onboarding_store_freeze_guard
BEFORE UPDATE OR DELETE ON store
FOR EACH ROW EXECUTE FUNCTION fideleo_onboarding_store_freeze_guard();

-- Keep the FID-34 implementations intact behind narrow guarded wrappers. The
-- unguarded implementations are no longer executable by the runtime role.
ALTER FUNCTION fideleo_update_reward_draft(
  uuid,uuid,uuid,bigint,text,bigint,jsonb,text,uuid,timestamptz
) RENAME TO fideleo_update_reward_draft_without_onboarding_guard;
REVOKE ALL ON FUNCTION fideleo_update_reward_draft_without_onboarding_guard(
  uuid,uuid,uuid,bigint,text,bigint,jsonb,text,uuid,timestamptz
) FROM PUBLIC, fideleo_app;

CREATE FUNCTION fideleo_update_reward_draft(
  input_tenant_id uuid, input_reward_id uuid, input_version_id uuid,
  input_expected_revision bigint, input_description text, input_cost_units bigint,
  input_conditions jsonb, input_actor_ref text, input_request_id uuid, input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    input_tenant_id,'REWARD_VERSION',input_version_id,NULL);
  PERFORM public.fideleo_update_reward_draft_without_onboarding_guard(
    input_tenant_id,input_reward_id,input_version_id,input_expected_revision,
    input_description,input_cost_units,input_conditions,input_actor_ref,input_request_id,input_now);
END;
$$;

ALTER FUNCTION fideleo_update_reward_stock(
  uuid,uuid,uuid,uuid,bigint,text,bigint,text,uuid,text,timestamptz
) RENAME TO fideleo_update_reward_stock_without_onboarding_guard;
REVOKE ALL ON FUNCTION fideleo_update_reward_stock_without_onboarding_guard(
  uuid,uuid,uuid,uuid,bigint,text,bigint,text,uuid,text,timestamptz
) FROM PUBLIC, fideleo_app;

CREATE FUNCTION fideleo_update_reward_stock(
  input_tenant_id uuid, input_stock_id uuid, input_reward_id uuid, input_store_id uuid,
  input_expected_revision bigint, input_mode text, input_remaining_quantity bigint,
  input_actor_ref text, input_request_id uuid, input_reason text, input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    input_tenant_id,'REWARD_STOCK',input_reward_id,input_store_id);
  PERFORM public.fideleo_update_reward_stock_without_onboarding_guard(
    input_tenant_id,input_stock_id,input_reward_id,input_store_id,input_expected_revision,
    input_mode,input_remaining_quantity,input_actor_ref,input_request_id,input_reason,input_now);
END;
$$;

CREATE FUNCTION fideleo_get_or_create_merchant_onboarding(
  input_tenant_id uuid,
  input_onboarding_id uuid,
  input_actor_ref text,
  input_request_id uuid,
  input_now timestamptz
)
RETURNS SETOF merchant_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE current_id uuid; tenant_brand jsonb;
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_onboarding_id IS NULL OR input_request_id IS NULL OR input_now IS NULL
    OR input_actor_ref IS NULL OR char_length(input_actor_ref) NOT BETWEEN 1 AND 300
    OR input_actor_ref <> btrim(input_actor_ref) OR input_actor_ref ~ '[[:cntrl:]]'
  THEN RAISE EXCEPTION 'Onboarding scope is invalid.' USING ERRCODE = 'P7401'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(input_tenant_id::text || ':merchant-onboarding', 0));
  SELECT brand_config INTO tenant_brand
  FROM public.tenant WHERE id = input_tenant_id AND status = 'ACTIVE' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tenant is not operational.' USING ERRCODE = 'P7405'; END IF;

  SELECT id INTO current_id FROM public.merchant_onboarding
  WHERE tenant_id = input_tenant_id
  ORDER BY (status <> 'COMPLETED') DESC, started_at DESC, id DESC LIMIT 1 FOR UPDATE;

  IF current_id IS NULL THEN
    INSERT INTO public.merchant_onboarding (
      id, tenant_id, status, current_step, publication_step, version, draft_payload,
      started_at, updated_at, last_actor_ref
    ) VALUES (
      input_onboarding_id, input_tenant_id, 'DRAFT', 'BRAND', 'NONE', 1,
      jsonb_build_object('brand', tenant_brand),
      input_now, input_now, input_actor_ref
    );
    INSERT INTO public.audit_event (
      id, tenant_id, actor_ref, action, resource_type, resource_id,
      outcome, request_id, occurred_at, details
    ) VALUES (
      gen_random_uuid(), input_tenant_id, input_actor_ref, 'onboarding.started',
      'merchant-onboarding', input_onboarding_id, 'success', input_request_id, input_now,
      jsonb_build_object('currentStep', 'BRAND')
    );
    current_id := input_onboarding_id;
  END IF;

  RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id = input_tenant_id AND id = current_id;
END;
$$;

CREATE FUNCTION fideleo_get_merchant_onboarding(input_tenant_id uuid, input_onboarding_id uuid DEFAULT NULL)
RETURNS SETOF merchant_onboarding
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
  SELECT onboarding.* FROM public.merchant_onboarding onboarding
  WHERE public.fideleo_current_tenant_id() = input_tenant_id
    AND onboarding.tenant_id = input_tenant_id
    AND (input_onboarding_id IS NULL OR onboarding.id = input_onboarding_id)
  ORDER BY (onboarding.status <> 'COMPLETED') DESC, onboarding.started_at DESC, onboarding.id DESC
  LIMIT 1
$$;

CREATE FUNCTION fideleo_update_merchant_onboarding(
  input_tenant_id uuid,
  input_onboarding_id uuid,
  input_expected_version bigint,
  input_current_step text,
  input_draft_payload jsonb,
  input_actor_ref text,
  input_now timestamptz
)
RETURNS SETOF merchant_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_expected_version < 1 OR input_current_step NOT IN ('BRAND','STORE','PROGRAM','REWARD','TEAM','REVIEW')
    OR jsonb_typeof(input_draft_payload) <> 'object' OR pg_column_size(input_draft_payload) > 32768
  THEN RAISE EXCEPTION 'Onboarding update is invalid.' USING ERRCODE = 'P7401'; END IF;

  UPDATE public.merchant_onboarding SET current_step = input_current_step,
    draft_payload = input_draft_payload, version = version + 1,
    updated_at = input_now, last_actor_ref = input_actor_ref
  WHERE tenant_id = input_tenant_id AND id = input_onboarding_id
    AND publication_step = 'NONE' AND version = input_expected_version;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id AND publication_step<>'NONE' AND status<>'COMPLETED')
    THEN RAISE EXCEPTION 'Onboarding publication is in progress.' USING ERRCODE='P7408'; END IF;
    IF EXISTS (SELECT 1 FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id AND status='COMPLETED')
    THEN RAISE EXCEPTION 'Onboarding is completed.' USING ERRCODE='P7403'; END IF;
    IF EXISTS (SELECT 1 FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id)
    THEN RAISE EXCEPTION 'Onboarding version conflict.' USING ERRCODE='P7402'; END IF;
    RAISE EXCEPTION 'Onboarding not found.' USING ERRCODE='P7404';
  END IF;
  RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
END;
$$;

CREATE FUNCTION fideleo_link_merchant_onboarding_resource(
  input_tenant_id uuid,
  input_onboarding_id uuid,
  input_expected_version bigint,
  input_kind text,
  input_store_id uuid,
  input_program_id uuid,
  input_program_version_id uuid,
  input_reward_id uuid,
  input_reward_version_id uuid,
  input_actor_ref text,
  input_request_id uuid,
  input_now timestamptz
)
RETURNS SETOF merchant_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE current public.merchant_onboarding%ROWTYPE;
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_kind NOT IN ('STORE','PROGRAM','REWARD')
  THEN RAISE EXCEPTION 'Onboarding resource link is invalid.' USING ERRCODE='P7401'; END IF;
  SELECT * INTO current FROM public.merchant_onboarding
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onboarding not found.' USING ERRCODE='P7404'; END IF;
  IF current.status='COMPLETED' THEN RAISE EXCEPTION 'Onboarding is completed.' USING ERRCODE='P7403'; END IF;
  IF current.publication_step<>'NONE'
  THEN RAISE EXCEPTION 'Onboarding publication is in progress.' USING ERRCODE='P7408'; END IF;

  IF (input_kind='STORE' AND current.store_id IS NOT NULL AND current.store_id IS DISTINCT FROM input_store_id)
    OR (input_kind='PROGRAM' AND ((current.program_id IS NOT NULL AND current.program_id IS DISTINCT FROM input_program_id)
      OR (current.program_version_id IS NOT NULL AND current.program_version_id IS DISTINCT FROM input_program_version_id)))
    OR (input_kind='REWARD' AND ((current.reward_id IS NOT NULL AND current.reward_id IS DISTINCT FROM input_reward_id)
      OR (current.reward_version_id IS NOT NULL AND current.reward_version_id IS DISTINCT FROM input_reward_version_id)))
  THEN RAISE EXCEPTION 'Onboarding resource conflict.' USING ERRCODE='P7406'; END IF;

  IF (input_kind='STORE' AND current.store_id=input_store_id)
    OR (input_kind='PROGRAM' AND current.program_id=input_program_id AND current.program_version_id=input_program_version_id)
    OR (input_kind='REWARD' AND current.reward_id=input_reward_id AND current.reward_version_id=input_reward_version_id)
  THEN RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id; RETURN; END IF;

  IF current.version <> input_expected_version THEN RAISE EXCEPTION 'Onboarding version conflict.' USING ERRCODE='P7402'; END IF;
  IF (input_kind='STORE' AND input_store_id IS NULL)
    OR (input_kind='PROGRAM' AND (input_program_id IS NULL OR input_program_version_id IS NULL))
    OR (input_kind='REWARD' AND (input_reward_id IS NULL OR input_reward_version_id IS NULL))
  THEN RAISE EXCEPTION 'Onboarding resource link is invalid.' USING ERRCODE='P7401'; END IF;

  UPDATE public.merchant_onboarding SET
    store_id=CASE WHEN input_kind='STORE' THEN input_store_id ELSE store_id END,
    program_id=CASE WHEN input_kind='PROGRAM' THEN input_program_id ELSE program_id END,
    program_version_id=CASE WHEN input_kind='PROGRAM' THEN input_program_version_id ELSE program_version_id END,
    reward_id=CASE WHEN input_kind='REWARD' THEN input_reward_id ELSE reward_id END,
    reward_version_id=CASE WHEN input_kind='REWARD' THEN input_reward_version_id ELSE reward_version_id END,
    version=version+1, updated_at=input_now, last_actor_ref=input_actor_ref
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;

  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'onboarding.resource-linked',
    'merchant-onboarding',input_onboarding_id,'success',input_request_id,input_now,
    jsonb_build_object('kind',input_kind));
  RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
END;
$$;

CREATE FUNCTION fideleo_reserve_merchant_onboarding_publication(
  input_tenant_id uuid,
  input_onboarding_id uuid,
  input_expected_version bigint,
  input_snapshot_hash text,
  input_actor_ref text,
  input_request_id uuid,
  input_now timestamptz
)
RETURNS SETOF merchant_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE current public.merchant_onboarding%ROWTYPE;
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_expected_version < 1 OR input_snapshot_hash !~ '^[0-9a-f]{64}$'
    OR input_request_id IS NULL OR input_now IS NULL
  THEN RAISE EXCEPTION 'Onboarding publication reservation is invalid.' USING ERRCODE='P7401'; END IF;

  SELECT * INTO current FROM public.merchant_onboarding
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onboarding not found.' USING ERRCODE='P7404'; END IF;
  IF current.status='COMPLETED' THEN RAISE EXCEPTION 'Onboarding is completed.' USING ERRCODE='P7403'; END IF;
  IF current.version<>input_expected_version
  THEN RAISE EXCEPTION 'Onboarding version conflict.' USING ERRCODE='P7402'; END IF;
  IF current.publication_step<>'NONE'
  THEN RAISE EXCEPTION 'Onboarding publication is in progress.' USING ERRCODE='P7408'; END IF;
  IF current.store_id IS NULL OR current.program_id IS NULL OR current.program_version_id IS NULL
    OR current.reward_id IS NULL OR current.reward_version_id IS NULL
  THEN RAISE EXCEPTION 'Onboarding resources are incomplete.' USING ERRCODE='P7406'; END IF;

  -- Lock in the same order as ordinary resource mutations, then re-lock and re-read
  -- the onboarding. A mutation that won first is observed below; one that lost waits
  -- and then sees PUBLICATION_RESERVED through the guard.
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    input_tenant_id,'PROGRAM_VERSION',current.program_version_id,NULL);
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    input_tenant_id,'REWARD_VERSION',current.reward_version_id,NULL);
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    input_tenant_id,'REWARD_STOCK',current.reward_id,current.store_id);
  PERFORM public.fideleo_assert_onboarding_resource_mutable(
    input_tenant_id,'STORE',current.store_id,NULL);

  SELECT * INTO current FROM public.merchant_onboarding
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id FOR UPDATE;
  IF current.version<>input_expected_version
  THEN RAISE EXCEPTION 'Onboarding version conflict.' USING ERRCODE='P7402'; END IF;
  IF current.publication_step<>'NONE'
  THEN RAISE EXCEPTION 'Onboarding publication is in progress.' USING ERRCODE='P7408'; END IF;

  -- Revalidate the real resources while all mutation locks are held. This makes the
  -- update-wins side of a reserve/update race fail before any irreversible publish.
  IF NOT EXISTS (
    SELECT 1 FROM public.store store
    WHERE store.tenant_id=input_tenant_id AND store.id=current.store_id AND store.status='ACTIVE'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.loyalty_program program
    JOIN public.program_version version
      ON version.tenant_id=program.tenant_id AND version.program_id=program.id
    WHERE program.tenant_id=input_tenant_id AND program.id=current.program_id
      AND program.status='ACTIVE' AND version.id=current.program_version_id
      AND version.status IN ('DRAFT','PUBLISHED')
      AND version.mode=current.draft_payload #>> '{program,mode}'
      AND version.timezone=current.draft_payload #>> '{program,timezone}'
      AND (
        SELECT count(*)=1 AND bool_and(
          rule.priority=1 AND rule.trigger='QUALIFYING_ACTIVITY'
          AND rule.config=CASE current.draft_payload #>> '{program,mode}'
            WHEN 'POINTS' THEN jsonb_build_object(
              'type','FIXED_POINTS',
              'units',(current.draft_payload #>> '{program,pointsPerActivity}')::integer
            )
            ELSE jsonb_build_object('type','FIXED_VISIT')
          END
        )
        FROM public.earning_rule rule
        WHERE rule.tenant_id=input_tenant_id AND rule.program_version_id=version.id
      )
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.reward reward
    JOIN public.reward_version version
      ON version.tenant_id=reward.tenant_id AND version.reward_id=reward.id
    JOIN public.reward_store_stock stock
      ON stock.tenant_id=reward.tenant_id AND stock.reward_id=reward.id
      AND stock.store_id=current.store_id
    WHERE reward.tenant_id=input_tenant_id AND reward.id=current.reward_id
      AND reward.program_id=current.program_id AND reward.status='ACTIVE'
      AND reward.name=current.draft_payload #>> '{reward,name}'
      AND version.id=current.reward_version_id AND version.status IN ('DRAFT','PUBLISHED')
      AND version.unit=current.draft_payload #>> '{program,mode}'
      AND version.description=current.draft_payload #>> '{reward,description}'
      AND version.cost_units=(current.draft_payload #>> '{reward,costUnits}')::bigint
      AND version.conditions=current.draft_payload #> '{reward,conditions}'
      AND stock.mode=current.draft_payload #>> '{reward,stock,mode}'
      AND stock.remaining_quantity IS NOT DISTINCT FROM CASE
        WHEN current.draft_payload #>> '{reward,stock,mode}'='BOUNDED'
        THEN (current.draft_payload #>> '{reward,stock,quantity}')::bigint
        ELSE NULL
      END
  ) THEN
    RAISE EXCEPTION 'Onboarding resources differ from the draft.' USING ERRCODE='P7407';
  END IF;

  UPDATE public.merchant_onboarding SET publication_step='PUBLICATION_RESERVED', status='READY',
    publication_snapshot_hash=input_snapshot_hash, current_step='REVIEW', version=version+1,
    updated_at=input_now, last_actor_ref=input_actor_ref
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'onboarding.publication-requested',
    'merchant-onboarding',input_onboarding_id,'success',input_request_id,input_now,
    jsonb_build_object('snapshotHash',input_snapshot_hash));
  RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
END;
$$;

CREATE FUNCTION fideleo_advance_merchant_onboarding_publication(
  input_tenant_id uuid,
  input_onboarding_id uuid,
  input_expected_version bigint,
  input_from text,
  input_to text,
  input_actor_ref text,
  input_request_id uuid,
  input_now timestamptz
)
RETURNS SETOF merchant_onboarding
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE current public.merchant_onboarding%ROWTYPE;
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_from NOT IN ('PUBLICATION_RESERVED','PROGRAM_PUBLISHED','REWARD_PUBLISHED')
    OR input_to NOT IN ('PROGRAM_PUBLISHED','REWARD_PUBLISHED','COMPLETED')
    OR (input_from='PUBLICATION_RESERVED' AND input_to<>'PROGRAM_PUBLISHED')
    OR (input_from='PROGRAM_PUBLISHED' AND input_to<>'REWARD_PUBLISHED')
    OR (input_from='REWARD_PUBLISHED' AND input_to<>'COMPLETED')
  THEN RAISE EXCEPTION 'Onboarding publication transition is invalid.' USING ERRCODE='P7401'; END IF;
  SELECT * INTO current FROM public.merchant_onboarding
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onboarding not found.' USING ERRCODE='P7404'; END IF;
  IF current.publication_step=input_to OR current.publication_step='COMPLETED' THEN
    RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id; RETURN;
  END IF;
  IF current.version<>input_expected_version OR current.publication_step<>input_from
  THEN RAISE EXCEPTION 'Onboarding publication conflict.' USING ERRCODE='P7407'; END IF;

  UPDATE public.merchant_onboarding SET publication_step=input_to,
    status=CASE WHEN input_to='COMPLETED' THEN 'COMPLETED' ELSE 'READY' END,
    current_step='REVIEW', version=version+1, updated_at=input_now,
    completed_at=CASE WHEN input_to='COMPLETED' THEN input_now ELSE NULL END,
    last_actor_ref=input_actor_ref
  WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
  IF input_to='COMPLETED' THEN
    INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
      outcome,request_id,occurred_at,details)
    VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'onboarding.completed',
      'merchant-onboarding',input_onboarding_id,'success',input_request_id,input_now,
      jsonb_build_object('from',input_from,'to',input_to));
  END IF;
  RETURN QUERY SELECT * FROM public.merchant_onboarding WHERE tenant_id=input_tenant_id AND id=input_onboarding_id;
END;
$$;

-- FID-34 normally anchors a new Reward to an already published program. The onboarding
-- boundary needs a real RewardVersion DRAFT before the explicit final publication, so this
-- narrow function validates the exact linked ProgramVersion DRAFT instead of weakening the
-- general reward creation function.
CREATE FUNCTION fideleo_create_onboarding_reward(
  input_tenant_id uuid, input_reward_id uuid, input_version_id uuid,
  input_program_id uuid, input_program_version_id uuid, input_name text, input_unit text,
  input_description text, input_cost_units bigint, input_conditions jsonb,
  input_actor_ref text, input_request_id uuid, input_now timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  draft_mode text;
  current_reward public.reward%ROWTYPE;
  current_version public.reward_version%ROWTYPE;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id)
  THEN RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  IF input_now IS NULL OR input_cost_units < 0 OR input_unit NOT IN ('POINTS','VISITS')
    OR NOT public.fideleo_reward_conditions_valid(input_conditions)
  THEN RAISE EXCEPTION 'Reward input is invalid.' USING ERRCODE='P3401'; END IF;
  SELECT version.mode INTO draft_mode
  FROM public.program_version version
  JOIN public.loyalty_program program ON program.tenant_id=version.tenant_id AND program.id=version.program_id
  WHERE version.tenant_id=input_tenant_id AND version.program_id=input_program_id
    AND version.id=input_program_version_id AND version.status='DRAFT' AND program.status='ACTIVE'
  FOR KEY SHARE OF version,program;
  IF NOT FOUND THEN RAISE EXCEPTION 'Program draft was not found.' USING ERRCODE='P3402'; END IF;
  IF draft_mode<>input_unit THEN RAISE EXCEPTION 'Reward unit differs from its program.' USING ERRCODE='P3405'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    jsonb_build_array(input_tenant_id,input_reward_id,input_version_id)::text, 0));
  SELECT * INTO current_reward FROM public.reward
  WHERE tenant_id=input_tenant_id AND id=input_reward_id FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO current_version FROM public.reward_version
    WHERE tenant_id=input_tenant_id AND reward_id=input_reward_id AND id=input_version_id FOR UPDATE;
    IF NOT FOUND OR current_reward.program_id IS DISTINCT FROM input_program_id
      OR current_reward.name IS DISTINCT FROM btrim(input_name) OR current_reward.status<>'ACTIVE'
      OR current_version.version<>1 OR current_version.unit IS DISTINCT FROM input_unit
      OR current_version.status<>'DRAFT'
      OR current_version.description IS DISTINCT FROM btrim(input_description)
      OR current_version.cost_units IS DISTINCT FROM input_cost_units
      OR current_version.conditions IS DISTINCT FROM input_conditions
    THEN RAISE EXCEPTION 'Onboarding reward conflicts with its reserved identity.' USING ERRCODE='P7406'; END IF;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.reward_version WHERE id=input_version_id)
  THEN RAISE EXCEPTION 'Onboarding reward version identity conflicts.' USING ERRCODE='P7406'; END IF;

  INSERT INTO public.reward(id,tenant_id,program_id,name,status,created_at,updated_at)
  VALUES(input_reward_id,input_tenant_id,input_program_id,btrim(input_name),'ACTIVE',input_now,input_now);
  INSERT INTO public.reward_version(id,tenant_id,reward_id,version,unit,status,description,cost_units,
    conditions,valid_from,created_at,updated_at)
  VALUES(input_version_id,input_tenant_id,input_reward_id,1,input_unit,'DRAFT',btrim(input_description),
    input_cost_units,input_conditions,input_now,input_now,input_now);
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
    outcome,request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'reward.created','reward',input_reward_id,
    'success',input_request_id,input_now,jsonb_build_object('programId',input_program_id,
      'programVersionId',input_program_version_id,'versionId',input_version_id,'source','ONBOARDING'));
END;
$$;

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK(action IN(
  'tenant.created','tenant.suspended','store.created','store.updated','reward.created','reward.draft-created',
  'reward.draft-updated','reward.published','reward.archived','reward.stock-updated','reward.granted',
  'redemption.reserved','redemption.cancelled','redemption.expired','redemption.fulfilled',
  'pos.store-mapping-upserted','pos.member-mapping-upserted','onboarding.started',
  'onboarding.resource-linked','onboarding.publication-requested','onboarding.completed'));
ALTER TABLE audit_event DROP CONSTRAINT audit_event_resource_type_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_resource_type_check CHECK(resource_type IN(
  'tenant','store','reward','reward-version','reward-stock','reward-grant','redemption',
  'pos-store-mapping','pos-member-mapping','merchant-onboarding'));

REVOKE ALL ON merchant_onboarding FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_assert_onboarding_resource_mutable(uuid,text,uuid,uuid),
  fideleo_onboarding_program_version_freeze_guard(),
  fideleo_onboarding_program_rule_freeze_guard(),
  fideleo_onboarding_store_freeze_guard(),
  fideleo_update_reward_draft(uuid,uuid,uuid,bigint,text,bigint,jsonb,text,uuid,timestamptz),
  fideleo_update_reward_stock(uuid,uuid,uuid,uuid,bigint,text,bigint,text,uuid,text,timestamptz),
  fideleo_get_or_create_merchant_onboarding(uuid,uuid,text,uuid,timestamptz),
  fideleo_get_merchant_onboarding(uuid,uuid),
  fideleo_update_merchant_onboarding(uuid,uuid,bigint,text,jsonb,text,timestamptz),
  fideleo_link_merchant_onboarding_resource(uuid,uuid,bigint,text,uuid,uuid,uuid,uuid,uuid,text,uuid,timestamptz),
  fideleo_reserve_merchant_onboarding_publication(uuid,uuid,bigint,text,text,uuid,timestamptz),
  fideleo_advance_merchant_onboarding_publication(uuid,uuid,bigint,text,text,text,uuid,timestamptz)
  ,fideleo_create_onboarding_reward(uuid,uuid,uuid,uuid,uuid,text,text,text,bigint,jsonb,text,uuid,timestamptz)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_assert_onboarding_resource_mutable(uuid,text,uuid,uuid),
  fideleo_update_reward_draft(uuid,uuid,uuid,bigint,text,bigint,jsonb,text,uuid,timestamptz),
  fideleo_update_reward_stock(uuid,uuid,uuid,uuid,bigint,text,bigint,text,uuid,text,timestamptz),
  fideleo_get_or_create_merchant_onboarding(uuid,uuid,text,uuid,timestamptz),
  fideleo_get_merchant_onboarding(uuid,uuid),
  fideleo_update_merchant_onboarding(uuid,uuid,bigint,text,jsonb,text,timestamptz),
  fideleo_link_merchant_onboarding_resource(uuid,uuid,bigint,text,uuid,uuid,uuid,uuid,uuid,text,uuid,timestamptz),
  fideleo_reserve_merchant_onboarding_publication(uuid,uuid,bigint,text,text,uuid,timestamptz),
  fideleo_advance_merchant_onboarding_publication(uuid,uuid,bigint,text,text,text,uuid,timestamptz)
  ,fideleo_create_onboarding_reward(uuid,uuid,uuid,uuid,uuid,text,text,text,bigint,jsonb,text,uuid,timestamptz)
  TO fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
