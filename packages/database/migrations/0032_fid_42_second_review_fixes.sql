-- FID-42 second review fixes are additive because 0030 and 0031 have already been applied.

CREATE FUNCTION fideleo_reset_tier_backfill_on_program_publication()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status = 'PUBLISHED' AND OLD.status = 'DRAFT' THEN
    UPDATE public.tier_reevaluation_backfill
    SET after_tenant_id = NULL,
        after_membership_id = NULL,
        completed = false,
        updated_at = clock_timestamp()
    WHERE singleton;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER program_version_reset_tier_backfill
AFTER UPDATE OF status ON program_version
FOR EACH ROW EXECUTE FUNCTION fideleo_reset_tier_backfill_on_program_publication();

CREATE OR REPLACE FUNCTION fideleo_insert_tier_reward_grant(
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
  assignment_tenant_id uuid;
  assignment_membership_id uuid;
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

  -- Preserve the FID-42 lock order even for a direct defensive invocation: Membership first.
  SELECT candidate.tenant_id, candidate.membership_id
  INTO assignment_tenant_id, assignment_membership_id
  FROM public.tier_assignment candidate
  WHERE candidate.tenant_id = public.fideleo_current_tenant_id()
    AND candidate.id = input_assignment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tier reward benefit is unavailable.' USING ERRCODE = 'P4201';
  END IF;

  PERFORM 1
  FROM public.membership membership
  WHERE membership.tenant_id = assignment_tenant_id
    AND membership.id = assignment_membership_id
    AND membership.status = 'ACTIVE'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership is not eligible for a reward grant.' USING ERRCODE = 'P3502';
  END IF;

  SELECT locked_assignment.*
  INTO assignment
  FROM public.tier_assignment locked_assignment
  JOIN public.tier_definition definition
    ON definition.tenant_id = locked_assignment.tenant_id
   AND definition.id = locked_assignment.tier_definition_id
   AND definition.program_version_id = locked_assignment.program_version_id
  WHERE locked_assignment.tenant_id = assignment_tenant_id
    AND locked_assignment.membership_id = assignment_membership_id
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
  membership_status text; units bigint; active_assignment public.tier_assignment%ROWTYPE;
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
  -- -> reevaluation state. The locked status is the eligibility source for tier benefits.
  SELECT membership.status INTO membership_status
  FROM public.membership membership
  WHERE membership.tenant_id = input_tenant_id AND membership.id = input_membership_id
  FOR UPDATE;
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

  -- Tier history is maintained for every Membership status. Benefits are granted only when the
  -- Membership is ACTIVE at the transition, so Activity/RETURN transactions never fail merely
  -- because the Membership was suspended or closed after the reevaluation was scheduled.
  IF selected_tier_id IS NOT NULL AND membership_status = 'ACTIVE' THEN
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

CREATE OR REPLACE FUNCTION fideleo_seed_tier_reevaluation_backfill(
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
    WHERE (
        membership.status = 'ACTIVE'
        OR EXISTS (
          SELECT 1
          FROM public.tier_assignment assignment
          WHERE assignment.tenant_id = membership.tenant_id
            AND assignment.membership_id = membership.id
            AND assignment.ends_at IS NULL
        )
      )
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
    ORDER BY version.published_at DESC, version.effective_from DESC,
      version.version DESC, version.id
    LIMIT 1;

    -- Versions without tiers are deliberately scheduled: reevaluation closes any assignment
    -- left active by the formerly published version and converges the materialized projection.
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

CREATE OR REPLACE FUNCTION fideleo_process_due_tier_reevaluations(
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
  locked_membership_status text;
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

    -- Re-read the Membership status while taking the first mutable lock. Reevaluation uses the
    -- same locked value to decide benefit eligibility and still materializes inactive members.
    SELECT membership.status INTO locked_membership_status
    FROM public.membership membership
    WHERE membership.tenant_id = candidate.tenant_id
      AND membership.id = candidate.membership_id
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

REVOKE ALL ON FUNCTION fideleo_reset_tier_backfill_on_program_publication() FROM PUBLIC;

-- Reassert the intentionally narrow execution surface after replacing the functions.
REVOKE ALL ON FUNCTION fideleo_insert_tier_reward_grant(
  uuid,integer,uuid,timestamptz,text,uuid,uuid,uuid,timestamptz
) FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_seed_tier_reevaluation_backfill(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_process_due_tier_reevaluations(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_process_due_tier_reevaluations(timestamptz,integer)
  TO fideleo_worker;

ALTER ROLE fideleo_worker NOSUPERUSER NOBYPASSRLS;
