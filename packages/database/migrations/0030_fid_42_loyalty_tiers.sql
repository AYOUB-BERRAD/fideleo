CREATE FUNCTION fideleo_tier_benefits_valid(input_benefits jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT jsonb_typeof(input_benefits) = 'object'
    AND (input_benefits - 'rewardGrants') = '{}'::jsonb
    AND input_benefits ? 'rewardGrants'
    AND jsonb_typeof(input_benefits -> 'rewardGrants') = 'array'
    AND jsonb_array_length(input_benefits -> 'rewardGrants') <= 20
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(input_benefits -> 'rewardGrants') benefit
      WHERE jsonb_typeof(benefit) <> 'object'
        OR (benefit - ARRAY['type', 'rewardVersionId', 'expiresAfterDays']::text[]) <> '{}'::jsonb
        OR NOT benefit ?& ARRAY['type', 'rewardVersionId', 'expiresAfterDays']
        OR benefit ->> 'type' IS DISTINCT FROM 'REWARD_GRANT'
        OR jsonb_typeof(benefit -> 'rewardVersionId') <> 'string'
        OR (benefit ->> 'rewardVersionId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR NOT (
          benefit -> 'expiresAfterDays' = 'null'::jsonb
          OR (
            jsonb_typeof(benefit -> 'expiresAfterDays') = 'number'
            AND (benefit ->> 'expiresAfterDays') ~ '^[1-9][0-9]{0,4}$'
            AND (benefit ->> 'expiresAfterDays')::integer BETWEEN 1 AND 36500
          )
        )
    )
    AND (
      SELECT count(*) = count(DISTINCT benefit ->> 'rewardVersionId')
      FROM jsonb_array_elements(input_benefits -> 'rewardGrants') benefit
    )
$$;

CREATE TABLE tier_definition (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  program_version_id uuid NOT NULL,
  rank integer NOT NULL CHECK (rank > 0),
  name text NOT NULL CHECK (
    char_length(name) BETWEEN 1 AND 120 AND name = btrim(name) AND name !~ '[[:cntrl:]]'
  ),
  threshold bigint NOT NULL CHECK (threshold >= 0),
  window_days integer NOT NULL CHECK (window_days = 365),
  benefits jsonb NOT NULL CHECK (fideleo_tier_benefits_valid(benefits)),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT tier_definition_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT tier_definition_tenant_version_rank_key
    UNIQUE (tenant_id, program_version_id, rank),
  CONSTRAINT tier_definition_program_version_fkey
    FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_definition_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX tier_definition_threshold_idx
  ON tier_definition (tenant_id, program_version_id, threshold DESC, rank DESC);

CREATE TABLE tier_assignment (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  program_id uuid NOT NULL,
  program_version_id uuid NOT NULL,
  tier_definition_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  qualifying_units bigint NOT NULL CHECK (qualifying_units >= 0),
  created_at timestamptz NOT NULL,
  CONSTRAINT tier_assignment_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT tier_assignment_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_assignment_program_fkey FOREIGN KEY (tenant_id, program_id)
    REFERENCES loyalty_program(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_assignment_program_version_fkey FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_assignment_definition_fkey FOREIGN KEY (tenant_id, tier_definition_id)
    REFERENCES tier_definition(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_assignment_dates_check CHECK (ends_at IS NULL OR ends_at >= starts_at)
);

CREATE UNIQUE INDEX tier_assignment_one_active_idx
  ON tier_assignment (tenant_id, membership_id, program_id)
  WHERE ends_at IS NULL;

CREATE INDEX tier_assignment_history_idx
  ON tier_assignment (tenant_id, membership_id, program_id, starts_at DESC, id DESC);

CREATE FUNCTION fideleo_tier_definition_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE version_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO version_status FROM public.program_version
    WHERE tenant_id = OLD.tenant_id AND id = OLD.program_version_id;
    IF version_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Published tier definitions are immutable.' USING ERRCODE = 'P4202';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
      OR NEW.program_version_id IS DISTINCT FROM OLD.program_version_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Tier definition identifiers are immutable.' USING ERRCODE = 'P4201';
    END IF;
    SELECT status INTO version_status FROM public.program_version
    WHERE tenant_id = OLD.tenant_id AND id = OLD.program_version_id;
    IF version_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Published tier definitions are immutable.' USING ERRCODE = 'P4202';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tier_definition_guard
BEFORE UPDATE OR DELETE ON tier_definition
FOR EACH ROW EXECUTE FUNCTION fideleo_tier_definition_guard();

CREATE FUNCTION fideleo_tier_assignment_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.ends_at IS NOT NULL OR NEW.ends_at IS NULL
    OR NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
    OR NEW.program_id IS DISTINCT FROM OLD.program_id
    OR NEW.program_version_id IS DISTINCT FROM OLD.program_version_id
    OR NEW.tier_definition_id IS DISTINCT FROM OLD.tier_definition_id
    OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
    OR NEW.qualifying_units IS DISTINCT FROM OLD.qualifying_units
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Tier assignment history is immutable.' USING ERRCODE = 'P4201';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tier_assignment_guard
BEFORE UPDATE OR DELETE ON tier_assignment
FOR EACH ROW EXECUTE FUNCTION fideleo_tier_assignment_guard();

CREATE FUNCTION fideleo_validate_tiers_for_publication()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status = 'PUBLISHED' AND OLD.status = 'DRAFT' THEN
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT rank, threshold,
          lag(threshold) OVER (ORDER BY rank) AS previous_threshold
        FROM public.tier_definition
        WHERE tenant_id = NEW.tenant_id AND program_version_id = NEW.id
      ) ordered
      WHERE previous_threshold IS NOT NULL AND threshold <= previous_threshold
    ) THEN
      RAISE EXCEPTION 'Tier thresholds must strictly increase with rank.' USING ERRCODE = 'P4201';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.tier_definition definition,
        LATERAL jsonb_array_elements(definition.benefits -> 'rewardGrants') benefit
      WHERE definition.tenant_id = NEW.tenant_id
        AND definition.program_version_id = NEW.id
        AND NOT EXISTS (
          SELECT 1 FROM public.reward_version reward_version
          WHERE reward_version.tenant_id = NEW.tenant_id
            AND reward_version.id = (benefit ->> 'rewardVersionId')::uuid
            AND reward_version.status = 'PUBLISHED'
        )
    ) THEN
      RAISE EXCEPTION 'Tier benefit RewardVersion must be published.' USING ERRCODE = 'P4201';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tier_definition_publication_validation
BEFORE UPDATE OF status ON program_version
FOR EACH ROW EXECUTE FUNCTION fideleo_validate_tiers_for_publication();

CREATE FUNCTION fideleo_replace_tier_definitions(
  input_tenant_id uuid,
  input_program_id uuid,
  input_program_version_id uuid,
  input_definitions jsonb,
  input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE item jsonb; previous_threshold bigint; current_threshold bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_now IS NULL OR jsonb_typeof(input_definitions) <> 'array'
    OR jsonb_array_length(input_definitions) > 50
  THEN RAISE EXCEPTION 'Tier definition scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;

  PERFORM 1 FROM public.loyalty_program
  WHERE tenant_id = input_tenant_id AND id = input_program_id AND status = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty program was not found.' USING ERRCODE = 'P4204'; END IF;
  PERFORM 1 FROM public.program_version
  WHERE tenant_id = input_tenant_id AND program_id = input_program_id
    AND id = input_program_version_id AND status = 'DRAFT' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a DRAFT can configure tiers.' USING ERRCODE = 'P4202'; END IF;

  previous_threshold := NULL;
  FOR item IN SELECT value FROM jsonb_array_elements(input_definitions) value
              ORDER BY (value ->> 'rank')::integer
  LOOP
    IF jsonb_typeof(item) <> 'object'
      OR (item - ARRAY['id','rank','name','threshold','windowDays','benefits']::text[]) <> '{}'::jsonb
      OR NOT item ?& ARRAY['id','rank','name','threshold','windowDays','benefits']
      OR (item ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR (item ->> 'rank') !~ '^[1-9][0-9]*$'
      OR (item ->> 'threshold') !~ '^(0|[1-9][0-9]*)$'
      OR (item ->> 'windowDays') IS DISTINCT FROM '365'
      OR item ->> 'name' IS NULL OR char_length(item ->> 'name') NOT BETWEEN 1 AND 120
      OR item ->> 'name' IS DISTINCT FROM btrim(item ->> 'name')
      OR NOT public.fideleo_tier_benefits_valid(item -> 'benefits')
    THEN RAISE EXCEPTION 'Tier definition input is invalid.' USING ERRCODE = 'P4201'; END IF;
    current_threshold := (item ->> 'threshold')::bigint;
    IF previous_threshold IS NOT NULL AND current_threshold <= previous_threshold THEN
      RAISE EXCEPTION 'Tier thresholds must strictly increase with rank.' USING ERRCODE = 'P4201';
    END IF;
    previous_threshold := current_threshold;
  END LOOP;

  IF (SELECT count(*) FROM jsonb_array_elements(input_definitions))
    <> (SELECT count(DISTINCT (value ->> 'rank')::integer) FROM jsonb_array_elements(input_definitions) value)
  THEN RAISE EXCEPTION 'Tier ranks must be unique.' USING ERRCODE = 'P4201'; END IF;

  DELETE FROM public.tier_definition
  WHERE tenant_id = input_tenant_id AND program_version_id = input_program_version_id;
  INSERT INTO public.tier_definition (
    id, tenant_id, program_version_id, rank, name, threshold, window_days, benefits, created_at, updated_at
  )
  SELECT (value ->> 'id')::uuid, input_tenant_id, input_program_version_id,
    (value ->> 'rank')::integer, value ->> 'name', (value ->> 'threshold')::bigint,
    365, value -> 'benefits', input_now, input_now
  FROM jsonb_array_elements(input_definitions) value;
END;
$$;

CREATE FUNCTION fideleo_reevaluate_membership_tier(
  input_tenant_id uuid,
  input_membership_id uuid,
  input_as_of timestamptz,
  input_actor_ref text,
  input_request_id uuid
)
RETURNS TABLE (
  changed boolean, program_id uuid, program_version_id uuid,
  tier_definition_id uuid, qualifying_units bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  selected_program_id uuid; selected_version_id uuid; selected_tier_id uuid;
  units bigint; active_assignment public.tier_assignment%ROWTYPE;
  new_assignment_id uuid; command_id uuid; transition_id uuid; event_id uuid;
  recorded_at timestamptz; event_sequence bigint; benefit jsonb; benefit_index integer := 0;
  grant_id uuid; grant_expires_at timestamptz; reward_event_id uuid;
BEGIN
  recorded_at := GREATEST(clock_timestamp(), input_as_of);
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_membership_id IS NULL OR input_as_of IS NULL
    OR input_actor_ref IS NULL OR char_length(input_actor_ref) NOT BETWEEN 1 AND 200
    OR input_actor_ref ~ '[[:cntrl:]]' OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Tier reevaluation scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;

  -- Lock order: Membership -> ProgramVersion/TierDefinition -> active TierAssignment -> grants.
  PERFORM 1 FROM public.membership
  WHERE tenant_id = input_tenant_id AND id = input_membership_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership was not found.' USING ERRCODE = 'P4203'; END IF;

  SELECT version.program_id, version.id INTO selected_program_id, selected_version_id
  FROM public.program_version version
  JOIN public.loyalty_program program
    ON program.tenant_id = version.tenant_id AND program.id = version.program_id
  WHERE version.tenant_id = input_tenant_id AND program.status = 'ACTIVE'
    AND version.status IN ('PUBLISHED','RETIRED')
    AND version.published_at <= input_as_of AND version.effective_from <= input_as_of
    AND (version.retired_at IS NULL OR input_as_of < version.retired_at)
  ORDER BY version.published_at DESC, version.effective_from DESC, version.version DESC, version.id
  LIMIT 1 FOR KEY SHARE OF version, program;
  IF NOT FOUND THEN RAISE EXCEPTION 'Program version is unavailable.' USING ERRCODE = 'P4204'; END IF;

  SELECT COALESCE(sum(GREATEST(activity.earned_quantity - COALESCE(reversal.quantity, 0), 0)), 0)::bigint
  INTO units
  FROM public.activity activity
  JOIN public.program_version source_version
    ON source_version.tenant_id = activity.tenant_id AND source_version.id = activity.program_version_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(sum(item.quantity), 0)::bigint AS quantity
    FROM public.activity_reversal item
    WHERE item.tenant_id = activity.tenant_id AND item.activity_id = activity.id
      AND item.occurred_at <= input_as_of
  ) reversal ON true
  WHERE activity.tenant_id = input_tenant_id AND activity.membership_id = input_membership_id
    AND source_version.program_id = selected_program_id AND activity.status = 'ACCEPTED'
    AND activity.occurred_at >= input_as_of - interval '365 days'
    AND activity.occurred_at <= input_as_of;

  SELECT definition.id INTO selected_tier_id
  FROM public.tier_definition definition
  WHERE definition.tenant_id = input_tenant_id
    AND definition.program_version_id = selected_version_id
    AND definition.threshold <= units
  ORDER BY definition.threshold DESC, definition.rank DESC, definition.id LIMIT 1 FOR KEY SHARE;

  SELECT assignment.* INTO active_assignment FROM public.tier_assignment assignment
  WHERE assignment.tenant_id = input_tenant_id
    AND assignment.membership_id = input_membership_id
    AND assignment.program_id = selected_program_id
    AND assignment.ends_at IS NULL
  FOR UPDATE;

  IF active_assignment.id IS NOT NULL AND input_as_of < active_assignment.starts_at THEN
    RAISE EXCEPTION 'Materialized tier reevaluation is out of order.' USING ERRCODE = 'P4205';
  END IF;
  IF (active_assignment.id IS NULL AND selected_tier_id IS NULL)
    OR active_assignment.tier_definition_id IS NOT DISTINCT FROM selected_tier_id
  THEN
    RETURN QUERY SELECT false, selected_program_id, selected_version_id, selected_tier_id, units;
    RETURN;
  END IF;

  transition_id := gen_random_uuid(); command_id := gen_random_uuid(); event_id := gen_random_uuid();
  IF active_assignment.id IS NOT NULL THEN
    UPDATE public.tier_assignment SET ends_at = input_as_of WHERE id = active_assignment.id;
  END IF;
  IF selected_tier_id IS NOT NULL THEN
    new_assignment_id := gen_random_uuid();
    INSERT INTO public.tier_assignment (
      id, tenant_id, membership_id, program_id, program_version_id, tier_definition_id,
      starts_at, ends_at, qualifying_units, created_at
    ) VALUES (
      new_assignment_id, input_tenant_id, input_membership_id, selected_program_id,
      selected_version_id, selected_tier_id, input_as_of, NULL, units, recorded_at
    );
  END IF;

  SELECT COALESCE(max(event.aggregate_version), 0) + 1 INTO event_sequence
  FROM public.outbox_event event
  WHERE event.tenant_id = input_tenant_id AND event.aggregate_type = 'membership-tier'
    AND event.aggregate_id = input_membership_id;
  INSERT INTO public.idempotency_record (
    id, tenant_id, command_name, idempotency_key, request_hash, status, reservation_token,
    result, created_at, updated_at, completed_at
  ) VALUES (
    command_id, input_tenant_id, 'tier.reevaluate.v1', transition_id::text,
    repeat(replace(transition_id::text, '-', ''), 2), 'COMPLETED', gen_random_uuid(),
    jsonb_build_object('membershipId', input_membership_id, 'qualifyingUnits', units::text,
      'tierDefinitionId', selected_tier_id), recorded_at, recorded_at, recorded_at
  );
  INSERT INTO public.outbox_event (
    id, tenant_id, idempotency_record_id, event_type, event_version, aggregate_type,
    aggregate_id, aggregate_version, occurred_at, recorded_at, correlation_id, causation_id,
    actor_ref, payload, created_at
  ) VALUES (
    event_id, input_tenant_id, command_id, 'tier.changed', 1, 'membership-tier',
    input_membership_id, event_sequence, input_as_of, recorded_at, input_request_id, NULL,
    input_actor_ref, jsonb_build_object(
      'membershipId', input_membership_id, 'programVersionId', selected_version_id,
      'previousTierDefinitionId', active_assignment.tier_definition_id,
      'tierDefinitionId', selected_tier_id, 'qualifyingUnits', units::text,
      'effectiveAt', input_as_of
    ), recorded_at
  );

  IF selected_tier_id IS NOT NULL THEN
    FOR benefit IN
      SELECT value FROM public.tier_definition definition,
        LATERAL jsonb_array_elements(definition.benefits -> 'rewardGrants') value
      WHERE definition.tenant_id = input_tenant_id AND definition.id = selected_tier_id
      ORDER BY value ->> 'rewardVersionId'
    LOOP
      benefit_index := benefit_index + 1; grant_id := gen_random_uuid(); reward_event_id := gen_random_uuid();
      grant_expires_at := CASE WHEN benefit -> 'expiresAfterDays' = 'null'::jsonb THEN NULL
        ELSE input_as_of + make_interval(days => (benefit ->> 'expiresAfterDays')::integer) END;
      PERFORM public.fideleo_insert_reward_grant(
        grant_id, input_tenant_id, input_membership_id, (benefit ->> 'rewardVersionId')::uuid,
        'TIER', 'assignment:' || new_assignment_id::text || ':benefit:' || benefit_index::text,
        input_as_of, grant_expires_at, input_actor_ref, input_request_id, recorded_at
      );
      INSERT INTO public.outbox_event (
        id, tenant_id, idempotency_record_id, event_type, event_version, aggregate_type,
        aggregate_id, aggregate_version, occurred_at, recorded_at, correlation_id, causation_id,
        actor_ref, payload, created_at
      ) VALUES (
        reward_event_id, input_tenant_id, command_id, 'reward.granted', 1, 'reward-grant',
        grant_id, 1, input_as_of, recorded_at, input_request_id, event_id, input_actor_ref,
        jsonb_build_object('grantId', grant_id, 'membershipId', input_membership_id,
          'rewardVersionId', (benefit ->> 'rewardVersionId')::uuid,
          'grantedAt', input_as_of, 'expiresAt', grant_expires_at), recorded_at
      );
    END LOOP;
  END IF;
  RETURN QUERY SELECT true, selected_program_id, selected_version_id, selected_tier_id, units;
END;
$$;

CREATE FUNCTION fideleo_read_customer_membership_tier(
  input_customer_id uuid,
  input_membership_id uuid,
  input_as_of timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  selected_tenant_id uuid; selected_program_id uuid; selected_version_id uuid;
  units bigint; current_tier jsonb; next_tier jsonb; assignment_history jsonb;
BEGIN
  IF input_customer_id IS NULL OR input_membership_id IS NULL OR input_as_of IS NULL
    OR input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id()
    OR public.fideleo_current_tenant_id() IS NOT NULL
  THEN RAISE EXCEPTION 'Customer tier scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;

  SELECT membership.tenant_id INTO selected_tenant_id
  FROM public.membership membership
  WHERE membership.id = input_membership_id
    AND membership.customer_id = input_customer_id
    AND membership.status <> 'CLOSED';
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership was not found.' USING ERRCODE = 'P4203'; END IF;

  SELECT version.program_id, version.id INTO selected_program_id, selected_version_id
  FROM public.program_version version
  JOIN public.loyalty_program program
    ON program.tenant_id = version.tenant_id AND program.id = version.program_id
  WHERE version.tenant_id = selected_tenant_id AND program.status = 'ACTIVE'
    AND version.status IN ('PUBLISHED','RETIRED')
    AND version.published_at <= input_as_of AND version.effective_from <= input_as_of
    AND (version.retired_at IS NULL OR input_as_of < version.retired_at)
  ORDER BY version.published_at DESC, version.effective_from DESC, version.version DESC, version.id
  LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Program version is unavailable.' USING ERRCODE = 'P4204'; END IF;

  SELECT COALESCE(sum(GREATEST(activity.earned_quantity - COALESCE(reversal.quantity, 0), 0)), 0)::bigint
  INTO units
  FROM public.activity activity
  JOIN public.program_version source_version
    ON source_version.tenant_id = activity.tenant_id AND source_version.id = activity.program_version_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(sum(item.quantity), 0)::bigint AS quantity
    FROM public.activity_reversal item
    WHERE item.tenant_id = activity.tenant_id AND item.activity_id = activity.id
      AND item.occurred_at <= input_as_of
  ) reversal ON true
  WHERE activity.tenant_id = selected_tenant_id AND activity.membership_id = input_membership_id
    AND source_version.program_id = selected_program_id AND activity.status = 'ACCEPTED'
    AND activity.occurred_at >= input_as_of - interval '365 days'
    AND activity.occurred_at <= input_as_of;

  SELECT jsonb_build_object(
    'id', definition.id, 'tenantId', definition.tenant_id,
    'programVersionId', definition.program_version_id, 'rank', definition.rank,
    'name', definition.name, 'threshold', definition.threshold::text,
    'windowDays', definition.window_days, 'benefits', definition.benefits -> 'rewardGrants'
  ) INTO current_tier
  FROM public.tier_definition definition
  WHERE definition.tenant_id = selected_tenant_id
    AND definition.program_version_id = selected_version_id AND definition.threshold <= units
  ORDER BY definition.threshold DESC, definition.rank DESC, definition.id LIMIT 1;

  SELECT jsonb_build_object(
    'id', definition.id, 'tenantId', definition.tenant_id,
    'programVersionId', definition.program_version_id, 'rank', definition.rank,
    'name', definition.name, 'threshold', definition.threshold::text,
    'windowDays', definition.window_days, 'benefits', definition.benefits -> 'rewardGrants'
  ) INTO next_tier
  FROM public.tier_definition definition
  WHERE definition.tenant_id = selected_tenant_id
    AND definition.program_version_id = selected_version_id AND definition.threshold > units
  ORDER BY definition.threshold, definition.rank, definition.id LIMIT 1;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', assignment.id, 'tenantId', assignment.tenant_id,
    'membershipId', assignment.membership_id, 'programId', assignment.program_id,
    'programVersionId', assignment.program_version_id,
    'tierDefinitionId', assignment.tier_definition_id,
    'startsAt', assignment.starts_at, 'endsAt', assignment.ends_at,
    'qualifyingUnits', assignment.qualifying_units::text
  ) ORDER BY assignment.starts_at DESC, assignment.id DESC), '[]'::jsonb)
  INTO assignment_history
  FROM public.tier_assignment assignment
  WHERE assignment.tenant_id = selected_tenant_id
    AND assignment.membership_id = input_membership_id
    AND assignment.program_id = selected_program_id;

  RETURN jsonb_build_object(
    'membershipId', input_membership_id, 'programId', selected_program_id,
    'programVersionId', selected_version_id, 'qualifyingUnits', units::text,
    'windowDays', 365, 'current', current_tier, 'next', next_tier,
    'unitsToNext', CASE WHEN next_tier IS NULL THEN NULL
      ELSE ((next_tier ->> 'threshold')::bigint - units)::text END,
    'history', assignment_history
  );
END;
$$;

ALTER TABLE tier_definition ENABLE ROW LEVEL SECURITY;
ALTER TABLE tier_definition FORCE ROW LEVEL SECURITY;
CREATE POLICY tier_definition_business_policy ON tier_definition
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

ALTER TABLE tier_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE tier_assignment FORCE ROW LEVEL SECURITY;
CREATE POLICY tier_assignment_business_policy ON tier_assignment
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
CREATE POLICY tier_assignment_customer_select_policy ON tier_assignment FOR SELECT USING (
  fideleo_current_customer_id() IS NOT NULL AND tenant_id = fideleo_current_tenant_id()
  AND EXISTS (SELECT 1 FROM membership WHERE membership.tenant_id = tier_assignment.tenant_id
    AND membership.id = tier_assignment.membership_id
    AND membership.customer_id = fideleo_current_customer_id())
);

GRANT SELECT ON tier_definition, tier_assignment TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON tier_definition, tier_assignment FROM fideleo_app;
REVOKE ALL ON FUNCTION fideleo_replace_tier_definitions(uuid,uuid,uuid,jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_reevaluate_membership_tier(uuid,uuid,timestamptz,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_read_customer_membership_tier(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_replace_tier_definitions(uuid,uuid,uuid,jsonb,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_reevaluate_membership_tier(uuid,uuid,timestamptz,text,uuid) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_read_customer_membership_tier(uuid,uuid,timestamptz) TO fideleo_app;
ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
