-- FID-44: streaks are projections of ACCEPTED Activities in the IANA calendar of the
-- Activity's immutable ProgramVersion. received_at is used only for the 48-hour late policy.

CREATE TABLE streak_rule (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  program_version_id uuid NOT NULL,
  name text NOT NULL CHECK (
    char_length(name) BETWEEN 1 AND 120 AND name = btrim(name) AND name !~ '[[:cntrl:]]'
  ),
  period text NOT NULL CHECK (period IN ('DAILY', 'WEEKLY')),
  timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 100),
  target_periods integer NOT NULL CHECK (target_periods > 0),
  bonus_units bigint NOT NULL CHECK (bonus_units >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT streak_rule_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_rule_program_version_fkey FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_rule_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX streak_rule_version_idx ON streak_rule (tenant_id, program_version_id, id);

CREATE TABLE streak_progress (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  streak_rule_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  longest_streak integer NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
  last_successful_period_start_local date,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT streak_progress_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_progress_scope_key UNIQUE (tenant_id, streak_rule_id, membership_id),
  CONSTRAINT streak_progress_rule_fkey FOREIGN KEY (tenant_id, streak_rule_id)
    REFERENCES streak_rule(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_progress_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_progress_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX streak_progress_membership_idx
  ON streak_progress (tenant_id, membership_id, updated_at DESC, id);

CREATE TABLE streak_period (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  streak_progress_id uuid NOT NULL,
  period_start_local date NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  success boolean NOT NULL DEFAULT false,
  consecutive_successes integer NOT NULL DEFAULT 0 CHECK (consecutive_successes >= 0),
  series_started_on date,
  first_succeeded_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT streak_period_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_period_scope_key UNIQUE (
    tenant_id, streak_progress_id, period_start_local
  ),
  CONSTRAINT streak_period_progress_fkey FOREIGN KEY (tenant_id, streak_progress_id)
    REFERENCES streak_progress(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_period_bounds_check CHECK (ends_at > starts_at),
  CONSTRAINT streak_period_projection_check CHECK (
    (success AND consecutive_successes > 0 AND series_started_on IS NOT NULL
      AND first_succeeded_at IS NOT NULL AND invalidated_at IS NULL)
    OR (NOT success AND consecutive_successes = 0 AND series_started_on IS NULL)
  ),
  CONSTRAINT streak_period_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX streak_period_history_idx
  ON streak_period (tenant_id, streak_progress_id, period_start_local DESC, id);
CREATE INDEX streak_period_success_idx
  ON streak_period (tenant_id, streak_progress_id, period_start_local)
  WHERE success;

CREATE TABLE streak_contribution (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  streak_period_id uuid NOT NULL,
  activity_id uuid NOT NULL,
  activity_reversal_id uuid,
  kind text NOT NULL CHECK (kind IN ('ACTIVITY', 'REVERSAL')),
  quantity integer NOT NULL CHECK (quantity BETWEEN -1 AND 1),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  CONSTRAINT streak_contribution_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_contribution_period_fkey FOREIGN KEY (tenant_id, streak_period_id)
    REFERENCES streak_period(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_contribution_activity_fkey FOREIGN KEY (tenant_id, activity_id)
    REFERENCES activity(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_contribution_reversal_fkey FOREIGN KEY (tenant_id, activity_reversal_id)
    REFERENCES activity_reversal(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_contribution_shape_check CHECK (
    (kind = 'ACTIVITY' AND activity_reversal_id IS NULL AND quantity = 1)
    OR (kind = 'REVERSAL' AND activity_reversal_id IS NOT NULL AND quantity IN (-1, 0))
  ),
  CONSTRAINT streak_contribution_timestamps_check CHECK (recorded_at >= occurred_at)
);

CREATE UNIQUE INDEX streak_contribution_one_activity_idx
  ON streak_contribution (tenant_id, streak_period_id, activity_id)
  WHERE kind = 'ACTIVITY';
CREATE UNIQUE INDEX streak_contribution_one_reversal_idx
  ON streak_contribution (tenant_id, streak_period_id, activity_reversal_id)
  WHERE kind = 'REVERSAL';
CREATE INDEX streak_contribution_activity_idx
  ON streak_contribution (tenant_id, activity_id, streak_period_id);

CREATE TABLE streak_completion (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  streak_progress_id uuid NOT NULL,
  achieved_period_id uuid NOT NULL,
  series_started_on date NOT NULL,
  achieved_on date NOT NULL,
  target_periods integer NOT NULL CHECK (target_periods > 0),
  membership_status text NOT NULL CHECK (membership_status IN ('ACTIVE', 'SUSPENDED', 'CLOSED')),
  bonus_units_granted bigint NOT NULL CHECK (bonus_units_granted >= 0),
  bonus_ledger_entry_id uuid,
  completed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT streak_completion_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_completion_period_key UNIQUE (tenant_id, achieved_period_id),
  CONSTRAINT streak_completion_progress_fkey FOREIGN KEY (tenant_id, streak_progress_id)
    REFERENCES streak_progress(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_completion_period_fkey FOREIGN KEY (tenant_id, achieved_period_id)
    REFERENCES streak_period(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_completion_ledger_fkey FOREIGN KEY (tenant_id, bonus_ledger_entry_id)
    REFERENCES ledger_entry(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_completion_bonus_check CHECK (
    (bonus_units_granted = 0 AND bonus_ledger_entry_id IS NULL)
    OR (bonus_units_granted > 0 AND bonus_ledger_entry_id IS NOT NULL AND membership_status = 'ACTIVE')
  ),
  CONSTRAINT streak_completion_timestamps_check CHECK (created_at >= completed_at)
);

CREATE INDEX streak_completion_progress_idx
  ON streak_completion (tenant_id, streak_progress_id, achieved_on, id);

CREATE TABLE streak_late_review (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  streak_rule_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  activity_id uuid NOT NULL,
  period_start_local date NOT NULL,
  period_ends_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status = 'PENDING'),
  reason text NOT NULL CHECK (reason = 'RECEIVED_AFTER_48_HOURS'),
  created_at timestamptz NOT NULL,
  CONSTRAINT streak_late_review_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_late_review_activity_key UNIQUE (tenant_id, streak_rule_id, activity_id),
  CONSTRAINT streak_late_review_rule_fkey FOREIGN KEY (tenant_id, streak_rule_id)
    REFERENCES streak_rule(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_late_review_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_late_review_activity_fkey FOREIGN KEY (tenant_id, activity_id)
    REFERENCES activity(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_late_review_policy_check CHECK (
    received_at > period_ends_at + interval '48 hours' AND created_at >= received_at
  )
);

CREATE INDEX streak_late_review_membership_idx
  ON streak_late_review (tenant_id, membership_id, status, received_at DESC, id DESC);

CREATE TABLE streak_period_transition (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  streak_progress_id uuid NOT NULL,
  streak_period_id uuid NOT NULL,
  activity_id uuid NOT NULL,
  activity_reversal_id uuid,
  from_success boolean NOT NULL,
  to_success boolean NOT NULL,
  consecutive_successes integer NOT NULL CHECK (consecutive_successes >= 0),
  changed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT streak_period_transition_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT streak_period_transition_progress_fkey FOREIGN KEY (tenant_id, streak_progress_id)
    REFERENCES streak_progress(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_period_transition_period_fkey FOREIGN KEY (tenant_id, streak_period_id)
    REFERENCES streak_period(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_period_transition_activity_fkey FOREIGN KEY (tenant_id, activity_id)
    REFERENCES activity(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_period_transition_reversal_fkey FOREIGN KEY (tenant_id, activity_reversal_id)
    REFERENCES activity_reversal(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT streak_period_transition_change_check CHECK (from_success <> to_success),
  CONSTRAINT streak_period_transition_timestamps_check CHECK (created_at >= changed_at)
);

CREATE INDEX streak_period_transition_progress_idx
  ON streak_period_transition (tenant_id, streak_progress_id, changed_at DESC, id DESC);

CREATE FUNCTION fideleo_streak_period_bounds(
  input_instant timestamptz, input_timezone text, input_period text
)
RETURNS TABLE (period_start_local date, starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  WITH local_period AS (
    SELECT CASE input_period
      WHEN 'DAILY' THEN timezone(input_timezone, input_instant)::date
      WHEN 'WEEKLY' THEN date_trunc('week', timezone(input_timezone, input_instant))::date
    END AS local_start
  )
  SELECT local_start,
    timezone(input_timezone, local_start::timestamp),
    timezone(input_timezone, (local_start + CASE input_period
      WHEN 'DAILY' THEN 1 ELSE 7 END)::timestamp)
  FROM local_period WHERE local_start IS NOT NULL
$$;

CREATE FUNCTION fideleo_streak_nonnegative_bigint_text_valid(input_value text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT input_value ~ '^(0|[1-9][0-9]*)$'
    AND (char_length(input_value) < 19
      OR (char_length(input_value) = 19 AND input_value <= '9223372036854775807'))
$$;

CREATE FUNCTION fideleo_streak_definition_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE version_status text; version_timezone text;
BEGIN
  SELECT status, timezone INTO version_status, version_timezone FROM public.program_version
  WHERE tenant_id=COALESCE(NEW.tenant_id,OLD.tenant_id)
    AND id=COALESCE(NEW.program_version_id,OLD.program_version_id);
  IF TG_OP='DELETE' THEN
    IF version_status<>'DRAFT' THEN
      RAISE EXCEPTION 'Published streak rules are immutable.' USING ERRCODE='P4402';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.timezone IS DISTINCT FROM version_timezone
    OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=NEW.timezone)
  THEN RAISE EXCEPTION 'Streak timezone must match its ProgramVersion.' USING ERRCODE='P4401'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.program_version_id IS DISTINCT FROM OLD.program_version_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at)
  THEN RAISE EXCEPTION 'Streak identifiers are immutable.' USING ERRCODE='P4401'; END IF;
  IF TG_OP='UPDATE' AND version_status<>'DRAFT' THEN
    RAISE EXCEPTION 'Published streak rules are immutable.' USING ERRCODE='P4402';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER streak_definition_guard BEFORE INSERT OR UPDATE OR DELETE ON streak_rule
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_definition_guard();

CREATE FUNCTION fideleo_streak_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Streak history is append-only.' USING ERRCODE='P4401';
END;
$$;
CREATE TRIGGER streak_contribution_append_only BEFORE UPDATE OR DELETE ON streak_contribution
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_append_only();
CREATE TRIGGER streak_completion_append_only BEFORE UPDATE OR DELETE ON streak_completion
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_append_only();
CREATE TRIGGER streak_late_review_append_only BEFORE UPDATE OR DELETE ON streak_late_review
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_append_only();
CREATE TRIGGER streak_transition_append_only BEFORE UPDATE OR DELETE ON streak_period_transition
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_append_only();

CREATE FUNCTION fideleo_streak_progress_identifiers_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.streak_rule_id IS DISTINCT FROM OLD.streak_rule_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
  THEN RAISE EXCEPTION 'Streak projection identity is immutable.' USING ERRCODE='P4401'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER streak_progress_identifiers_guard BEFORE UPDATE OR DELETE ON streak_progress
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_progress_identifiers_guard();

CREATE FUNCTION fideleo_streak_period_identifiers_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.streak_progress_id IS DISTINCT FROM OLD.streak_progress_id
    OR NEW.period_start_local IS DISTINCT FROM OLD.period_start_local
    OR NEW.starts_at IS DISTINCT FROM OLD.starts_at OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
    OR OLD.first_succeeded_at IS NOT NULL AND NEW.first_succeeded_at IS DISTINCT FROM OLD.first_succeeded_at
  THEN RAISE EXCEPTION 'Streak projection identity is immutable.' USING ERRCODE='P4401'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER streak_period_identifiers_guard BEFORE UPDATE OR DELETE ON streak_period
FOR EACH ROW EXECUTE FUNCTION fideleo_streak_period_identifiers_guard();

ALTER TABLE streak_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_rule FORCE ROW LEVEL SECURITY;
ALTER TABLE streak_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_progress FORCE ROW LEVEL SECURITY;
ALTER TABLE streak_period ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_period FORCE ROW LEVEL SECURITY;
ALTER TABLE streak_contribution ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_contribution FORCE ROW LEVEL SECURITY;
ALTER TABLE streak_completion ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_completion FORCE ROW LEVEL SECURITY;
ALTER TABLE streak_late_review ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_late_review FORCE ROW LEVEL SECURITY;
ALTER TABLE streak_period_transition ENABLE ROW LEVEL SECURITY;
ALTER TABLE streak_period_transition FORCE ROW LEVEL SECURITY;

CREATE POLICY streak_rule_business_policy ON streak_rule USING (
  public.fideleo_current_customer_id() IS NULL AND tenant_id=public.fideleo_current_tenant_id()
) WITH CHECK (
  public.fideleo_current_customer_id() IS NULL AND tenant_id=public.fideleo_current_tenant_id()
);
CREATE POLICY streak_progress_business_policy ON streak_progress USING (
  public.fideleo_current_customer_id() IS NULL AND tenant_id=public.fideleo_current_tenant_id()
) WITH CHECK (
  public.fideleo_current_customer_id() IS NULL AND tenant_id=public.fideleo_current_tenant_id()
);
CREATE POLICY streak_period_business_policy ON streak_period USING (
  public.fideleo_current_customer_id() IS NULL AND tenant_id=public.fideleo_current_tenant_id()
) WITH CHECK (
  public.fideleo_current_customer_id() IS NULL AND tenant_id=public.fideleo_current_tenant_id()
);

REVOKE ALL ON streak_rule,streak_progress,streak_period,streak_contribution,streak_completion,
  streak_late_review,streak_period_transition FROM PUBLIC,fideleo_app,fideleo_worker;
GRANT SELECT ON streak_rule,streak_progress,streak_period TO fideleo_app;

CREATE FUNCTION fideleo_validate_streaks_for_publication()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.status='PUBLISHED' AND OLD.status='DRAFT' AND EXISTS (
    SELECT 1 FROM public.streak_rule rule
    WHERE rule.tenant_id=NEW.tenant_id AND rule.program_version_id=NEW.id
      AND rule.timezone IS DISTINCT FROM NEW.timezone
  ) THEN RAISE EXCEPTION 'Streak timezone must match its ProgramVersion.' USING ERRCODE='P4401'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER streak_publication_validation BEFORE UPDATE OF status ON program_version
FOR EACH ROW EXECUTE FUNCTION fideleo_validate_streaks_for_publication();

CREATE FUNCTION fideleo_replace_streak_rules(
  input_tenant_id uuid,input_program_id uuid,input_program_version_id uuid,
  input_rules jsonb,input_now timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE item jsonb; version_timezone text;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_now IS NULL OR jsonb_typeof(input_rules)<>'array'
    OR jsonb_array_length(input_rules)>100
  THEN RAISE EXCEPTION 'Streak scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  PERFORM 1 FROM public.loyalty_program WHERE tenant_id=input_tenant_id
    AND id=input_program_id AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty program was not found.' USING ERRCODE='P4404'; END IF;
  SELECT timezone INTO version_timezone FROM public.program_version
  WHERE tenant_id=input_tenant_id AND program_id=input_program_id
    AND id=input_program_version_id AND status='DRAFT' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a DRAFT can configure streak rules.' USING ERRCODE='P4402'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(input_rules) value LOOP
    IF jsonb_typeof(item)<>'object'
      OR (item-ARRAY['id','name','period','timezone','targetPeriods','bonusUnits']::text[])<>'{}'::jsonb
      OR NOT item?&ARRAY['id','name','period','timezone','targetPeriods','bonusUnits']
      OR (item->>'id')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR item->>'name' IS NULL OR char_length(item->>'name') NOT BETWEEN 1 AND 120
      OR item->>'name' IS DISTINCT FROM btrim(item->>'name') OR item->>'name'~'[[:cntrl:]]'
      OR item->>'period' NOT IN ('DAILY','WEEKLY')
      OR item->>'timezone' IS DISTINCT FROM version_timezone
      OR jsonb_typeof(item->'targetPeriods')<>'number'
      OR (item->>'targetPeriods')!~'^[1-9][0-9]{0,9}$'
      OR (item->>'targetPeriods')::numeric>2147483647
      OR NOT public.fideleo_streak_nonnegative_bigint_text_valid(item->>'bonusUnits')
    THEN RAISE EXCEPTION 'Streak rule input is invalid.' USING ERRCODE='P4401'; END IF;
  END LOOP;
  DELETE FROM public.streak_rule WHERE tenant_id=input_tenant_id
    AND program_version_id=input_program_version_id;
  INSERT INTO public.streak_rule(id,tenant_id,program_version_id,name,period,timezone,
    target_periods,bonus_units,created_at,updated_at)
  SELECT (value->>'id')::uuid,input_tenant_id,input_program_version_id,value->>'name',
    value->>'period',value->>'timezone',(value->>'targetPeriods')::integer,
    (value->>'bonusUnits')::bigint,input_now,input_now
  FROM jsonb_array_elements(input_rules) value;
END;
$$;

CREATE FUNCTION fideleo_recompute_streak_projection(
  input_tenant_id uuid,input_progress_id uuid,input_period text,input_recorded_at timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  WITH ordered AS (
    SELECT period.id,period.period_start_local,
      CASE WHEN lag(period.period_start_local) OVER (ORDER BY period.period_start_local)
        = period.period_start_local-CASE input_period WHEN 'DAILY' THEN 1 ELSE 7 END
        THEN 0 ELSE 1 END AS new_series
    FROM public.streak_period period
    WHERE period.tenant_id=input_tenant_id AND period.streak_progress_id=input_progress_id
      AND period.success
  ), grouped AS (
    SELECT ordered.*,
      sum(new_series) OVER (ORDER BY period_start_local) AS series_number
    FROM ordered
  ), projected AS (
    SELECT grouped.id,min(period_start_local) OVER (PARTITION BY series_number) AS series_started_on,
      row_number() OVER (PARTITION BY series_number ORDER BY period_start_local)::integer AS consecutive
    FROM grouped
  )
  UPDATE public.streak_period period SET consecutive_successes=projected.consecutive,
    series_started_on=projected.series_started_on,updated_at=input_recorded_at
  FROM projected WHERE period.id=projected.id AND (
    period.consecutive_successes IS DISTINCT FROM projected.consecutive
    OR period.series_started_on IS DISTINCT FROM projected.series_started_on);

  UPDATE public.streak_progress progress SET
    longest_streak=COALESCE((SELECT max(period.consecutive_successes)
      FROM public.streak_period period WHERE period.tenant_id=input_tenant_id
        AND period.streak_progress_id=input_progress_id AND period.success),0),
    last_successful_period_start_local=(SELECT max(period.period_start_local)
      FROM public.streak_period period WHERE period.tenant_id=input_tenant_id
        AND period.streak_progress_id=input_progress_id AND period.success),
    updated_at=input_recorded_at
  WHERE progress.tenant_id=input_tenant_id AND progress.id=input_progress_id;
END;
$$;

CREATE FUNCTION fideleo_record_streak_transition(
  input_tenant_id uuid,input_progress_id uuid,input_period_id uuid,input_activity_id uuid,
  input_reversal_id uuid,input_from_success boolean,input_to_success boolean,
  input_actor_ref text,input_request_id uuid,input_recorded_at timestamptz,input_bonus_entry_id uuid
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE transition_id uuid:=gen_random_uuid(); command_id uuid:=gen_random_uuid();
  progress_row public.streak_progress%ROWTYPE; period_row public.streak_period%ROWTYPE;
  rule_id uuid; version_id uuid;
BEGIN
  UPDATE public.streak_progress SET revision=revision+1,updated_at=input_recorded_at
  WHERE tenant_id=input_tenant_id AND id=input_progress_id RETURNING * INTO progress_row;
  SELECT * INTO period_row FROM public.streak_period WHERE tenant_id=input_tenant_id AND id=input_period_id;
  SELECT rule.id,rule.program_version_id INTO rule_id,version_id FROM public.streak_rule rule
  WHERE rule.tenant_id=input_tenant_id AND rule.id=progress_row.streak_rule_id;
  INSERT INTO public.streak_period_transition(id,tenant_id,streak_progress_id,streak_period_id,
    activity_id,activity_reversal_id,from_success,to_success,consecutive_successes,changed_at,created_at)
  VALUES(transition_id,input_tenant_id,input_progress_id,input_period_id,input_activity_id,
    input_reversal_id,input_from_success,input_to_success,period_row.consecutive_successes,
    input_recorded_at,input_recorded_at);
  INSERT INTO public.idempotency_record(id,tenant_id,command_name,idempotency_key,request_hash,status,
    reservation_token,result,created_at,updated_at,completed_at)
  VALUES(command_id,input_tenant_id,'streak.period.change.v1',transition_id::text,
    repeat(replace(transition_id::text,'-',''),2),'COMPLETED',gen_random_uuid(),
    jsonb_build_object('transitionId',transition_id),input_recorded_at,input_recorded_at,input_recorded_at);
  INSERT INTO public.outbox_event(id,tenant_id,idempotency_record_id,event_type,event_version,
    aggregate_type,aggregate_id,aggregate_version,occurred_at,recorded_at,correlation_id,
    causation_id,actor_ref,payload,created_at)
  VALUES(gen_random_uuid(),input_tenant_id,command_id,'streak.changed',1,'membership-streak',
    input_progress_id,progress_row.revision,input_recorded_at,input_recorded_at,input_request_id,
    NULL,input_actor_ref,jsonb_build_object('streakRuleId',rule_id,
      'streakProgressId',input_progress_id,'streakPeriodId',input_period_id,
      'membershipId',progress_row.membership_id,'programVersionId',version_id,
      'periodStartLocal',period_row.period_start_local,'success',input_to_success,
      'consecutiveSuccesses',period_row.consecutive_successes,
      'seriesStartedOn',period_row.series_started_on,'changedAt',input_recorded_at,
      'bonusLedgerEntryId',input_bonus_entry_id),input_recorded_at);
END;
$$;

CREATE FUNCTION fideleo_process_activity_streaks(
  input_tenant_id uuid,input_activity_id uuid,input_actor_ref text,input_request_id uuid
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE source_activity public.activity%ROWTYPE; source_version public.program_version%ROWTYPE;
  membership_status text; configured public.streak_rule%ROWTYPE;
  bounds record; progress_row public.streak_progress%ROWTYPE; period_row public.streak_period%ROWTYPE;
  target_period public.streak_period%ROWTYPE; completion_id uuid; bonus_entry_id uuid;
  account_id uuid; changed_count integer:=0;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_activity_id IS NULL OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Streak processing scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT * INTO source_activity FROM public.activity WHERE tenant_id=input_tenant_id
    AND id=input_activity_id AND status='ACCEPTED' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Accepted Activity was not found.' USING ERRCODE='P4403'; END IF;
  SELECT * INTO source_version FROM public.program_version WHERE tenant_id=input_tenant_id
    AND id=source_activity.program_version_id FOR KEY SHARE;
  SELECT status INTO membership_status FROM public.membership WHERE tenant_id=input_tenant_id
    AND id=source_activity.membership_id FOR UPDATE;

  FOR configured IN SELECT * FROM public.streak_rule WHERE tenant_id=input_tenant_id
    AND program_version_id=source_activity.program_version_id ORDER BY id FOR KEY SHARE
  LOOP
    SELECT * INTO bounds FROM public.fideleo_streak_period_bounds(
      source_activity.occurred_at,configured.timezone,configured.period);
    IF source_activity.received_at>bounds.ends_at+interval '48 hours' THEN
      INSERT INTO public.streak_late_review(id,tenant_id,streak_rule_id,membership_id,activity_id,
        period_start_local,period_ends_at,received_at,status,reason,created_at)
      VALUES(gen_random_uuid(),input_tenant_id,configured.id,source_activity.membership_id,
        source_activity.id,bounds.period_start_local,bounds.ends_at,source_activity.received_at,
        'PENDING','RECEIVED_AFTER_48_HOURS',source_activity.received_at)
      ON CONFLICT (tenant_id,streak_rule_id,activity_id) DO NOTHING;
      -- This immutable, tenant-scoped row is the durable audit fact. It is exposed by the
      -- projection and deliberately creates no progress, bonus or outbox transition.
      CONTINUE;
    END IF;

    INSERT INTO public.streak_progress(id,tenant_id,streak_rule_id,membership_id,longest_streak,
      last_successful_period_start_local,revision,created_at,updated_at)
    VALUES(gen_random_uuid(),input_tenant_id,configured.id,source_activity.membership_id,0,NULL,0,
      source_activity.received_at,source_activity.received_at)
    ON CONFLICT (tenant_id,streak_rule_id,membership_id) DO NOTHING;
    SELECT * INTO progress_row FROM public.streak_progress WHERE tenant_id=input_tenant_id
      AND streak_rule_id=configured.id AND membership_id=source_activity.membership_id FOR UPDATE;
    INSERT INTO public.streak_period(id,tenant_id,streak_progress_id,period_start_local,starts_at,
      ends_at,success,consecutive_successes,series_started_on,first_succeeded_at,invalidated_at,
      created_at,updated_at)
    VALUES(gen_random_uuid(),input_tenant_id,progress_row.id,bounds.period_start_local,
      bounds.starts_at,bounds.ends_at,false,0,NULL,NULL,NULL,source_activity.received_at,
      source_activity.received_at)
    ON CONFLICT (tenant_id,streak_progress_id,period_start_local) DO NOTHING;
    SELECT * INTO period_row FROM public.streak_period WHERE tenant_id=input_tenant_id
      AND streak_progress_id=progress_row.id AND period_start_local=bounds.period_start_local FOR UPDATE;
    INSERT INTO public.streak_contribution(id,tenant_id,streak_period_id,activity_id,
      activity_reversal_id,kind,quantity,occurred_at,recorded_at)
    VALUES(gen_random_uuid(),input_tenant_id,period_row.id,source_activity.id,NULL,'ACTIVITY',1,
      source_activity.occurred_at,source_activity.received_at)
    ON CONFLICT (tenant_id,streak_period_id,activity_id) WHERE kind='ACTIVITY' DO NOTHING;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF period_row.success THEN CONTINUE; END IF;
    UPDATE public.streak_period SET success=true,consecutive_successes=1,
      series_started_on=period_start_local,
      first_succeeded_at=COALESCE(first_succeeded_at,source_activity.received_at),invalidated_at=NULL,
      updated_at=source_activity.received_at WHERE id=period_row.id RETURNING * INTO period_row;
    PERFORM public.fideleo_recompute_streak_projection(input_tenant_id,progress_row.id,
      configured.period,source_activity.received_at);
    SELECT * INTO period_row FROM public.streak_period WHERE id=period_row.id;

    SELECT candidate.* INTO target_period FROM public.streak_period candidate
    WHERE candidate.tenant_id=input_tenant_id AND candidate.streak_progress_id=progress_row.id
      AND candidate.success AND candidate.series_started_on=period_row.series_started_on
      AND candidate.consecutive_successes>=configured.target_periods
    ORDER BY candidate.period_start_local LIMIT 1;
    bonus_entry_id:=NULL;
    IF target_period.id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.streak_completion completion
      JOIN public.streak_period achieved ON achieved.tenant_id=completion.tenant_id
        AND achieved.id=completion.achieved_period_id
      WHERE completion.tenant_id=input_tenant_id
        AND completion.streak_progress_id=progress_row.id
        AND achieved.success AND achieved.series_started_on=period_row.series_started_on
        AND completion.series_started_on>=period_row.series_started_on
    ) THEN
      completion_id:=gen_random_uuid();
      IF membership_status='ACTIVE' AND configured.bonus_units>0 THEN
        SELECT account.id INTO account_id FROM public.loyalty_account account
        WHERE account.tenant_id=input_tenant_id AND account.membership_id=source_activity.membership_id
          AND account.program_id=source_version.program_id AND account.unit=source_version.mode FOR UPDATE;
        IF account_id IS NULL THEN RAISE EXCEPTION 'Streak loyalty account was not found.' USING ERRCODE='P4403'; END IF;
        bonus_entry_id:=gen_random_uuid();
        PERFORM * FROM public.fideleo_post_loyalty_entry(input_tenant_id,bonus_entry_id,account_id,
          'CREDIT',configured.bonus_units,'streak:'||completion_id::text||':bonus',
          source_activity.received_at,source_activity.received_at);
      END IF;
      INSERT INTO public.streak_completion(id,tenant_id,streak_progress_id,achieved_period_id,
        series_started_on,achieved_on,target_periods,membership_status,bonus_units_granted,
        bonus_ledger_entry_id,completed_at,created_at)
      VALUES(completion_id,input_tenant_id,progress_row.id,target_period.id,
        target_period.series_started_on,target_period.period_start_local,configured.target_periods,
        membership_status,CASE WHEN bonus_entry_id IS NULL THEN 0 ELSE configured.bonus_units END,
        bonus_entry_id,source_activity.received_at,source_activity.received_at);
    END IF;
    PERFORM public.fideleo_record_streak_transition(input_tenant_id,progress_row.id,period_row.id,
      source_activity.id,NULL,false,true,input_actor_ref,input_request_id,
      source_activity.received_at,bonus_entry_id);
    changed_count:=changed_count+1;
  END LOOP;
  RETURN changed_count;
END;
$$;

CREATE FUNCTION fideleo_process_reversal_streaks(
  input_tenant_id uuid,input_reversal_id uuid,input_actor_ref text,input_request_id uuid
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE reversal public.activity_reversal%ROWTYPE; source_activity public.activity%ROWTYPE;
  item record; reversal_quantity integer; net_quantity integer; changed_count integer:=0;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_reversal_id IS NULL OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Streak reversal scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT * INTO reversal FROM public.activity_reversal WHERE tenant_id=input_tenant_id
    AND id=input_reversal_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Activity reversal was not found.' USING ERRCODE='P4403'; END IF;
  SELECT * INTO source_activity FROM public.activity WHERE tenant_id=input_tenant_id
    AND id=reversal.activity_id AND status='ACCEPTED' FOR KEY SHARE;
  FOR item IN SELECT period.id AS period_id,period.streak_progress_id,period.success,
      progress.streak_rule_id,rule.period
    FROM public.streak_contribution original
    JOIN public.streak_period period ON period.tenant_id=original.tenant_id
      AND period.id=original.streak_period_id
    JOIN public.streak_progress progress ON progress.tenant_id=period.tenant_id
      AND progress.id=period.streak_progress_id
    JOIN public.streak_rule rule ON rule.tenant_id=progress.tenant_id
      AND rule.id=progress.streak_rule_id
    WHERE original.tenant_id=input_tenant_id AND original.activity_id=source_activity.id
      AND original.kind='ACTIVITY' ORDER BY progress.id,period.id
  LOOP
    PERFORM 1 FROM public.streak_progress WHERE tenant_id=input_tenant_id
      AND id=item.streak_progress_id FOR UPDATE;
    PERFORM 1 FROM public.streak_period WHERE tenant_id=input_tenant_id
      AND id=item.period_id FOR UPDATE;
    SELECT CASE WHEN COALESCE(sum(existing.quantity),0)>=source_activity.earned_quantity
      AND NOT EXISTS (SELECT 1 FROM public.streak_contribution contribution
        WHERE contribution.tenant_id=input_tenant_id AND contribution.streak_period_id=item.period_id
          AND contribution.activity_id=source_activity.id AND contribution.kind='REVERSAL'
          AND contribution.quantity=-1) THEN -1 ELSE 0 END
    INTO reversal_quantity FROM public.activity_reversal existing
    WHERE existing.tenant_id=input_tenant_id AND existing.activity_id=source_activity.id;
    INSERT INTO public.streak_contribution(id,tenant_id,streak_period_id,activity_id,
      activity_reversal_id,kind,quantity,occurred_at,recorded_at)
    VALUES(gen_random_uuid(),input_tenant_id,item.period_id,source_activity.id,reversal.id,'REVERSAL',
      reversal_quantity,reversal.occurred_at,reversal.recorded_at)
    ON CONFLICT (tenant_id,streak_period_id,activity_reversal_id) WHERE kind='REVERSAL' DO NOTHING;
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT COALESCE(sum(quantity),0)::integer INTO net_quantity FROM public.streak_contribution
    WHERE tenant_id=input_tenant_id AND streak_period_id=item.period_id;
    IF item.success AND net_quantity<=0 THEN
      UPDATE public.streak_period SET success=false,consecutive_successes=0,series_started_on=NULL,
        invalidated_at=reversal.recorded_at,updated_at=reversal.recorded_at WHERE id=item.period_id;
      PERFORM public.fideleo_recompute_streak_projection(input_tenant_id,item.streak_progress_id,
        item.period,reversal.recorded_at);
      PERFORM public.fideleo_record_streak_transition(input_tenant_id,item.streak_progress_id,
        item.period_id,source_activity.id,reversal.id,true,false,input_actor_ref,input_request_id,
        reversal.recorded_at,NULL);
      changed_count:=changed_count+1;
    END IF;
  END LOOP;
  RETURN changed_count;
END;
$$;

-- Rebuild the projection at the caller's knowledge instant. streak_period is the
-- current, mutable fast path; the append-only contribution/transition facts are
-- authoritative for historical reads so later arrivals and reversals cannot
-- rewrite an earlier asOf response.
CREATE FUNCTION fideleo_streak_state_as_of(
  input_tenant_id uuid,input_progress_id uuid,input_period text,
  input_as_of timestamptz,input_current_period_start_local date
)
RETURNS TABLE (
  current_period_success boolean,
  latest_success_period_start_local date,
  latest_success_consecutive integer,
  latest_success_series_started_on date,
  longest_streak integer,
  last_break_period_start_local date,
  history jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH contribution_state AS (
    SELECT period.id,period.period_start_local,period.starts_at,period.ends_at,
      sum(contribution.quantity)::integer AS net_quantity
    FROM public.streak_period period
    JOIN public.streak_contribution contribution
      ON contribution.tenant_id=period.tenant_id
      AND contribution.streak_period_id=period.id
      AND contribution.recorded_at<=input_as_of
    WHERE period.tenant_id=input_tenant_id
      AND period.streak_progress_id=input_progress_id
      AND period.period_start_local<=input_current_period_start_local
    GROUP BY period.id,period.period_start_local,period.starts_at,period.ends_at
  ), transition_state AS (
    SELECT transition.streak_period_id,
      min(transition.changed_at) FILTER (WHERE transition.to_success) AS first_succeeded_at,
      max(transition.changed_at) FILTER (WHERE NOT transition.to_success) AS invalidated_at
    FROM public.streak_period_transition transition
    WHERE transition.tenant_id=input_tenant_id
      AND transition.streak_progress_id=input_progress_id
      AND transition.changed_at<=input_as_of
    GROUP BY transition.streak_period_id
  ), period_state AS (
    SELECT contribution.id,contribution.period_start_local,contribution.starts_at,
      contribution.ends_at,contribution.net_quantity>0 AS success,
      transition.first_succeeded_at,
      CASE WHEN contribution.net_quantity>0 THEN NULL ELSE transition.invalidated_at END
        AS invalidated_at
    FROM contribution_state contribution
    LEFT JOIN transition_state transition ON transition.streak_period_id=contribution.id
  ), successful_ordered AS (
    SELECT state.*,
      CASE WHEN lag(state.period_start_local) OVER (ORDER BY state.period_start_local)
        =state.period_start_local-CASE input_period WHEN 'DAILY' THEN 1 ELSE 7 END
        THEN 0 ELSE 1 END AS new_series
    FROM period_state state WHERE state.success
  ), successful_grouped AS (
    SELECT ordered.*,
      sum(ordered.new_series) OVER (ORDER BY ordered.period_start_local) AS series_number
    FROM successful_ordered ordered
  ), successful_projected AS (
    SELECT grouped.id,
      row_number() OVER (
        PARTITION BY grouped.series_number ORDER BY grouped.period_start_local
      )::integer AS consecutive_successes,
      min(grouped.period_start_local) OVER (
        PARTITION BY grouped.series_number
      ) AS series_started_on
    FROM successful_grouped grouped
  ), reconstructed AS (
    SELECT state.id,state.period_start_local,state.starts_at,state.ends_at,state.success,
      COALESCE(projected.consecutive_successes,0) AS consecutive_successes,
      projected.series_started_on,state.first_succeeded_at,state.invalidated_at
    FROM period_state state
    LEFT JOIN successful_projected projected ON projected.id=state.id
  ), latest_success AS (
    SELECT state.period_start_local,state.consecutive_successes,state.series_started_on
    FROM reconstructed state WHERE state.success
    ORDER BY state.period_start_local DESC LIMIT 1
  )
  SELECT
    COALESCE((SELECT state.success FROM reconstructed state
      WHERE state.period_start_local=input_current_period_start_local),false),
    (SELECT latest.period_start_local FROM latest_success latest),
    (SELECT latest.consecutive_successes FROM latest_success latest),
    (SELECT latest.series_started_on FROM latest_success latest),
    COALESCE((SELECT max(state.consecutive_successes)
      FROM reconstructed state WHERE state.success),0)::integer,
    (SELECT max(candidate.break_start)::date FROM (
      SELECT failed.period_start_local AS break_start
      FROM reconstructed failed
      WHERE NOT failed.success
        AND failed.period_start_local<input_current_period_start_local
      UNION ALL
      SELECT adjacent.period_start_local+
        CASE input_period WHEN 'DAILY' THEN 1 ELSE 7 END
      FROM (SELECT successful.period_start_local,
          lead(successful.period_start_local) OVER (
            ORDER BY successful.period_start_local
          ) AS following_start
        FROM reconstructed successful WHERE successful.success) adjacent
      WHERE adjacent.following_start>adjacent.period_start_local+
        CASE input_period WHEN 'DAILY' THEN 1 ELSE 7 END
      UNION ALL
      SELECT latest.period_start_local+
        CASE input_period WHEN 'DAILY' THEN 1 ELSE 7 END
      FROM latest_success latest
      WHERE latest.period_start_local<input_current_period_start_local-
        CASE input_period WHEN 'DAILY' THEN 1 ELSE 7 END
    ) candidate),
    COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'periodStartLocal',state.period_start_local,
        'startsAt',state.starts_at,'endsAt',state.ends_at,
        'success',state.success,
        'consecutiveSuccesses',state.consecutive_successes,
        'seriesStartedOn',state.series_started_on,
        'firstSucceededAt',state.first_succeeded_at,
        'invalidatedAt',state.invalidated_at
      ) ORDER BY state.period_start_local DESC)
      FROM (SELECT item.* FROM reconstructed item
        ORDER BY item.period_start_local DESC LIMIT 50) state),'[]'::jsonb)
$$;

CREATE FUNCTION fideleo_read_membership_streaks(
  input_tenant_id uuid,input_membership_id uuid,input_as_of timestamptz,input_customer_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
DECLARE selected_version_id uuid; result jsonb;
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id() OR input_as_of IS NULL
    OR (input_customer_id IS NULL AND public.fideleo_current_customer_id() IS NOT NULL)
    OR (input_customer_id IS NOT NULL
      AND input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id())
  THEN RAISE EXCEPTION 'Streak read scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  PERFORM 1 FROM public.membership membership WHERE membership.tenant_id=input_tenant_id
    AND membership.id=input_membership_id
    AND (input_customer_id IS NULL OR membership.customer_id=input_customer_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership was not found.' USING ERRCODE='P4403'; END IF;
  SELECT version.id INTO selected_version_id FROM public.program_version version
  JOIN public.loyalty_program program ON program.tenant_id=version.tenant_id
    AND program.id=version.program_id
  WHERE version.tenant_id=input_tenant_id AND program.status='ACTIVE'
    AND version.status IN ('PUBLISHED','RETIRED') AND version.published_at<=input_as_of
    AND version.effective_from<=input_as_of
    AND (version.retired_at IS NULL OR input_as_of<version.retired_at)
  ORDER BY version.published_at DESC,version.effective_from DESC,version.version DESC,version.id LIMIT 1;
  IF selected_version_id IS NULL THEN
    RAISE EXCEPTION 'Program version is unavailable.' USING ERRCODE='P4404';
  END IF;

  SELECT jsonb_build_object('membershipId',input_membership_id,
    'programVersionId',selected_version_id,'items',COALESCE(jsonb_agg(jsonb_build_object(
      'id',rule.id,'programVersionId',rule.program_version_id,'name',rule.name,'period',rule.period,
      'timezone',rule.timezone,'targetPeriods',rule.target_periods,
      'bonusUnits',rule.bonus_units::text,'currentPeriodStartLocal',bounds.period_start_local,
      'currentPeriodStartsAt',bounds.starts_at,'currentPeriodEndsAt',bounds.ends_at,
      'currentPeriodSuccess',state_info.current_period_success,
      'consecutiveSuccesses',CASE WHEN state_info.latest_success_period_start_local IS NULL THEN 0
        WHEN state_info.latest_success_period_start_local=bounds.period_start_local
          OR state_info.latest_success_period_start_local=bounds.period_start_local-
            CASE rule.period WHEN 'DAILY' THEN 1 ELSE 7 END
        THEN state_info.latest_success_consecutive ELSE 0 END,
      'longestStreak',state_info.longest_streak,
      'seriesStartedOn',CASE WHEN state_info.latest_success_period_start_local IS NULL THEN NULL
        WHEN state_info.latest_success_period_start_local=bounds.period_start_local
          OR state_info.latest_success_period_start_local=bounds.period_start_local-
            CASE rule.period WHEN 'DAILY' THEN 1 ELSE 7 END
        THEN state_info.latest_success_series_started_on ELSE NULL END,
      'lastBreakPeriodStartLocal',state_info.last_break_period_start_local,
      'pendingReviewCount',COALESCE(review_info.pending_count,0),
      'history',state_info.history,
      'lateReviews',COALESCE(review_info.items,'[]'::jsonb)) ORDER BY rule.id),'[]'::jsonb))
  INTO result
  FROM public.streak_rule rule
  CROSS JOIN LATERAL public.fideleo_streak_period_bounds(input_as_of,rule.timezone,rule.period) bounds
  LEFT JOIN public.streak_progress progress ON progress.tenant_id=rule.tenant_id
    AND progress.streak_rule_id=rule.id AND progress.membership_id=input_membership_id
  LEFT JOIN LATERAL public.fideleo_streak_state_as_of(input_tenant_id,progress.id,rule.period,
    input_as_of,bounds.period_start_local) state_info ON true
  LEFT JOIN LATERAL (SELECT
      (SELECT count(*)::integer FROM public.streak_late_review review_count
        WHERE review_count.tenant_id=rule.tenant_id AND review_count.streak_rule_id=rule.id
          AND review_count.membership_id=input_membership_id
          AND review_count.status='PENDING' AND review_count.received_at<=input_as_of) AS pending_count,
      (SELECT jsonb_agg(jsonb_build_object('id',review.id,'activityId',review.activity_id,
          'periodStartLocal',review.period_start_local,'periodEndsAt',review.period_ends_at,
          'receivedAt',review.received_at,'status',review.status)
          ORDER BY review.received_at DESC,review.id DESC)
        FROM (SELECT * FROM public.streak_late_review review_item
          WHERE review_item.tenant_id=rule.tenant_id AND review_item.streak_rule_id=rule.id
            AND review_item.membership_id=input_membership_id AND review_item.status='PENDING'
            AND review_item.received_at<=input_as_of
          ORDER BY review_item.received_at DESC,review_item.id DESC LIMIT 20) review) AS items
    ) review_info ON true
  WHERE rule.tenant_id=input_tenant_id AND rule.program_version_id=selected_version_id;
  result:=result||jsonb_build_object(
    'historicalPendingReviewCount',(SELECT count(*)::integer
      FROM public.streak_late_review review
      JOIN public.streak_rule rule ON rule.tenant_id=review.tenant_id
        AND rule.id=review.streak_rule_id
      WHERE review.tenant_id=input_tenant_id AND review.membership_id=input_membership_id
        AND review.status='PENDING' AND review.received_at<=input_as_of
        AND rule.program_version_id<>selected_version_id),
    'historicalLateReviews',COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',review.id,'streakRuleId',review.streak_rule_id,
        'programVersionId',review.program_version_id,'activityId',review.activity_id,
        'periodStartLocal',review.period_start_local,'periodEndsAt',review.period_ends_at,
        'receivedAt',review.received_at,'status',review.status)
        ORDER BY review.received_at DESC,review.id DESC)
      FROM (SELECT review_item.*,rule.program_version_id
        FROM public.streak_late_review review_item
        JOIN public.streak_rule rule ON rule.tenant_id=review_item.tenant_id
          AND rule.id=review_item.streak_rule_id
        WHERE review_item.tenant_id=input_tenant_id
          AND review_item.membership_id=input_membership_id AND review_item.status='PENDING'
          AND review_item.received_at<=input_as_of
          AND rule.program_version_id<>selected_version_id
        ORDER BY review_item.received_at DESC,review_item.id DESC LIMIT 20) review),'[]'::jsonb));
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_streak_period_bounds(timestamptz,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_streak_nonnegative_bigint_text_valid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_replace_streak_rules(uuid,uuid,uuid,jsonb,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_replace_streak_rules(uuid,uuid,uuid,jsonb,timestamptz) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_recompute_streak_projection(uuid,uuid,text,timestamptz)
  FROM PUBLIC,fideleo_app,fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_record_streak_transition(uuid,uuid,uuid,uuid,uuid,boolean,boolean,
  text,uuid,timestamptz,uuid) FROM PUBLIC,fideleo_app,fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_process_activity_streaks(uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_process_activity_streaks(uuid,uuid,text,uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_process_reversal_streaks(uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_process_reversal_streaks(uuid,uuid,text,uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_streak_state_as_of(uuid,uuid,text,timestamptz,date)
  FROM PUBLIC,fideleo_app,fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_read_membership_streaks(uuid,uuid,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_read_membership_streaks(uuid,uuid,timestamptz,uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_streak_definition_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_streak_append_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_streak_progress_identifiers_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_streak_period_identifiers_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_validate_streaks_for_publication() FROM PUBLIC;
