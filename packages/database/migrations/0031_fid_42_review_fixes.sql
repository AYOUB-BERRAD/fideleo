-- FID-42 review fixes are additive because 0030 has already been applied.

CREATE FUNCTION fideleo_tier_rank_text_valid(input_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT input_value ~ '^[1-9][0-9]*$'
    AND (
      char_length(input_value) < 10
      OR (char_length(input_value) = 10 AND input_value <= '2147483647')
    )
$$;

CREATE FUNCTION fideleo_tier_threshold_text_valid(input_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT input_value ~ '^(0|[1-9][0-9]*)$'
    AND (
      char_length(input_value) < 19
      OR (char_length(input_value) = 19 AND input_value <= '9223372036854775807')
    )
$$;

CREATE TABLE tier_reevaluation_state (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  program_id uuid NOT NULL,
  program_version_id uuid NOT NULL,
  next_reevaluation_at timestamptz,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, membership_id),
  CONSTRAINT tier_reevaluation_state_membership_fkey
    FOREIGN KEY (tenant_id, membership_id) REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_reevaluation_state_program_fkey
    FOREIGN KEY (tenant_id, program_id) REFERENCES loyalty_program(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT tier_reevaluation_state_version_fkey
    FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX tier_reevaluation_state_due_idx
  ON tier_reevaluation_state (next_reevaluation_at, tenant_id, membership_id)
  WHERE next_reevaluation_at IS NOT NULL;

CREATE TABLE tier_reevaluation_backfill (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  after_tenant_id uuid,
  after_membership_id uuid,
  completed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL,
  CONSTRAINT tier_reevaluation_backfill_cursor_check CHECK (
    (after_tenant_id IS NULL AND after_membership_id IS NULL)
    OR (after_tenant_id IS NOT NULL AND after_membership_id IS NOT NULL)
  )
);

INSERT INTO tier_reevaluation_backfill(singleton, updated_at)
VALUES (true, clock_timestamp());

ALTER TABLE tier_reevaluation_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE tier_reevaluation_state FORCE ROW LEVEL SECURITY;
ALTER TABLE tier_reevaluation_backfill ENABLE ROW LEVEL SECURITY;
ALTER TABLE tier_reevaluation_backfill FORCE ROW LEVEL SECURITY;

REVOKE ALL ON tier_reevaluation_state, tier_reevaluation_backfill
  FROM PUBLIC, fideleo_app, fideleo_worker;

CREATE OR REPLACE FUNCTION fideleo_validate_tiers_for_publication()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE benefit record;
BEGIN
  IF NEW.status = 'PUBLISHED' AND OLD.status = 'DRAFT' THEN
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT rank, threshold, lag(threshold) OVER (ORDER BY rank) AS previous_threshold
        FROM public.tier_definition
        WHERE tenant_id = NEW.tenant_id AND program_version_id = NEW.id
      ) ordered
      WHERE previous_threshold IS NOT NULL AND threshold <= previous_threshold
    ) THEN
      RAISE EXCEPTION 'Tier thresholds must strictly increase with rank.' USING ERRCODE = 'P4201';
    END IF;

    FOR benefit IN
      SELECT (item.value ->> 'rewardVersionId')::uuid AS reward_version_id
      FROM public.tier_definition definition
      CROSS JOIN LATERAL jsonb_array_elements(definition.benefits -> 'rewardGrants') item
      WHERE definition.tenant_id = NEW.tenant_id
        AND definition.program_version_id = NEW.id
    LOOP
      PERFORM 1
      FROM public.reward_version reward_version
      JOIN public.reward reward
        ON reward.tenant_id = reward_version.tenant_id
       AND reward.id = reward_version.reward_id
      WHERE reward_version.tenant_id = NEW.tenant_id
        AND reward_version.id = benefit.reward_version_id
        AND reward_version.status = 'PUBLISHED'
        AND reward_version.unit = NEW.mode
        AND reward.program_id = NEW.program_id
        AND reward.status = 'ACTIVE'
      FOR KEY SHARE OF reward_version, reward;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Tier benefit must reference an active same-program published RewardVersion.'
          USING ERRCODE = 'P4201';
      END IF;
    END LOOP;

    IF EXISTS (
      SELECT 1 FROM public.tier_definition
      WHERE tenant_id = NEW.tenant_id AND program_version_id = NEW.id
    ) THEN
      UPDATE public.tier_reevaluation_backfill
      SET after_tenant_id = NULL, after_membership_id = NULL,
          completed = false, updated_at = clock_timestamp()
      WHERE singleton;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_archive_reward(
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
  IF locked_reward.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Reward is archived.' USING ERRCODE = 'P3407';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.reward_version reward_version
    JOIN public.tier_definition definition
      ON definition.tenant_id = reward_version.tenant_id
     AND EXISTS (
       SELECT 1
       FROM jsonb_array_elements(definition.benefits -> 'rewardGrants') benefit
       WHERE (benefit ->> 'rewardVersionId')::uuid = reward_version.id
     )
    JOIN public.program_version program_version
      ON program_version.tenant_id = definition.tenant_id
     AND program_version.id = definition.program_version_id
    WHERE reward_version.tenant_id = input_tenant_id
      AND reward_version.reward_id = input_reward_id
      AND program_version.status = 'PUBLISHED'
  ) THEN
    RAISE EXCEPTION 'Reward is referenced by an applicable published tier.' USING ERRCODE = 'P3408';
  END IF;
  UPDATE public.reward SET status = 'ARCHIVED', archived_at = input_now,
    updated_at = input_now, revision = revision + 1
   WHERE tenant_id = input_tenant_id AND id = input_reward_id;
  INSERT INTO public.audit_event(id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details)
  VALUES(gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.archived', 'reward',
    input_reward_id, 'success', input_request_id, input_now, '{}'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_replace_tier_definitions(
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

  FOR item IN SELECT value FROM jsonb_array_elements(input_definitions) value
  LOOP
    IF jsonb_typeof(item) <> 'object'
      OR (item - ARRAY['id','rank','name','threshold','windowDays','benefits']::text[]) <> '{}'::jsonb
      OR NOT item ?& ARRAY['id','rank','name','threshold','windowDays','benefits']
      OR (item ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR NOT public.fideleo_tier_rank_text_valid(item ->> 'rank')
      OR NOT public.fideleo_tier_threshold_text_valid(item ->> 'threshold')
      OR (item ->> 'windowDays') IS DISTINCT FROM '365'
      OR item ->> 'name' IS NULL OR char_length(item ->> 'name') NOT BETWEEN 1 AND 120
      OR item ->> 'name' IS DISTINCT FROM btrim(item ->> 'name')
      OR NOT public.fideleo_tier_benefits_valid(item -> 'benefits')
    THEN RAISE EXCEPTION 'Tier definition input is invalid.' USING ERRCODE = 'P4201'; END IF;
  END LOOP;

  previous_threshold := NULL;
  FOR item IN SELECT value FROM jsonb_array_elements(input_definitions) value
              ORDER BY (value ->> 'rank')::integer
  LOOP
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

CREATE FUNCTION fideleo_insert_tier_reward_grant(
  input_assignment_id uuid,
  input_benefit_index integer,
  input_grant_id uuid,
  input_granted_at timestamptz,
  input_actor_ref text,
  input_request_id uuid,
  input_command_id uuid,
  input_causation_id uuid,
  input_recorded_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  assignment public.tier_assignment%ROWTYPE;
  benefit jsonb;
  reward_version_id uuid;
  expires_at timestamptz;
  tier_source_ref text;
  existing_grant public.reward_grant%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR public.fideleo_current_tenant_id() IS NULL
    OR input_assignment_id IS NULL OR input_benefit_index < 1 OR input_grant_id IS NULL
    OR input_granted_at IS NULL OR input_actor_ref IS NULL OR input_request_id IS NULL
    OR input_command_id IS NULL OR input_causation_id IS NULL OR input_recorded_at IS NULL
  THEN
    RAISE EXCEPTION 'Tier reward grant scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT locked_assignment.*
  INTO assignment
  FROM public.tier_assignment locked_assignment
  JOIN public.tier_definition definition
    ON definition.tenant_id = locked_assignment.tenant_id
   AND definition.id = locked_assignment.tier_definition_id
   AND definition.program_version_id = locked_assignment.program_version_id
  WHERE locked_assignment.tenant_id = public.fideleo_current_tenant_id()
    AND locked_assignment.id = input_assignment_id
    AND locked_assignment.ends_at IS NULL
    AND jsonb_array_length(definition.benefits -> 'rewardGrants') >= input_benefit_index
  FOR KEY SHARE OF locked_assignment, definition;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tier reward benefit is unavailable.' USING ERRCODE = 'P4201';
  END IF;

  SELECT definition.benefits -> 'rewardGrants' -> (input_benefit_index - 1)
  INTO benefit
  FROM public.tier_definition definition
  WHERE definition.tenant_id = assignment.tenant_id
    AND definition.id = assignment.tier_definition_id;
  IF benefit IS NULL OR benefit ->> 'type' IS DISTINCT FROM 'REWARD_GRANT' THEN
    RAISE EXCEPTION 'Tier reward benefit is unavailable.' USING ERRCODE = 'P4201';
  END IF;

  reward_version_id := (benefit ->> 'rewardVersionId')::uuid;
  tier_source_ref := 'assignment:' || assignment.id::text || ':benefit:' || input_benefit_index::text;
  expires_at := CASE
    WHEN benefit -> 'expiresAfterDays' = 'null'::jsonb THEN NULL
    ELSE input_granted_at + make_interval(days => (benefit ->> 'expiresAfterDays')::integer)
  END;

  PERFORM 1
  FROM public.reward_version reward_version
  JOIN public.reward reward
    ON reward.tenant_id = reward_version.tenant_id
   AND reward.id = reward_version.reward_id
  JOIN public.program_version program_version
    ON program_version.tenant_id = assignment.tenant_id
   AND program_version.id = assignment.program_version_id
  WHERE reward_version.tenant_id = assignment.tenant_id
    AND reward_version.id = reward_version_id
    AND reward_version.status IN ('PUBLISHED', 'RETIRED')
    AND reward_version.published_at IS NOT NULL
    AND reward_version.published_at <= input_granted_at
    AND reward_version.unit = program_version.mode
    AND reward.program_id = assignment.program_id
    AND reward.status = 'ACTIVE'
  FOR KEY SHARE OF reward_version, reward, program_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Frozen tier RewardVersion is unavailable.' USING ERRCODE = 'P4201';
  END IF;

  SELECT * INTO existing_grant
  FROM public.reward_grant
  WHERE tenant_id = assignment.tenant_id
    AND membership_id = assignment.membership_id
    AND source_type = 'TIER'
    AND reward_grant.source_ref = tier_source_ref
  FOR KEY SHARE;
  IF FOUND THEN
    IF existing_grant.reward_version_id IS DISTINCT FROM reward_version_id THEN
      RAISE EXCEPTION 'Tier reward grant source conflicts with history.' USING ERRCODE = 'P4201';
    END IF;
    RETURN existing_grant.id;
  END IF;

  INSERT INTO public.reward_grant(
    id, tenant_id, membership_id, reward_version_id, source_type, source_ref,
    granted_at, expires_at, status, created_at
  ) VALUES (
    input_grant_id, assignment.tenant_id, assignment.membership_id, reward_version_id,
    'TIER', tier_source_ref, input_granted_at, expires_at, 'ACTIVE', input_recorded_at
  );

  INSERT INTO public.audit_event(
    id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details
  ) VALUES (
    gen_random_uuid(), assignment.tenant_id, input_actor_ref, 'reward.granted', 'reward-grant',
    input_grant_id, 'success', input_request_id, input_recorded_at,
    jsonb_build_object(
      'membershipId', assignment.membership_id,
      'rewardVersionId', reward_version_id,
      'sourceType', 'TIER',
      'grantedAt', input_granted_at,
      'expiresAt', expires_at
    )
  );

  INSERT INTO public.outbox_event (
    id, tenant_id, idempotency_record_id, event_type, event_version, aggregate_type,
    aggregate_id, aggregate_version, occurred_at, recorded_at, correlation_id, causation_id,
    actor_ref, payload, created_at
  ) VALUES (
    gen_random_uuid(), assignment.tenant_id, input_command_id, 'reward.granted', 1,
    'reward-grant', input_grant_id, 1, input_granted_at, input_recorded_at,
    input_request_id, input_causation_id, input_actor_ref,
    jsonb_build_object(
      'grantId', input_grant_id,
      'membershipId', assignment.membership_id,
      'rewardVersionId', reward_version_id,
      'grantedAt', input_granted_at,
      'expiresAt', expires_at
    ), input_recorded_at
  );
  RETURN input_grant_id;
END;
$$;

CREATE FUNCTION fideleo_schedule_next_tier_reevaluation(
  input_tenant_id uuid,
  input_membership_id uuid,
  input_program_id uuid,
  input_program_version_id uuid,
  input_as_of timestamptz,
  input_recorded_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE next_at timestamptz;
BEGIN
  SELECT min(activity.occurred_at + interval '365 days' + interval '1 microsecond')
  INTO next_at
  FROM public.activity activity
  JOIN public.program_version source_version
    ON source_version.tenant_id = activity.tenant_id
   AND source_version.id = activity.program_version_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(sum(reversal.quantity), 0)::bigint AS quantity
    FROM public.activity_reversal reversal
    WHERE reversal.tenant_id = activity.tenant_id
      AND reversal.activity_id = activity.id
      AND reversal.occurred_at <= input_as_of
  ) reversed ON true
  WHERE activity.tenant_id = input_tenant_id
    AND activity.membership_id = input_membership_id
    AND source_version.program_id = input_program_id
    AND activity.status = 'ACCEPTED'
    AND activity.occurred_at >= input_as_of - interval '365 days'
    AND activity.occurred_at <= input_as_of
    AND activity.earned_quantity > reversed.quantity;

  INSERT INTO public.tier_reevaluation_state(
    tenant_id, membership_id, program_id, program_version_id,
    next_reevaluation_at, updated_at
  ) VALUES (
    input_tenant_id, input_membership_id, input_program_id, input_program_version_id,
    next_at, input_recorded_at
  )
  ON CONFLICT (tenant_id, membership_id) DO UPDATE SET
    program_id = EXCLUDED.program_id,
    program_version_id = EXCLUDED.program_version_id,
    next_reevaluation_at = EXCLUDED.next_reevaluation_at,
    updated_at = EXCLUDED.updated_at;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_reevaluate_membership_tier(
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
  recorded_at timestamptz; event_sequence bigint; benefit record;
BEGIN
  recorded_at := GREATEST(clock_timestamp(), input_as_of);
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_membership_id IS NULL OR input_as_of IS NULL
    OR input_actor_ref IS NULL OR char_length(input_actor_ref) NOT BETWEEN 1 AND 200
    OR input_actor_ref ~ '[[:cntrl:]]' OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Tier reevaluation scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;

  -- Lock order: Membership -> ProgramVersion/TierDefinition -> active TierAssignment -> grants
  -- -> reevaluation state. Workers lock Membership first and skip already-locked memberships.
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
    PERFORM public.fideleo_schedule_next_tier_reevaluation(
      input_tenant_id, input_membership_id, selected_program_id, selected_version_id,
      input_as_of, recorded_at
    );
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
      SELECT item.ordinality::integer AS benefit_index
      FROM public.tier_definition definition
      CROSS JOIN LATERAL jsonb_array_elements(definition.benefits -> 'rewardGrants')
        WITH ORDINALITY item(value, ordinality)
      WHERE definition.tenant_id = input_tenant_id AND definition.id = selected_tier_id
      ORDER BY item.ordinality
    LOOP
      PERFORM public.fideleo_insert_tier_reward_grant(
        new_assignment_id, benefit.benefit_index, gen_random_uuid(), input_as_of,
        input_actor_ref, input_request_id, command_id, event_id, recorded_at
      );
    END LOOP;
  END IF;

  PERFORM public.fideleo_schedule_next_tier_reevaluation(
    input_tenant_id, input_membership_id, selected_program_id, selected_version_id,
    input_as_of, recorded_at
  );
  RETURN QUERY SELECT true, selected_program_id, selected_version_id, selected_tier_id, units;
END;
$$;

CREATE FUNCTION fideleo_seed_tier_reevaluation_backfill(
  input_now timestamptz,
  input_limit integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  cursor_row public.tier_reevaluation_backfill%ROWTYPE;
  candidate record;
  selected_program_id uuid;
  selected_version_id uuid;
  inspected integer := 0;
  scheduled integer := 0;
BEGIN
  SELECT * INTO cursor_row
  FROM public.tier_reevaluation_backfill
  WHERE singleton
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR cursor_row.completed THEN RETURN 0; END IF;

  FOR candidate IN
    SELECT membership.tenant_id, membership.id AS membership_id
    FROM public.membership membership
    WHERE membership.status = 'ACTIVE'
      AND (
        cursor_row.after_tenant_id IS NULL
        OR (membership.tenant_id, membership.id) >
           (cursor_row.after_tenant_id, cursor_row.after_membership_id)
      )
    ORDER BY membership.tenant_id, membership.id
    LIMIT input_limit
  LOOP
    inspected := inspected + 1;
    cursor_row.after_tenant_id := candidate.tenant_id;
    cursor_row.after_membership_id := candidate.membership_id;
    selected_program_id := NULL;
    selected_version_id := NULL;

    SELECT version.program_id, version.id
    INTO selected_program_id, selected_version_id
    FROM public.program_version version
    JOIN public.loyalty_program program
      ON program.tenant_id = version.tenant_id AND program.id = version.program_id
    WHERE version.tenant_id = candidate.tenant_id
      AND program.status = 'ACTIVE'
      AND version.status IN ('PUBLISHED', 'RETIRED')
      AND version.published_at <= input_now
      AND version.effective_from <= input_now
      AND (version.retired_at IS NULL OR input_now < version.retired_at)
      AND EXISTS (
        SELECT 1 FROM public.tier_definition definition
        WHERE definition.tenant_id = version.tenant_id
          AND definition.program_version_id = version.id
      )
    ORDER BY version.published_at DESC, version.effective_from DESC,
      version.version DESC, version.id
    LIMIT 1;

    IF selected_version_id IS NOT NULL THEN
      INSERT INTO public.tier_reevaluation_state(
        tenant_id, membership_id, program_id, program_version_id,
        next_reevaluation_at, updated_at
      ) VALUES (
        candidate.tenant_id, candidate.membership_id, selected_program_id,
        selected_version_id, input_now, input_now
      )
      ON CONFLICT (tenant_id, membership_id) DO UPDATE SET
        program_id = EXCLUDED.program_id,
        program_version_id = EXCLUDED.program_version_id,
        next_reevaluation_at = LEAST(
          COALESCE(public.tier_reevaluation_state.next_reevaluation_at, EXCLUDED.next_reevaluation_at),
          EXCLUDED.next_reevaluation_at
        ),
        updated_at = EXCLUDED.updated_at;
      scheduled := scheduled + 1;
    END IF;
  END LOOP;

  UPDATE public.tier_reevaluation_backfill
  SET after_tenant_id = cursor_row.after_tenant_id,
      after_membership_id = cursor_row.after_membership_id,
      completed = inspected < input_limit,
      updated_at = input_now
  WHERE singleton;
  RETURN scheduled;
END;
$$;

CREATE FUNCTION fideleo_process_due_tier_reevaluations(
  input_now timestamptz,
  input_limit integer
)
RETURNS TABLE(claimed integer, changed integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  candidate record;
  transition record;
  claimed_count integer := 0;
  changed_count integer := 0;
BEGIN
  IF session_user <> 'fideleo_worker' OR input_now IS NULL OR input_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Tier reevaluation batch is invalid.' USING ERRCODE = 'P4201';
  END IF;

  PERFORM public.fideleo_seed_tier_reevaluation_backfill(input_now, input_limit);

  FOR candidate IN
    SELECT state.tenant_id, state.membership_id
    FROM public.tier_reevaluation_state state
    WHERE state.next_reevaluation_at IS NOT NULL
      AND state.next_reevaluation_at <= input_now
    ORDER BY state.next_reevaluation_at, state.tenant_id, state.membership_id
    LIMIT input_limit
  LOOP
    PERFORM set_config('app.tenant_id', candidate.tenant_id::text, true);
    PERFORM set_config('app.customer_id', '', true);

    -- Match the business lock order: Membership is always the first mutable row lock.
    PERFORM 1
    FROM public.membership
    WHERE tenant_id = candidate.tenant_id AND id = candidate.membership_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.tier_reevaluation_state state
      WHERE state.tenant_id = candidate.tenant_id
        AND state.membership_id = candidate.membership_id
        AND state.next_reevaluation_at IS NOT NULL
        AND state.next_reevaluation_at <= input_now
    ) THEN CONTINUE; END IF;

    SELECT * INTO transition
    FROM public.fideleo_reevaluate_membership_tier(
      candidate.tenant_id,
      candidate.membership_id,
      input_now,
      'system:tier-reevaluation-worker',
      gen_random_uuid()
    );
    claimed_count := claimed_count + 1;
    IF transition.changed THEN changed_count := changed_count + 1; END IF;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);
  RETURN QUERY SELECT claimed_count, changed_count;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_tier_rank_text_valid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_tier_threshold_text_valid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_insert_tier_reward_grant(
  uuid,integer,uuid,timestamptz,text,uuid,uuid,uuid,timestamptz
) FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_schedule_next_tier_reevaluation(
  uuid,uuid,uuid,uuid,timestamptz,timestamptz
) FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_seed_tier_reevaluation_backfill(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_process_due_tier_reevaluations(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_process_due_tier_reevaluations(timestamptz,integer)
  TO fideleo_worker;

ALTER ROLE fideleo_worker NOSUPERUSER NOBYPASSRLS;
