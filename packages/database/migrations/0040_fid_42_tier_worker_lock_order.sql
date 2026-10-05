-- FID-42 concurrency correction after merged FID-46 migration 0038.
-- Version 0039 is reserved for the separate FID-46 tier-history freshness correction.
-- Keep preparation and evaluation in separate committed worker statements.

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
  interrupted boolean := false;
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
    -- Every writer takes Membership before reevaluation state. Do not skip past a busy
    -- member in this persistent cursor: it must be retried after the owner commits.
    PERFORM 1 FROM public.membership membership
    WHERE membership.tenant_id = candidate.tenant_id AND membership.id = candidate.membership_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      interrupted := true;
      EXIT;
    END IF;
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
      -- Publication holds Program/Version before resetting the backfill singleton.
      -- Never wait on those rows while holding that singleton, including implicit FK locks.
      BEGIN
        PERFORM 1 FROM public.loyalty_program
        WHERE tenant_id = candidate.tenant_id AND id = selected_program_id
        FOR KEY SHARE NOWAIT;
        PERFORM 1 FROM public.program_version
        WHERE tenant_id = candidate.tenant_id AND id = selected_version_id
        FOR KEY SHARE NOWAIT;
      EXCEPTION WHEN lock_not_available THEN
        interrupted := true;
      END;
      IF interrupted THEN EXIT; END IF;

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
    inspected := inspected + 1;
    cursor_row.after_tenant_id := candidate.tenant_id;
    cursor_row.after_membership_id := candidate.membership_id;
  END LOOP;

  UPDATE public.tier_reevaluation_backfill
  SET after_tenant_id = cursor_row.after_tenant_id,
      after_membership_id = cursor_row.after_membership_id,
      completed = NOT interrupted AND inspected < input_limit,
      updated_at = input_now
  WHERE singleton;
  RETURN scheduled;
END;
$$;

CREATE FUNCTION fideleo_prepare_tier_reevaluations(input_now timestamptz, input_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF session_user <> 'fideleo_worker' OR input_now IS NULL
    OR input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Tier reevaluation batch is invalid.' USING ERRCODE = 'P4201';
  END IF;
  RETURN public.fideleo_seed_tier_reevaluation_backfill(input_now, input_limit);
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
  IF session_user <> 'fideleo_worker' OR input_now IS NULL
    OR input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Tier reevaluation batch is invalid.' USING ERRCODE = 'P4201';
  END IF;

  -- Preparation commits separately before this call. Holding the backfill singleton here
  -- would invert the Program/Version -> singleton lock order used by publication.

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

REVOKE ALL ON FUNCTION fideleo_seed_tier_reevaluation_backfill(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_prepare_tier_reevaluations(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_process_due_tier_reevaluations(timestamptz,integer)
  FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_prepare_tier_reevaluations(timestamptz,integer),
  fideleo_process_due_tier_reevaluations(timestamptz,integer) TO fideleo_worker;
