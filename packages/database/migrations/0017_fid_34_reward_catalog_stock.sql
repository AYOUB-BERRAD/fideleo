CREATE FUNCTION fideleo_reward_conditions_valid(input_conditions jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT CASE input_conditions ->> 'kind'
    WHEN 'ALWAYS' THEN
      jsonb_typeof(input_conditions) = 'object'
      AND (input_conditions - 'kind') = '{}'::jsonb
    WHEN 'TERMS' THEN
      jsonb_typeof(input_conditions) = 'object'
      AND input_conditions ?& ARRAY['kind', 'summary']
      AND (input_conditions - ARRAY['kind', 'summary']::text[]) = '{}'::jsonb
      AND jsonb_typeof(input_conditions -> 'summary') = 'string'
      AND char_length(btrim(input_conditions ->> 'summary')) BETWEEN 1 AND 500
      AND (input_conditions ->> 'summary') !~ '[[:cntrl:]]'
    ELSE false
  END
$$;

CREATE TABLE reward (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  program_id uuid NOT NULL,
  name text NOT NULL CHECK (
    char_length(btrim(name)) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]'
  ),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  archived_at timestamptz,
  CONSTRAINT reward_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reward_program_fkey FOREIGN KEY (tenant_id, program_id)
    REFERENCES loyalty_program(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_lifecycle_check CHECK (
    (status = 'ACTIVE' AND archived_at IS NULL)
    OR (status = 'ARCHIVED' AND archived_at IS NOT NULL)
  ),
  CONSTRAINT reward_timestamps_check CHECK (
    updated_at >= created_at AND (archived_at IS NULL OR archived_at >= created_at)
  )
);

CREATE TABLE reward_version (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  reward_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  unit text NOT NULL CHECK (unit IN ('POINTS', 'VISITS')),
  status text NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  description text NOT NULL CHECK (
    char_length(btrim(description)) BETWEEN 1 AND 1000 AND description !~ '[[:cntrl:]]'
  ),
  cost_units bigint NOT NULL CHECK (cost_units >= 0),
  conditions jsonb NOT NULL CHECK (fideleo_reward_conditions_valid(conditions)),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  published_at timestamptz,
  retired_at timestamptz,
  CONSTRAINT reward_version_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reward_version_tenant_reward_version_key UNIQUE (tenant_id, reward_id, version),
  CONSTRAINT reward_version_reward_fkey FOREIGN KEY (tenant_id, reward_id)
    REFERENCES reward(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_version_lifecycle_check CHECK (
    (status = 'DRAFT' AND published_at IS NULL AND retired_at IS NULL AND valid_to IS NULL)
    OR (status = 'PUBLISHED' AND published_at IS NOT NULL AND retired_at IS NULL AND valid_to IS NULL)
    OR (status = 'RETIRED' AND published_at IS NOT NULL AND retired_at IS NOT NULL
      AND valid_to = retired_at)
  ),
  CONSTRAINT reward_version_timestamps_check CHECK (
    updated_at >= created_at
    AND valid_from >= created_at
    AND (published_at IS NULL OR published_at >= created_at)
    AND (retired_at IS NULL OR retired_at >= published_at)
  )
);

CREATE UNIQUE INDEX reward_version_one_draft_idx
  ON reward_version (tenant_id, reward_id) WHERE status = 'DRAFT';
CREATE UNIQUE INDEX reward_version_one_published_idx
  ON reward_version (tenant_id, reward_id) WHERE status = 'PUBLISHED';
CREATE INDEX reward_version_history_idx
  ON reward_version (tenant_id, reward_id, version DESC);
CREATE INDEX reward_tenant_created_idx
  ON reward (tenant_id, created_at, id);

CREATE TABLE reward_store_stock (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  reward_id uuid NOT NULL,
  store_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('BOUNDED', 'UNLIMITED')),
  remaining_quantity bigint,
  reserved_quantity bigint NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT reward_store_stock_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reward_store_stock_reward_store_key UNIQUE (tenant_id, reward_id, store_id),
  CONSTRAINT reward_store_stock_reward_fkey FOREIGN KEY (tenant_id, reward_id)
    REFERENCES reward(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_store_stock_store_fkey FOREIGN KEY (tenant_id, store_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_store_stock_quantity_mode_check CHECK (
    (mode = 'UNLIMITED' AND remaining_quantity IS NULL)
    OR (mode = 'BOUNDED' AND remaining_quantity IS NOT NULL
      AND remaining_quantity >= 0 AND reserved_quantity <= remaining_quantity)
  ),
  CONSTRAINT reward_store_stock_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX reward_store_stock_store_idx
  ON reward_store_stock (tenant_id, store_id, reward_id);

CREATE FUNCTION fideleo_reward_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Rewards are archived, not deleted.' USING ERRCODE = 'P3408';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.program_id IS DISTINCT FROM OLD.program_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Reward structural fields are immutable.' USING ERRCODE = 'P3408';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reward_guard
BEFORE UPDATE OR DELETE ON reward
FOR EACH ROW EXECUTE FUNCTION fideleo_reward_guard();

CREATE FUNCTION fideleo_reward_version_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'A reward version must be created as DRAFT.' USING ERRCODE = 'P3404';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Historical reward versions are protected.' USING ERRCODE = 'P3408';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.reward_id IS DISTINCT FROM OLD.reward_id
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.unit IS DISTINCT FROM OLD.unit
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Reward version structural fields are immutable.' USING ERRCODE = 'P3408';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
    NEW.description IS DISTINCT FROM OLD.description
    OR NEW.cost_units IS DISTINCT FROM OLD.cost_units
    OR NEW.conditions IS DISTINCT FROM OLD.conditions
    OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
  ) THEN
    RAISE EXCEPTION 'Historical reward version fields are immutable.' USING ERRCODE = 'P3408';
  END IF;
  IF OLD.status = 'RETIRED' OR (OLD.status = 'PUBLISHED' AND NEW.status <> 'RETIRED')
    OR (OLD.status = 'DRAFT' AND NEW.status NOT IN ('DRAFT', 'PUBLISHED'))
  THEN
    RAISE EXCEPTION 'Reward version lifecycle transition is invalid.' USING ERRCODE = 'P3404';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reward_version_guard
BEFORE INSERT OR UPDATE OR DELETE ON reward_version
FOR EACH ROW EXECUTE FUNCTION fideleo_reward_version_guard();

CREATE FUNCTION fideleo_reward_stock_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Reward stock history cannot be deleted.' USING ERRCODE = 'P3408';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.reward_id IS DISTINCT FROM OLD.reward_id
    OR NEW.store_id IS DISTINCT FROM OLD.store_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Reward stock structural fields are immutable.' USING ERRCODE = 'P3408';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reward_store_stock_guard
BEFORE UPDATE OR DELETE ON reward_store_stock
FOR EACH ROW EXECUTE FUNCTION fideleo_reward_stock_guard();

ALTER TABLE reward ENABLE ROW LEVEL SECURITY;
ALTER TABLE reward FORCE ROW LEVEL SECURITY;
ALTER TABLE reward_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE reward_version FORCE ROW LEVEL SECURITY;
ALTER TABLE reward_store_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE reward_store_stock FORCE ROW LEVEL SECURITY;

CREATE POLICY reward_business_policy ON reward
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
CREATE POLICY reward_customer_select_policy ON reward FOR SELECT USING (
  fideleo_current_customer_id() IS NOT NULL
  AND tenant_id = fideleo_current_tenant_id()
  AND status = 'ACTIVE'
  AND EXISTS (
    SELECT 1 FROM membership
    WHERE membership.tenant_id = reward.tenant_id
      AND membership.customer_id = fideleo_current_customer_id()
      AND membership.status = 'ACTIVE'
  )
);
CREATE POLICY reward_version_business_policy ON reward_version
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
CREATE POLICY reward_version_customer_select_policy ON reward_version FOR SELECT USING (
  fideleo_current_customer_id() IS NOT NULL
  AND tenant_id = fideleo_current_tenant_id()
  AND status = 'PUBLISHED'
  AND EXISTS (SELECT 1 FROM reward WHERE reward.tenant_id = reward_version.tenant_id
    AND reward.id = reward_version.reward_id)
);
CREATE POLICY reward_store_stock_business_policy ON reward_store_stock
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
CREATE POLICY reward_store_stock_customer_select_policy ON reward_store_stock FOR SELECT USING (
  fideleo_current_customer_id() IS NOT NULL
  AND tenant_id = fideleo_current_tenant_id()
  AND EXISTS (SELECT 1 FROM reward WHERE reward.tenant_id = reward_store_stock.tenant_id
    AND reward.id = reward_store_stock.reward_id)
);

REVOKE ALL ON reward, reward_version, reward_store_stock FROM PUBLIC;
GRANT SELECT ON reward, reward_version, reward_store_stock TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON reward, reward_version, reward_store_stock
  FROM fideleo_app;

ALTER TABLE audit_event
  DROP CONSTRAINT audit_event_action_check,
  DROP CONSTRAINT audit_event_resource_type_check,
  ADD CONSTRAINT audit_event_action_check CHECK (action IN (
    'tenant.created', 'tenant.suspended', 'store.created', 'store.updated',
    'reward.created', 'reward.draft-created', 'reward.draft-updated',
    'reward.published', 'reward.archived', 'reward.stock-updated'
  )),
  ADD CONSTRAINT audit_event_resource_type_check CHECK (
    resource_type IN ('tenant', 'store', 'reward', 'reward-stock')
  ),
  ADD COLUMN reward_resource_id uuid GENERATED ALWAYS AS (
    CASE WHEN resource_type = 'reward' THEN resource_id ELSE NULL END
  ) STORED,
  ADD COLUMN reward_stock_resource_id uuid GENERATED ALWAYS AS (
    CASE WHEN resource_type = 'reward-stock' THEN resource_id ELSE NULL END
  ) STORED,
  ADD CONSTRAINT audit_event_reward_resource_fkey FOREIGN KEY (tenant_id, reward_resource_id)
    REFERENCES reward(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT audit_event_reward_stock_resource_fkey
    FOREIGN KEY (tenant_id, reward_stock_resource_id)
    REFERENCES reward_store_stock(tenant_id, id) ON DELETE RESTRICT;

CREATE FUNCTION fideleo_reward_scope_valid(input_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT public.fideleo_current_customer_id() IS NULL
    AND input_tenant_id IS NOT NULL
    AND input_tenant_id = public.fideleo_current_tenant_id()
$$;

CREATE FUNCTION fideleo_create_reward(
  input_tenant_id uuid, input_reward_id uuid, input_version_id uuid,
  input_program_id uuid, input_name text, input_unit text,
  input_description text, input_cost_units bigint, input_conditions jsonb,
  input_actor_ref text, input_request_id uuid, input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE published_mode text;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id) THEN
    RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_now IS NULL OR input_cost_units < 0 OR input_unit NOT IN ('POINTS', 'VISITS')
    OR NOT public.fideleo_reward_conditions_valid(input_conditions)
  THEN RAISE EXCEPTION 'Reward input is invalid.' USING ERRCODE = 'P3401'; END IF;
  SELECT mode INTO published_mode FROM public.program_version
   WHERE tenant_id = input_tenant_id AND program_id = input_program_id AND status = 'PUBLISHED'
   FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Program was not found.' USING ERRCODE = 'P3402'; END IF;
  IF published_mode <> input_unit THEN
    RAISE EXCEPTION 'Reward unit differs from its program.' USING ERRCODE = 'P3405';
  END IF;
  INSERT INTO public.reward(id, tenant_id, program_id, name, status, created_at, updated_at)
    VALUES(input_reward_id, input_tenant_id, input_program_id, btrim(input_name), 'ACTIVE', input_now, input_now);
  INSERT INTO public.reward_version(
    id, tenant_id, reward_id, version, unit, status, description, cost_units, conditions,
    valid_from, created_at, updated_at
  ) VALUES (
    input_version_id, input_tenant_id, input_reward_id, 1, input_unit, 'DRAFT',
    btrim(input_description), input_cost_units, input_conditions, input_now, input_now, input_now
  );
  INSERT INTO public.audit_event(
    id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details
  ) VALUES (
    gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.created', 'reward',
    input_reward_id, 'success', input_request_id, input_now,
    jsonb_build_object('programId', input_program_id, 'versionId', input_version_id)
  );
END;
$$;

CREATE FUNCTION fideleo_create_reward_draft(
  input_tenant_id uuid, input_reward_id uuid, input_version_id uuid,
  input_unit text, input_description text, input_cost_units bigint, input_conditions jsonb,
  input_actor_ref text, input_request_id uuid, input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE locked_reward public.reward%ROWTYPE; next_version integer; program_mode text;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id) THEN
    RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO locked_reward FROM public.reward
   WHERE tenant_id = input_tenant_id AND id = input_reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward was not found.' USING ERRCODE = 'P3402'; END IF;
  IF locked_reward.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Reward is archived.' USING ERRCODE = 'P3407'; END IF;
  SELECT mode INTO program_mode FROM public.program_version
   WHERE tenant_id = input_tenant_id AND program_id = locked_reward.program_id
     AND status = 'PUBLISHED' FOR KEY SHARE;
  IF program_mode IS DISTINCT FROM input_unit THEN
    RAISE EXCEPTION 'Reward unit differs from its program.' USING ERRCODE = 'P3405';
  END IF;
  SELECT COALESCE(max(version), 0) + 1 INTO next_version FROM public.reward_version
   WHERE tenant_id = input_tenant_id AND reward_id = input_reward_id;
  INSERT INTO public.reward_version(
    id, tenant_id, reward_id, version, unit, status, description, cost_units, conditions,
    valid_from, created_at, updated_at
  ) VALUES (input_version_id, input_tenant_id, input_reward_id, next_version, input_unit,
    'DRAFT', btrim(input_description), input_cost_units, input_conditions,
    input_now, input_now, input_now);
  UPDATE public.reward SET revision = revision + 1, updated_at = input_now
   WHERE tenant_id = input_tenant_id AND id = input_reward_id;
  INSERT INTO public.audit_event(id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details)
  VALUES(gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.draft-created', 'reward',
    input_reward_id, 'success', input_request_id, input_now,
    jsonb_build_object('versionId', input_version_id, 'version', next_version));
END;
$$;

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
DECLARE locked_version public.reward_version%ROWTYPE;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id) THEN
    RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM public.reward WHERE tenant_id = input_tenant_id AND id = input_reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward was not found.' USING ERRCODE = 'P3402'; END IF;
  SELECT * INTO locked_version FROM public.reward_version
   WHERE tenant_id = input_tenant_id AND reward_id = input_reward_id AND id = input_version_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward version was not found.' USING ERRCODE = 'P3402'; END IF;
  IF locked_version.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only a DRAFT reward version can be updated.' USING ERRCODE = 'P3404';
  END IF;
  IF locked_version.revision <> input_expected_revision THEN
    RAISE EXCEPTION 'Reward version revision conflict.' USING ERRCODE = 'P3403';
  END IF;
  UPDATE public.reward_version SET
    description = COALESCE(btrim(input_description), description),
    cost_units = COALESCE(input_cost_units, cost_units),
    conditions = COALESCE(input_conditions, conditions),
    revision = revision + 1, updated_at = input_now
   WHERE tenant_id = input_tenant_id AND id = input_version_id;
  UPDATE public.reward SET revision = revision + 1, updated_at = input_now
   WHERE tenant_id = input_tenant_id AND id = input_reward_id;
  INSERT INTO public.audit_event(id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details)
  VALUES(gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.draft-updated', 'reward',
    input_reward_id, 'success', input_request_id, input_now,
    jsonb_build_object('versionId', input_version_id, 'fromRevision', input_expected_revision));
END;
$$;

CREATE FUNCTION fideleo_customer_reward_available(
  input_tenant_id uuid, input_membership_id uuid, input_program_id uuid,
  input_now timestamptz
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE current_customer_id uuid; account_id uuid; available_units bigint; previous_customer text;
BEGIN
  current_customer_id := public.fideleo_current_customer_id();
  IF current_customer_id IS NULL OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_now IS NULL
  THEN RAISE EXCEPTION 'Customer reward scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM 1 FROM public.membership WHERE tenant_id = input_tenant_id
    AND id = input_membership_id AND customer_id = current_customer_id AND status = 'ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership was not found.' USING ERRCODE = 'P3402'; END IF;
  SELECT id INTO account_id FROM public.loyalty_account WHERE tenant_id = input_tenant_id
    AND membership_id = input_membership_id AND program_id = input_program_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  previous_customer := current_setting('app.customer_id', true);
  PERFORM set_config('app.customer_id', '', true);
  SELECT position.available INTO available_units
  FROM public.fideleo_loyalty_position(input_tenant_id, account_id, input_now) position;
  PERFORM set_config('app.customer_id', previous_customer, true);
  RETURN available_units;
END;
$$;

CREATE FUNCTION fideleo_publish_reward_draft(
  input_tenant_id uuid, input_reward_id uuid, input_version_id uuid,
  input_expected_published_version integer,
  input_actor_ref text, input_request_id uuid, input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE locked_reward public.reward%ROWTYPE; draft public.reward_version%ROWTYPE;
  current_version integer;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id) THEN
    RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO locked_reward FROM public.reward
   WHERE tenant_id = input_tenant_id AND id = input_reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward was not found.' USING ERRCODE = 'P3402'; END IF;
  IF locked_reward.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Reward is archived.' USING ERRCODE = 'P3407'; END IF;
  SELECT COALESCE(max(version), 0) INTO current_version FROM public.reward_version
   WHERE tenant_id = input_tenant_id AND reward_id = input_reward_id AND status = 'PUBLISHED';
  IF current_version <> input_expected_published_version THEN
    RAISE EXCEPTION 'Published reward version conflict.' USING ERRCODE = 'P3403';
  END IF;
  SELECT * INTO draft FROM public.reward_version
   WHERE tenant_id = input_tenant_id AND reward_id = input_reward_id AND id = input_version_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward version was not found.' USING ERRCODE = 'P3402'; END IF;
  IF draft.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only a DRAFT reward version can be published.' USING ERRCODE = 'P3404';
  END IF;
  UPDATE public.reward_version SET status = 'RETIRED', valid_to = input_now,
    retired_at = input_now, updated_at = input_now, revision = revision + 1
   WHERE tenant_id = input_tenant_id AND reward_id = input_reward_id AND status = 'PUBLISHED';
  UPDATE public.reward_version SET status = 'PUBLISHED', valid_from = input_now,
    published_at = input_now, updated_at = input_now, revision = revision + 1
   WHERE tenant_id = input_tenant_id AND id = input_version_id;
  UPDATE public.reward SET revision = revision + 1, updated_at = input_now
   WHERE tenant_id = input_tenant_id AND id = input_reward_id;
  INSERT INTO public.audit_event(id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details)
  VALUES(gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.published', 'reward',
    input_reward_id, 'success', input_request_id, input_now,
    jsonb_build_object('versionId', input_version_id, 'version', draft.version));
END;
$$;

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
DECLARE locked_stock public.reward_store_stock%ROWTYPE; locked_reward public.reward%ROWTYPE;
  before_value jsonb;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id) THEN
    RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_mode NOT IN ('BOUNDED', 'UNLIMITED')
    OR (input_mode = 'BOUNDED' AND (input_remaining_quantity IS NULL OR input_remaining_quantity < 0))
    OR (input_mode = 'UNLIMITED' AND input_remaining_quantity IS NOT NULL)
  THEN RAISE EXCEPTION 'Reward stock input is invalid.' USING ERRCODE = 'P3409'; END IF;
  SELECT * INTO locked_reward FROM public.reward
   WHERE tenant_id = input_tenant_id AND id = input_reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward was not found.' USING ERRCODE = 'P3402'; END IF;
  PERFORM 1 FROM public.store WHERE tenant_id = input_tenant_id AND id = input_store_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store was not found.' USING ERRCODE = 'P3402'; END IF;
  SELECT * INTO locked_stock FROM public.reward_store_stock
   WHERE tenant_id = input_tenant_id AND reward_id = input_reward_id AND store_id = input_store_id
   FOR UPDATE;
  IF FOUND THEN
    IF locked_stock.revision <> input_expected_revision THEN
      RAISE EXCEPTION 'Reward stock revision conflict.' USING ERRCODE = 'P3403';
    END IF;
    IF input_mode = 'BOUNDED' AND input_remaining_quantity < locked_stock.reserved_quantity THEN
      RAISE EXCEPTION 'Reward stock is below its reserved quantity.' USING ERRCODE = 'P3406';
    END IF;
    before_value := jsonb_build_object('mode', locked_stock.mode,
      'remainingQuantity', locked_stock.remaining_quantity,
      'reservedQuantity', locked_stock.reserved_quantity,
      'revision', locked_stock.revision);
    UPDATE public.reward_store_stock SET mode = input_mode,
      remaining_quantity = input_remaining_quantity, revision = revision + 1, updated_at = input_now
     WHERE tenant_id = input_tenant_id AND id = locked_stock.id;
    input_stock_id := locked_stock.id;
  ELSE
    IF input_expected_revision <> 0 THEN
      RAISE EXCEPTION 'Reward stock revision conflict.' USING ERRCODE = 'P3403';
    END IF;
    INSERT INTO public.reward_store_stock(
      id, tenant_id, reward_id, store_id, mode, remaining_quantity,
      reserved_quantity, revision, created_at, updated_at
    ) VALUES (input_stock_id, input_tenant_id, input_reward_id, input_store_id,
      input_mode, input_remaining_quantity, 0, 1, input_now, input_now);
    before_value := NULL;
  END IF;
  INSERT INTO public.audit_event(id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details)
  VALUES(gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.stock-updated',
    'reward-stock', input_stock_id, 'success', input_request_id, input_now,
    jsonb_build_object('rewardId', input_reward_id, 'storeId', input_store_id,
      'before', before_value, 'after', jsonb_build_object('mode', input_mode,
      'remainingQuantity', input_remaining_quantity), 'reason', input_reason));
END;
$$;

CREATE FUNCTION fideleo_archive_reward(
  input_tenant_id uuid, input_reward_id uuid, input_expected_revision bigint,
  input_actor_ref text, input_request_id uuid, input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE locked_reward public.reward%ROWTYPE;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id) THEN
    RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO locked_reward FROM public.reward
   WHERE tenant_id = input_tenant_id AND id = input_reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward was not found.' USING ERRCODE = 'P3402'; END IF;
  IF locked_reward.revision <> input_expected_revision THEN
    RAISE EXCEPTION 'Reward revision conflict.' USING ERRCODE = 'P3403';
  END IF;
  IF locked_reward.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Reward is archived.' USING ERRCODE = 'P3407'; END IF;
  UPDATE public.reward SET status = 'ARCHIVED', archived_at = input_now,
    updated_at = input_now, revision = revision + 1
   WHERE tenant_id = input_tenant_id AND id = input_reward_id;
  INSERT INTO public.audit_event(id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details)
  VALUES(gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.archived', 'reward',
    input_reward_id, 'success', input_request_id, input_now, '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION fideleo_reward_scope_valid(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_create_reward(uuid,uuid,uuid,uuid,text,text,text,bigint,jsonb,text,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_create_reward_draft(uuid,uuid,uuid,text,text,bigint,jsonb,text,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_update_reward_draft(uuid,uuid,uuid,bigint,text,bigint,jsonb,text,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_publish_reward_draft(uuid,uuid,uuid,integer,text,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_update_reward_stock(uuid,uuid,uuid,uuid,bigint,text,bigint,text,uuid,text,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_archive_reward(uuid,uuid,bigint,text,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_customer_reward_available(uuid,uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_create_reward(uuid,uuid,uuid,uuid,text,text,text,bigint,jsonb,text,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_create_reward_draft(uuid,uuid,uuid,text,text,bigint,jsonb,text,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_update_reward_draft(uuid,uuid,uuid,bigint,text,bigint,jsonb,text,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_publish_reward_draft(uuid,uuid,uuid,integer,text,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_update_reward_stock(uuid,uuid,uuid,uuid,bigint,text,bigint,text,uuid,text,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_archive_reward(uuid,uuid,bigint,text,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_customer_reward_available(uuid,uuid,uuid,timestamptz) TO fideleo_app;
