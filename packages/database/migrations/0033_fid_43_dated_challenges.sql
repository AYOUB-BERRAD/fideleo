-- FID-43: dated, versioned challenges. Qualification is driven exclusively by ACCEPTED
-- Activities and their append-only reversals; completion bonuses never create Activities.

CREATE FUNCTION fideleo_challenge_positive_bigint_text_valid(input_value text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT input_value ~ '^[1-9][0-9]*$'
    AND (char_length(input_value) < 19
      OR (char_length(input_value) = 19 AND input_value <= '9223372036854775807'))
$$;

CREATE FUNCTION fideleo_challenge_nonnegative_bigint_text_valid(input_value text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT input_value ~ '^(0|[1-9][0-9]*)$'
    AND (char_length(input_value) < 19
      OR (char_length(input_value) = 19 AND input_value <= '9223372036854775807'))
$$;

CREATE TABLE challenge (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  program_version_id uuid NOT NULL,
  name text NOT NULL CHECK (
    char_length(name) BETWEEN 1 AND 120 AND name = btrim(name) AND name !~ '[[:cntrl:]]'
  ),
  metric text NOT NULL CHECK (metric IN ('ACTIVITY_COUNT', 'EARNED_UNITS')),
  target bigint NOT NULL CHECK (target > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  bonus_units bigint NOT NULL CHECK (bonus_units >= 0),
  reward_version_id uuid,
  reward_expires_after_days integer CHECK (reward_expires_after_days BETWEEN 1 AND 36500),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT challenge_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT challenge_program_version_fkey FOREIGN KEY (tenant_id, program_version_id)
    REFERENCES program_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_reward_version_fkey FOREIGN KEY (tenant_id, reward_version_id)
    REFERENCES reward_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_period_check CHECK (ends_at > starts_at),
  CONSTRAINT challenge_reward_expiration_check CHECK (
    reward_version_id IS NOT NULL OR reward_expires_after_days IS NULL
  ),
  CONSTRAINT challenge_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX challenge_version_period_idx
  ON challenge (tenant_id, program_version_id, starts_at, ends_at, id);

CREATE TABLE challenge_progress (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  progress bigint NOT NULL DEFAULT 0 CHECK (progress >= 0),
  completed_at timestamptz,
  disqualified_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT challenge_progress_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT challenge_progress_scope_key UNIQUE (tenant_id, challenge_id, membership_id),
  CONSTRAINT challenge_progress_challenge_fkey FOREIGN KEY (tenant_id, challenge_id)
    REFERENCES challenge(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_progress_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_progress_state_check CHECK (
    disqualified_at IS NULL OR (completed_at IS NOT NULL AND disqualified_at >= completed_at)
  ),
  CONSTRAINT challenge_progress_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX challenge_progress_membership_idx
  ON challenge_progress (tenant_id, membership_id, updated_at DESC, id DESC);

CREATE TABLE challenge_contribution (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  challenge_progress_id uuid NOT NULL,
  activity_id uuid NOT NULL,
  activity_reversal_id uuid,
  kind text NOT NULL CHECK (kind IN ('ACTIVITY', 'REVERSAL')),
  quantity bigint NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  CONSTRAINT challenge_contribution_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT challenge_contribution_progress_fkey
    FOREIGN KEY (tenant_id, challenge_progress_id)
    REFERENCES challenge_progress(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_contribution_activity_fkey FOREIGN KEY (tenant_id, activity_id)
    REFERENCES activity(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_contribution_reversal_fkey
    FOREIGN KEY (tenant_id, activity_reversal_id)
    REFERENCES activity_reversal(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT challenge_contribution_shape_check CHECK (
    (kind = 'ACTIVITY' AND activity_reversal_id IS NULL AND quantity > 0)
    OR (kind = 'REVERSAL' AND activity_reversal_id IS NOT NULL AND quantity <= 0)
  ),
  CONSTRAINT challenge_contribution_timestamps_check CHECK (recorded_at >= occurred_at)
);

CREATE UNIQUE INDEX challenge_contribution_one_activity_idx
  ON challenge_contribution (tenant_id, challenge_progress_id, activity_id)
  WHERE kind = 'ACTIVITY';
CREATE UNIQUE INDEX challenge_contribution_one_reversal_idx
  ON challenge_contribution (tenant_id, challenge_progress_id, activity_reversal_id)
  WHERE kind = 'REVERSAL';
CREATE INDEX challenge_contribution_activity_idx
  ON challenge_contribution (tenant_id, activity_id, challenge_progress_id);

-- RewardGrant remains immutable. Revocation is a separate append-only fact and only applies to
-- challenge rights that have not already been fulfilled.
CREATE TABLE reward_grant_revocation (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  reward_grant_id uuid NOT NULL,
  challenge_progress_id uuid NOT NULL,
  activity_reversal_id uuid NOT NULL,
  revoked_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT reward_grant_revocation_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reward_grant_revocation_grant_key UNIQUE (tenant_id, reward_grant_id),
  CONSTRAINT reward_grant_revocation_progress_key UNIQUE (tenant_id, challenge_progress_id),
  CONSTRAINT reward_grant_revocation_grant_fkey FOREIGN KEY (tenant_id, reward_grant_id)
    REFERENCES reward_grant(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_grant_revocation_progress_fkey FOREIGN KEY (tenant_id, challenge_progress_id)
    REFERENCES challenge_progress(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_grant_revocation_reversal_fkey FOREIGN KEY (tenant_id, activity_reversal_id)
    REFERENCES activity_reversal(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_grant_revocation_timestamps_check CHECK (created_at >= revoked_at)
);

CREATE FUNCTION fideleo_challenge_definition_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE version_status text;
BEGIN
  SELECT status INTO version_status FROM public.program_version
  WHERE tenant_id = OLD.tenant_id AND id = OLD.program_version_id;
  IF TG_OP = 'DELETE' THEN
    IF version_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Published challenges are immutable.' USING ERRCODE = 'P4302';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.program_version_id IS DISTINCT FROM OLD.program_version_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN RAISE EXCEPTION 'Challenge identifiers are immutable.' USING ERRCODE = 'P4301'; END IF;
  IF version_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Published challenges are immutable.' USING ERRCODE = 'P4302';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER challenge_definition_guard BEFORE UPDATE OR DELETE ON challenge
FOR EACH ROW EXECUTE FUNCTION fideleo_challenge_definition_guard();

CREATE FUNCTION fideleo_challenge_history_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Challenge history is append-only.' USING ERRCODE = 'P4301';
END;
$$;
CREATE TRIGGER challenge_contribution_append_only BEFORE UPDATE OR DELETE ON challenge_contribution
FOR EACH ROW EXECUTE FUNCTION fideleo_challenge_history_append_only();
CREATE TRIGGER reward_grant_revocation_append_only BEFORE UPDATE OR DELETE ON reward_grant_revocation
FOR EACH ROW EXECUTE FUNCTION fideleo_challenge_history_append_only();

CREATE FUNCTION fideleo_challenge_progress_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.challenge_id IS DISTINCT FROM OLD.challenge_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.progress > OLD.progress AND EXISTS (
      SELECT 1 FROM public.challenge_contribution contribution
      WHERE contribution.tenant_id = OLD.tenant_id
        AND contribution.challenge_progress_id = OLD.id
        AND contribution.kind = 'REVERSAL'
        AND contribution.recorded_at = NEW.updated_at
    )
    OR OLD.completed_at IS NOT NULL AND NEW.completed_at IS DISTINCT FROM OLD.completed_at
    OR OLD.disqualified_at IS NOT NULL AND NEW.disqualified_at IS DISTINCT FROM OLD.disqualified_at
  THEN RAISE EXCEPTION 'Challenge progress history is invalid.' USING ERRCODE = 'P4301'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER challenge_progress_guard BEFORE UPDATE OR DELETE ON challenge_progress
FOR EACH ROW EXECUTE FUNCTION fideleo_challenge_progress_guard();

ALTER TABLE challenge ENABLE ROW LEVEL SECURITY;
ALTER TABLE challenge FORCE ROW LEVEL SECURITY;
ALTER TABLE challenge_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE challenge_progress FORCE ROW LEVEL SECURITY;
ALTER TABLE challenge_contribution ENABLE ROW LEVEL SECURITY;
ALTER TABLE challenge_contribution FORCE ROW LEVEL SECURITY;
ALTER TABLE reward_grant_revocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE reward_grant_revocation FORCE ROW LEVEL SECURITY;

CREATE POLICY challenge_business_policy ON challenge USING (
  public.fideleo_current_customer_id() IS NULL AND tenant_id = public.fideleo_current_tenant_id()
) WITH CHECK (
  public.fideleo_current_customer_id() IS NULL AND tenant_id = public.fideleo_current_tenant_id()
);
CREATE POLICY challenge_progress_business_policy ON challenge_progress USING (
  public.fideleo_current_customer_id() IS NULL AND tenant_id = public.fideleo_current_tenant_id()
) WITH CHECK (
  public.fideleo_current_customer_id() IS NULL AND tenant_id = public.fideleo_current_tenant_id()
);
CREATE POLICY challenge_progress_customer_policy ON challenge_progress FOR SELECT USING (
  public.fideleo_current_customer_id() IS NOT NULL
  AND tenant_id = public.fideleo_current_tenant_id()
  AND EXISTS (SELECT 1 FROM public.membership membership
    WHERE membership.tenant_id = challenge_progress.tenant_id
      AND membership.id = challenge_progress.membership_id
      AND membership.customer_id = public.fideleo_current_customer_id())
);

REVOKE ALL ON challenge, challenge_progress, challenge_contribution, reward_grant_revocation
  FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT ON challenge, challenge_progress TO fideleo_app;

CREATE FUNCTION fideleo_validate_challenges_for_publication()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE configured public.challenge%ROWTYPE;
BEGIN
  IF NEW.status = 'PUBLISHED' AND OLD.status = 'DRAFT' THEN
    FOR configured IN SELECT * FROM public.challenge
      WHERE tenant_id = NEW.tenant_id AND program_version_id = NEW.id
    LOOP
      IF configured.reward_version_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.reward_version version
        JOIN public.reward reward ON reward.tenant_id = version.tenant_id
          AND reward.id = version.reward_id
        WHERE version.tenant_id = NEW.tenant_id
          AND version.id = configured.reward_version_id
          AND version.status = 'PUBLISHED'
          AND version.published_at IS NOT NULL
          AND version.unit = NEW.mode
          AND reward.program_id = NEW.program_id
          AND reward.status = 'ACTIVE'
      ) THEN
        RAISE EXCEPTION 'Challenge reward must reference an active same-program published RewardVersion.'
          USING ERRCODE = 'P4301';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER challenge_publication_validation BEFORE UPDATE OF status ON program_version
FOR EACH ROW EXECUTE FUNCTION fideleo_validate_challenges_for_publication();

CREATE FUNCTION fideleo_replace_challenges(
  input_tenant_id uuid, input_program_id uuid, input_program_version_id uuid,
  input_challenges jsonb, input_now timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE item jsonb;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_now IS NULL OR jsonb_typeof(input_challenges) <> 'array'
    OR jsonb_array_length(input_challenges) > 100
  THEN RAISE EXCEPTION 'Challenge scope is invalid.' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM 1 FROM public.loyalty_program WHERE tenant_id=input_tenant_id
    AND id=input_program_id AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty program was not found.' USING ERRCODE='P4304'; END IF;
  PERFORM 1 FROM public.program_version WHERE tenant_id=input_tenant_id
    AND program_id=input_program_id AND id=input_program_version_id AND status='DRAFT' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a DRAFT can configure challenges.' USING ERRCODE='P4302'; END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(input_challenges) value LOOP
    IF jsonb_typeof(item) <> 'object'
      OR (item - ARRAY['id','name','metric','target','startsAt','endsAt','bonusUnits',
                           'rewardVersionId','rewardExpiresAfterDays']::text[]) <> '{}'::jsonb
      OR NOT item ?& ARRAY['id','name','metric','target','startsAt','endsAt','bonusUnits',
                          'rewardVersionId','rewardExpiresAfterDays']
      OR (item->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR item->>'name' IS NULL OR char_length(item->>'name') NOT BETWEEN 1 AND 120
      OR item->>'name' IS DISTINCT FROM btrim(item->>'name') OR item->>'name' ~ '[[:cntrl:]]'
      OR item->>'metric' NOT IN ('ACTIVITY_COUNT','EARNED_UNITS')
      OR NOT public.fideleo_challenge_positive_bigint_text_valid(item->>'target')
      OR NOT public.fideleo_challenge_nonnegative_bigint_text_valid(item->>'bonusUnits')
      OR jsonb_typeof(item->'startsAt') <> 'string' OR jsonb_typeof(item->'endsAt') <> 'string'
      OR (item->>'startsAt')::timestamptz >= (item->>'endsAt')::timestamptz
      OR NOT (item->'rewardVersionId' = 'null'::jsonb
        OR ((item->>'rewardVersionId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
      OR NOT (item->'rewardExpiresAfterDays' = 'null'::jsonb OR (
        jsonb_typeof(item->'rewardExpiresAfterDays')='number'
        AND (item->>'rewardExpiresAfterDays') ~ '^[1-9][0-9]{0,4}$'
        AND (item->>'rewardExpiresAfterDays')::integer BETWEEN 1 AND 36500
      ))
      OR (item->'rewardVersionId'='null'::jsonb AND item->'rewardExpiresAfterDays'<>'null'::jsonb)
    THEN RAISE EXCEPTION 'Challenge input is invalid.' USING ERRCODE='P4301'; END IF;
    IF item->'rewardVersionId'<>'null'::jsonb AND NOT EXISTS (
      SELECT 1 FROM public.reward_version version
      WHERE version.tenant_id=input_tenant_id
        AND version.id=(item->>'rewardVersionId')::uuid
    ) THEN
      RAISE EXCEPTION 'Challenge RewardVersion must belong to the tenant.' USING ERRCODE='P4301';
    END IF;
  END LOOP;

  DELETE FROM public.challenge WHERE tenant_id=input_tenant_id
    AND program_version_id=input_program_version_id;
  INSERT INTO public.challenge(
    id,tenant_id,program_version_id,name,metric,target,starts_at,ends_at,bonus_units,
    reward_version_id,reward_expires_after_days,created_at,updated_at
  ) SELECT (value->>'id')::uuid,input_tenant_id,input_program_version_id,value->>'name',
    value->>'metric',(value->>'target')::bigint,(value->>'startsAt')::timestamptz,
    (value->>'endsAt')::timestamptz,(value->>'bonusUnits')::bigint,
    CASE WHEN value->'rewardVersionId'='null'::jsonb THEN NULL
      ELSE (value->>'rewardVersionId')::uuid END,
    CASE WHEN value->'rewardExpiresAfterDays'='null'::jsonb THEN NULL
      ELSE (value->>'rewardExpiresAfterDays')::integer END,input_now,input_now
  FROM jsonb_array_elements(input_challenges) value;
END;
$$;

CREATE FUNCTION fideleo_insert_challenge_reward_grant(
  input_progress_id uuid, input_grant_id uuid, input_granted_at timestamptz,
  input_actor_ref text, input_request_id uuid, input_command_id uuid,
  input_causation_id uuid, input_recorded_at timestamptz
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE selected_progress public.challenge_progress%ROWTYPE; configured public.challenge%ROWTYPE;
  selected_version public.program_version%ROWTYPE; expires_at timestamptz;
  existing public.reward_grant%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR public.fideleo_current_tenant_id() IS NULL OR input_progress_id IS NULL
    OR input_grant_id IS NULL OR input_granted_at IS NULL OR input_actor_ref IS NULL
    OR input_request_id IS NULL OR input_command_id IS NULL OR input_causation_id IS NULL
    OR input_recorded_at IS NULL
  THEN RAISE EXCEPTION 'Challenge reward grant scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT progress.* INTO selected_progress FROM public.challenge_progress progress
  JOIN public.membership membership ON membership.tenant_id=progress.tenant_id
    AND membership.id=progress.membership_id AND membership.status='ACTIVE'
  WHERE progress.tenant_id=public.fideleo_current_tenant_id() AND progress.id=input_progress_id
    AND progress.completed_at IS NOT NULL AND progress.disqualified_at IS NULL
  FOR KEY SHARE OF progress, membership;
  IF NOT FOUND THEN RAISE EXCEPTION 'Challenge Membership is not eligible for a reward grant.' USING ERRCODE='P4305'; END IF;
  SELECT * INTO configured FROM public.challenge WHERE tenant_id=selected_progress.tenant_id
    AND id=selected_progress.challenge_id AND reward_version_id IS NOT NULL FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Challenge reward is unavailable.' USING ERRCODE='P4301'; END IF;
  SELECT * INTO selected_version FROM public.program_version WHERE tenant_id=configured.tenant_id
    AND id=configured.program_version_id FOR KEY SHARE;
  PERFORM 1 FROM public.reward_version version
  JOIN public.reward reward ON reward.tenant_id=version.tenant_id AND reward.id=version.reward_id
  WHERE version.tenant_id=configured.tenant_id AND version.id=configured.reward_version_id
    AND version.status IN ('PUBLISHED','RETIRED') AND version.published_at IS NOT NULL
    AND version.published_at<=input_granted_at AND version.unit=selected_version.mode
    AND reward.program_id=selected_version.program_id AND reward.status='ACTIVE'
  FOR KEY SHARE OF version,reward;
  IF NOT FOUND THEN RAISE EXCEPTION 'Frozen challenge RewardVersion is unavailable.' USING ERRCODE='P4301'; END IF;
  SELECT * INTO existing FROM public.reward_grant WHERE tenant_id=selected_progress.tenant_id
    AND membership_id=selected_progress.membership_id AND source_type='CHALLENGE'
    AND source_ref='progress:'||selected_progress.id::text FOR KEY SHARE;
  IF FOUND THEN
    IF existing.reward_version_id IS DISTINCT FROM configured.reward_version_id
    THEN RAISE EXCEPTION 'Challenge reward grant conflicts with history.' USING ERRCODE='P4301'; END IF;
    RETURN existing.id;
  END IF;
  expires_at:=CASE WHEN configured.reward_expires_after_days IS NULL THEN NULL
    ELSE input_granted_at+make_interval(days=>configured.reward_expires_after_days) END;
  INSERT INTO public.reward_grant(id,tenant_id,membership_id,reward_version_id,source_type,
    source_ref,granted_at,expires_at,status,created_at)
  VALUES(input_grant_id,selected_progress.tenant_id,selected_progress.membership_id,
    configured.reward_version_id,'CHALLENGE','progress:'||selected_progress.id::text,
    input_granted_at,expires_at,'ACTIVE',input_recorded_at);
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,outcome,
    request_id,occurred_at,details)
  VALUES(gen_random_uuid(),selected_progress.tenant_id,input_actor_ref,'reward.granted','reward-grant',
    input_grant_id,'success',input_request_id,input_recorded_at,jsonb_build_object(
      'membershipId',selected_progress.membership_id,'rewardVersionId',configured.reward_version_id,
      'sourceType','CHALLENGE','grantedAt',input_granted_at,'expiresAt',expires_at));
  INSERT INTO public.outbox_event(id,tenant_id,idempotency_record_id,event_type,event_version,
    aggregate_type,aggregate_id,aggregate_version,occurred_at,recorded_at,correlation_id,
    causation_id,actor_ref,payload,created_at)
  VALUES(gen_random_uuid(),selected_progress.tenant_id,input_command_id,'reward.granted',1,
    'reward-grant',input_grant_id,1,input_granted_at,input_recorded_at,input_request_id,
    input_causation_id,input_actor_ref,jsonb_build_object('grantId',input_grant_id,
      'membershipId',selected_progress.membership_id,'rewardVersionId',configured.reward_version_id,
      'grantedAt',input_granted_at,'expiresAt',expires_at),input_recorded_at);
  RETURN input_grant_id;
END;
$$;

CREATE FUNCTION fideleo_process_activity_challenges(
  input_tenant_id uuid,input_activity_id uuid,input_actor_ref text,input_request_id uuid
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE source_activity public.activity%ROWTYPE; source_version public.program_version%ROWTYPE;
  membership_status text; configured public.challenge%ROWTYPE; progress_row public.challenge_progress%ROWTYPE;
  contribution_quantity bigint; completion_event_id uuid; command_id uuid; event_sequence bigint;
  account_id uuid; bonus_entry_id uuid; grant_id uuid; completed_count integer:=0;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_activity_id IS NULL OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Challenge processing scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT * INTO source_activity FROM public.activity WHERE tenant_id=input_tenant_id
    AND id=input_activity_id AND status='ACCEPTED' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Accepted Activity was not found.' USING ERRCODE='P4303'; END IF;
  SELECT * INTO source_version FROM public.program_version WHERE tenant_id=input_tenant_id
    AND id=source_activity.program_version_id FOR KEY SHARE;
  SELECT status INTO membership_status FROM public.membership WHERE tenant_id=input_tenant_id
    AND id=source_activity.membership_id FOR UPDATE;
  SELECT id INTO account_id FROM public.loyalty_account WHERE tenant_id=input_tenant_id
    AND membership_id=source_activity.membership_id AND program_id=source_version.program_id
    AND unit=source_version.mode FOR UPDATE;
  IF account_id IS NULL THEN RAISE EXCEPTION 'Challenge loyalty account was not found.' USING ERRCODE='P4303'; END IF;

  FOR configured IN SELECT * FROM public.challenge WHERE tenant_id=input_tenant_id
    AND program_version_id=source_activity.program_version_id
    AND starts_at<=source_activity.occurred_at AND source_activity.occurred_at<ends_at
    ORDER BY id FOR KEY SHARE
  LOOP
    contribution_quantity:=CASE configured.metric WHEN 'ACTIVITY_COUNT' THEN 1
      ELSE source_activity.earned_quantity END;
    INSERT INTO public.challenge_progress(id,tenant_id,challenge_id,membership_id,progress,
      completed_at,disqualified_at,created_at,updated_at)
    VALUES(gen_random_uuid(),input_tenant_id,configured.id,source_activity.membership_id,0,NULL,NULL,
      source_activity.received_at,source_activity.received_at)
    ON CONFLICT (tenant_id,challenge_id,membership_id) DO NOTHING;
    SELECT * INTO progress_row FROM public.challenge_progress WHERE tenant_id=input_tenant_id
      AND challenge_id=configured.id AND membership_id=source_activity.membership_id FOR UPDATE;
    INSERT INTO public.challenge_contribution(id,tenant_id,challenge_progress_id,activity_id,
      activity_reversal_id,kind,quantity,occurred_at,recorded_at)
    VALUES(gen_random_uuid(),input_tenant_id,progress_row.id,source_activity.id,NULL,'ACTIVITY',
      contribution_quantity,source_activity.occurred_at,source_activity.received_at)
    ON CONFLICT (tenant_id,challenge_progress_id,activity_id) WHERE kind='ACTIVITY' DO NOTHING;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF progress_row.progress > 9223372036854775807-contribution_quantity
    THEN RAISE EXCEPTION 'Challenge progress exceeds bigint.' USING ERRCODE='P4301'; END IF;
    UPDATE public.challenge_progress SET progress=progress+contribution_quantity,
      updated_at=source_activity.received_at WHERE id=progress_row.id RETURNING * INTO progress_row;
    IF progress_row.progress < configured.target OR progress_row.completed_at IS NOT NULL THEN CONTINUE; END IF;

    UPDATE public.challenge_progress SET completed_at=source_activity.received_at,
      updated_at=source_activity.received_at WHERE id=progress_row.id RETURNING * INTO progress_row;
    command_id:=gen_random_uuid(); completion_event_id:=gen_random_uuid(); bonus_entry_id:=NULL; grant_id:=NULL;
    INSERT INTO public.idempotency_record(id,tenant_id,command_name,idempotency_key,request_hash,status,
      reservation_token,result,created_at,updated_at,completed_at)
    VALUES(command_id,input_tenant_id,'challenge.complete.v1',progress_row.id::text,
      repeat(replace(progress_row.id::text,'-',''),2),'COMPLETED',gen_random_uuid(),
      jsonb_build_object('challengeProgressId',progress_row.id),source_activity.received_at,
      source_activity.received_at,source_activity.received_at);
    IF membership_status='ACTIVE' AND configured.bonus_units>0 THEN
      bonus_entry_id:=gen_random_uuid();
      PERFORM * FROM public.fideleo_post_loyalty_entry(input_tenant_id,bonus_entry_id,account_id,
        'CREDIT',configured.bonus_units,'challenge:'||progress_row.id::text||':bonus',
        source_activity.received_at,source_activity.received_at);
    END IF;
    IF membership_status='ACTIVE' AND configured.reward_version_id IS NOT NULL THEN
      grant_id:=public.fideleo_insert_challenge_reward_grant(progress_row.id,gen_random_uuid(),
        source_activity.received_at,input_actor_ref,input_request_id,command_id,completion_event_id,
        source_activity.received_at);
    END IF;
    SELECT COALESCE(max(event.aggregate_version),0)+1 INTO event_sequence FROM public.outbox_event event
    WHERE event.tenant_id=input_tenant_id AND event.aggregate_type='challenge-progress'
      AND event.aggregate_id=progress_row.id;
    INSERT INTO public.outbox_event(id,tenant_id,idempotency_record_id,event_type,event_version,
      aggregate_type,aggregate_id,aggregate_version,occurred_at,recorded_at,correlation_id,
      causation_id,actor_ref,payload,created_at)
    VALUES(completion_event_id,input_tenant_id,command_id,'challenge.completed',1,
      'challenge-progress',progress_row.id,event_sequence,source_activity.received_at,
      source_activity.received_at,input_request_id,NULL,input_actor_ref,jsonb_build_object(
        'challengeId',configured.id,'challengeProgressId',progress_row.id,
        'membershipId',source_activity.membership_id,'programVersionId',configured.program_version_id,
        'progress',progress_row.progress::text,'target',configured.target::text,
        'completedAt',source_activity.received_at,'bonusUnits',CASE WHEN membership_status='ACTIVE'
          THEN configured.bonus_units::text ELSE '0' END,'bonusLedgerEntryId',bonus_entry_id,
        'rewardGrantId',grant_id),source_activity.received_at);
    completed_count:=completed_count+1;
  END LOOP;
  RETURN completed_count;
END;
$$;

CREATE FUNCTION fideleo_process_reversal_challenges(
  input_tenant_id uuid,input_reversal_id uuid,input_actor_ref text,input_request_id uuid
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE reversal public.activity_reversal%ROWTYPE; source_activity public.activity%ROWTYPE;
  item record; reversal_quantity bigint; new_progress bigint; changed_count integer:=0;
  grant_row public.reward_grant%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_reversal_id IS NULL OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN RAISE EXCEPTION 'Challenge reversal scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT * INTO reversal FROM public.activity_reversal WHERE tenant_id=input_tenant_id
    AND id=input_reversal_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Activity reversal was not found.' USING ERRCODE='P4303'; END IF;
  SELECT * INTO source_activity FROM public.activity WHERE tenant_id=input_tenant_id
    AND id=reversal.activity_id AND status='ACCEPTED' FOR KEY SHARE;
  FOR item IN
    SELECT progress.id AS progress_id,progress.progress,progress.completed_at,progress.disqualified_at,
      configured.target,configured.metric
    FROM public.challenge_contribution original
    JOIN public.challenge_progress progress ON progress.tenant_id=original.tenant_id
      AND progress.id=original.challenge_progress_id
    JOIN public.challenge configured ON configured.tenant_id=progress.tenant_id
      AND configured.id=progress.challenge_id
    WHERE original.tenant_id=input_tenant_id AND original.activity_id=source_activity.id
      AND original.kind='ACTIVITY' ORDER BY progress.id
  LOOP
    PERFORM 1 FROM public.challenge_progress WHERE tenant_id=input_tenant_id
      AND id=item.progress_id FOR UPDATE;
    IF item.metric='ACTIVITY_COUNT' THEN
      SELECT CASE WHEN COALESCE(sum(existing.quantity),0)+reversal.quantity>=source_activity.earned_quantity
        AND NOT EXISTS (SELECT 1 FROM public.challenge_contribution contribution
          WHERE contribution.tenant_id=input_tenant_id
            AND contribution.challenge_progress_id=item.progress_id
            AND contribution.activity_id=source_activity.id AND contribution.kind='REVERSAL'
            AND contribution.quantity=-1) THEN -1 ELSE 0 END
      INTO reversal_quantity FROM public.activity_reversal existing
      WHERE existing.tenant_id=input_tenant_id AND existing.activity_id=source_activity.id
        AND existing.id<>reversal.id;
    ELSE reversal_quantity:=-reversal.quantity; END IF;
    INSERT INTO public.challenge_contribution(id,tenant_id,challenge_progress_id,activity_id,
      activity_reversal_id,kind,quantity,occurred_at,recorded_at)
    VALUES(gen_random_uuid(),input_tenant_id,item.progress_id,source_activity.id,reversal.id,'REVERSAL',
      reversal_quantity,reversal.occurred_at,reversal.recorded_at)
    ON CONFLICT (tenant_id,challenge_progress_id,activity_reversal_id) WHERE kind='REVERSAL' DO NOTHING;
    IF NOT FOUND THEN CONTINUE; END IF;
    new_progress:=GREATEST(item.progress+reversal_quantity,0);
    UPDATE public.challenge_progress SET progress=new_progress,updated_at=reversal.recorded_at,
      disqualified_at=CASE WHEN completed_at IS NOT NULL AND disqualified_at IS NULL
        AND new_progress<item.target THEN reversal.recorded_at ELSE disqualified_at END
    WHERE id=item.progress_id RETURNING disqualified_at INTO item.disqualified_at;
    IF item.completed_at IS NOT NULL AND item.disqualified_at IS NOT NULL THEN
      SELECT * INTO grant_row FROM public.reward_grant grant_item
      WHERE grant_item.tenant_id=input_tenant_id
        AND grant_item.source_type='CHALLENGE'
        AND grant_item.source_ref='progress:'||item.progress_id::text FOR KEY SHARE;
      IF FOUND THEN
        -- Reservation, fulfillment and revocation share this transaction-scoped lock. After a
        -- wait, the fulfilled check is repeated from the current committed state.
        PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
          'reward-grant-revocation',input_tenant_id::text,grant_row.id::text
        )::text,0));
        IF NOT EXISTS (SELECT 1 FROM public.redemption redemption
          WHERE redemption.tenant_id=input_tenant_id AND redemption.grant_id=grant_row.id
            AND redemption.status='FULFILLED')
        THEN
          INSERT INTO public.reward_grant_revocation(id,tenant_id,reward_grant_id,
            challenge_progress_id,activity_reversal_id,revoked_at,created_at)
          VALUES(gen_random_uuid(),input_tenant_id,grant_row.id,item.progress_id,reversal.id,
            reversal.recorded_at,reversal.recorded_at)
          ON CONFLICT (tenant_id,reward_grant_id) DO NOTHING;
        END IF;
      END IF;
    END IF;
    changed_count:=changed_count+1;
  END LOOP;
  RETURN changed_count;
END;
$$;

-- Revoked, unfulfilled challenge rights cannot be reserved or fulfilled. Fulfilled redemptions are
-- never invalidated by a later compensation.
CREATE OR REPLACE FUNCTION fideleo_assert_reward_grant_usable(
  input_tenant_id uuid,input_grant_id uuid,input_membership_id uuid,input_now timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id() OR input_now IS NULL
  THEN RAISE EXCEPTION 'Reward grant scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    'reward-grant-revocation',input_tenant_id::text,input_grant_id::text
  )::text,0));
  PERFORM 1 FROM public.reward_grant grant_row
  WHERE grant_row.tenant_id=input_tenant_id AND grant_row.id=input_grant_id
    AND grant_row.membership_id=input_membership_id AND grant_row.status='ACTIVE'
    AND grant_row.granted_at<=input_now AND (grant_row.expires_at IS NULL OR input_now<grant_row.expires_at)
    AND NOT EXISTS (SELECT 1 FROM public.reward_grant_revocation revocation
      WHERE revocation.tenant_id=grant_row.tenant_id AND revocation.reward_grant_id=grant_row.id)
    AND NOT EXISTS (SELECT 1 FROM public.redemption redemption
      WHERE redemption.tenant_id=grant_row.tenant_id AND redemption.grant_id=grant_row.id
        AND redemption.status='FULFILLED');
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward grant is not usable.' USING ERRCODE='P3507'; END IF;
END;
$$;

CREATE FUNCTION fideleo_challenge_revoked_fulfillment_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.status='FULFILLED' AND OLD.status='RESERVED' AND NEW.grant_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
      'reward-grant-revocation',NEW.tenant_id::text,NEW.grant_id::text
    )::text,0));
    IF EXISTS (SELECT 1 FROM public.reward_grant_revocation revocation
      WHERE revocation.tenant_id=NEW.tenant_id AND revocation.reward_grant_id=NEW.grant_id)
    THEN RAISE EXCEPTION 'Reward grant is not usable.' USING ERRCODE='P3507'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER challenge_revoked_fulfillment_guard BEFORE UPDATE OF status ON redemption
FOR EACH ROW EXECUTE FUNCTION fideleo_challenge_revoked_fulfillment_guard();

CREATE FUNCTION fideleo_read_membership_challenges(
  input_tenant_id uuid,input_membership_id uuid,input_as_of timestamptz,input_customer_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
DECLARE selected_version_id uuid; result jsonb;
BEGIN
  IF input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id() OR input_as_of IS NULL
    OR (input_customer_id IS NULL AND public.fideleo_current_customer_id() IS NOT NULL)
    OR (input_customer_id IS NOT NULL AND input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id())
  THEN RAISE EXCEPTION 'Challenge read scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  PERFORM 1 FROM public.membership membership WHERE membership.tenant_id=input_tenant_id
    AND membership.id=input_membership_id
    AND (input_customer_id IS NULL OR membership.customer_id=input_customer_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership was not found.' USING ERRCODE='P4303'; END IF;
  SELECT version.id INTO selected_version_id FROM public.program_version version
  JOIN public.loyalty_program program ON program.tenant_id=version.tenant_id AND program.id=version.program_id
  WHERE version.tenant_id=input_tenant_id AND program.status='ACTIVE'
    AND version.status IN ('PUBLISHED','RETIRED') AND version.published_at<=input_as_of
    AND version.effective_from<=input_as_of AND (version.retired_at IS NULL OR input_as_of<version.retired_at)
  ORDER BY version.published_at DESC,version.effective_from DESC,version.version DESC,version.id LIMIT 1;
  IF selected_version_id IS NULL THEN RAISE EXCEPTION 'Program version is unavailable.' USING ERRCODE='P4304'; END IF;
  SELECT jsonb_build_object('membershipId',input_membership_id,'programVersionId',selected_version_id,
    'items',COALESCE(jsonb_agg(jsonb_build_object('id',configured.id,'programVersionId',configured.program_version_id,
      'name',configured.name,'metric',configured.metric,'target',configured.target::text,
      'startsAt',configured.starts_at,'endsAt',configured.ends_at,'bonusUnits',configured.bonus_units::text,
      'rewardVersionId',configured.reward_version_id,'rewardExpiresAfterDays',configured.reward_expires_after_days,
      'state',CASE WHEN input_as_of<configured.starts_at THEN 'UPCOMING'
        WHEN input_as_of>=configured.ends_at THEN 'ENDED' ELSE 'ACTIVE' END,
      'progress',COALESCE(progress.progress,0)::text,'completedAt',progress.completed_at,
      'disqualifiedAt',progress.disqualified_at,'rewardRevoked',revocation.id IS NOT NULL)
      ORDER BY configured.starts_at,configured.id),'[]'::jsonb)) INTO result
  FROM public.challenge configured
  LEFT JOIN public.challenge_progress progress ON progress.tenant_id=configured.tenant_id
    AND progress.challenge_id=configured.id AND progress.membership_id=input_membership_id
  LEFT JOIN public.reward_grant_revocation revocation ON revocation.tenant_id=progress.tenant_id
    AND revocation.challenge_progress_id=progress.id
  WHERE configured.tenant_id=input_tenant_id AND configured.program_version_id=selected_version_id;
  RETURN result;
END;
$$;

-- Preserve reward archive protection for every applicable published promise.
CREATE OR REPLACE FUNCTION fideleo_archive_reward(
  input_tenant_id uuid,input_reward_id uuid,input_expected_revision bigint,
  input_actor_ref text,input_request_id uuid,input_now timestamptz
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE locked_reward public.reward%ROWTYPE;
BEGIN
  IF NOT public.fideleo_reward_scope_valid(input_tenant_id)
  THEN RAISE EXCEPTION 'Reward scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT * INTO locked_reward FROM public.reward WHERE tenant_id=input_tenant_id
    AND id=input_reward_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward was not found.' USING ERRCODE='P3402'; END IF;
  IF locked_reward.revision<>input_expected_revision
  THEN RAISE EXCEPTION 'Reward revision conflict.' USING ERRCODE='P3403'; END IF;
  IF locked_reward.status<>'ACTIVE'
  THEN RAISE EXCEPTION 'Reward is archived.' USING ERRCODE='P3407'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.reward_version version
    JOIN public.tier_definition definition ON definition.tenant_id=version.tenant_id
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(definition.benefits->'rewardGrants') benefit
        WHERE (benefit->>'rewardVersionId')::uuid=version.id)
    JOIN public.program_version program_version ON program_version.tenant_id=definition.tenant_id
      AND program_version.id=definition.program_version_id
    WHERE version.tenant_id=input_tenant_id AND version.reward_id=input_reward_id
      AND program_version.status='PUBLISHED'
  ) OR EXISTS (
    SELECT 1 FROM public.reward_version version
    JOIN public.challenge configured ON configured.tenant_id=version.tenant_id
      AND configured.reward_version_id=version.id
    JOIN public.program_version program_version ON program_version.tenant_id=configured.tenant_id
      AND program_version.id=configured.program_version_id
    WHERE version.tenant_id=input_tenant_id AND version.reward_id=input_reward_id
      AND program_version.status IN ('PUBLISHED','RETIRED')
  ) THEN RAISE EXCEPTION 'Reward is referenced by an applicable published program configuration.'
    USING ERRCODE='P3408'; END IF;
  UPDATE public.reward SET status='ARCHIVED',archived_at=input_now,updated_at=input_now,
    revision=revision+1 WHERE tenant_id=input_tenant_id AND id=input_reward_id;
  INSERT INTO public.audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,outcome,
    request_id,occurred_at,details)
  VALUES(gen_random_uuid(),input_tenant_id,input_actor_ref,'reward.archived','reward',input_reward_id,
    'success',input_request_id,input_now,'{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION fideleo_replace_challenges(uuid,uuid,uuid,jsonb,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_replace_challenges(uuid,uuid,uuid,jsonb,timestamptz) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_process_activity_challenges(uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_process_activity_challenges(uuid,uuid,text,uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_process_reversal_challenges(uuid,uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_process_reversal_challenges(uuid,uuid,text,uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_insert_challenge_reward_grant(uuid,uuid,timestamptz,text,uuid,uuid,uuid,timestamptz)
  FROM PUBLIC,fideleo_app,fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_read_membership_challenges(uuid,uuid,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_read_membership_challenges(uuid,uuid,timestamptz,uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_challenge_history_append_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_challenge_progress_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_challenge_definition_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_validate_challenges_for_publication() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_challenge_revoked_fulfillment_guard() FROM PUBLIC;
