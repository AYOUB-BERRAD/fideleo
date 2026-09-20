CREATE TABLE reward_grant (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  reward_version_id uuid NOT NULL,
  source_type text NOT NULL CHECK (
    char_length(source_type) BETWEEN 1 AND 100
    AND source_type = btrim(source_type)
    AND source_type !~ '[[:cntrl:]]'
  ),
  source_ref text NOT NULL CHECK (
    char_length(source_ref) BETWEEN 1 AND 200
    AND source_ref = btrim(source_ref)
    AND source_ref !~ '[[:cntrl:]]'
  ),
  granted_at timestamptz NOT NULL,
  expires_at timestamptz,
  status text NOT NULL CHECK (status = 'ACTIVE'),
  created_at timestamptz NOT NULL,
  CONSTRAINT reward_grant_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reward_grant_source_key
    UNIQUE (tenant_id, membership_id, source_type, source_ref),
  CONSTRAINT reward_grant_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_grant_version_fkey FOREIGN KEY (tenant_id, reward_version_id)
    REFERENCES reward_version(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reward_grant_dates_check CHECK (
    expires_at IS NULL OR expires_at > granted_at
  )
);

CREATE INDEX reward_grant_membership_page_idx
  ON reward_grant (tenant_id, membership_id, granted_at DESC, id DESC);

CREATE FUNCTION fideleo_reward_grant_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Reward grant history is immutable.' USING ERRCODE = 'P3506';
END;
$$;

CREATE TRIGGER reward_grant_immutable
BEFORE UPDATE OR DELETE ON reward_grant
FOR EACH ROW EXECUTE FUNCTION fideleo_reward_grant_immutable();

ALTER TABLE reward_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE reward_grant FORCE ROW LEVEL SECURITY;

CREATE POLICY reward_grant_business_policy ON reward_grant
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

CREATE POLICY reward_grant_customer_select_policy ON reward_grant FOR SELECT USING (
  fideleo_current_customer_id() IS NOT NULL
  AND tenant_id = fideleo_current_tenant_id()
  AND EXISTS (
    SELECT 1 FROM membership
    WHERE membership.tenant_id = reward_grant.tenant_id
      AND membership.id = reward_grant.membership_id
      AND membership.customer_id = fideleo_current_customer_id()
      AND membership.status = 'ACTIVE'
  )
);

REVOKE ALL ON reward_grant FROM PUBLIC;
REVOKE INSERT, SELECT, UPDATE, DELETE, TRUNCATE ON reward_grant FROM fideleo_app;

ALTER TABLE audit_event
  DROP CONSTRAINT audit_event_action_check,
  DROP CONSTRAINT audit_event_resource_type_check,
  ADD CONSTRAINT audit_event_action_check CHECK (action IN (
    'tenant.created', 'tenant.suspended', 'store.created', 'store.updated',
    'reward.created', 'reward.draft-created', 'reward.draft-updated',
    'reward.published', 'reward.archived', 'reward.stock-updated', 'reward.granted'
  )),
  ADD CONSTRAINT audit_event_resource_type_check CHECK (
    resource_type IN ('tenant', 'store', 'reward', 'reward-stock', 'reward-grant')
  ),
  ADD COLUMN reward_grant_resource_id uuid GENERATED ALWAYS AS (
    CASE WHEN resource_type = 'reward-grant' THEN resource_id ELSE NULL END
  ) STORED,
  ADD CONSTRAINT audit_event_reward_grant_resource_fkey
    FOREIGN KEY (tenant_id, reward_grant_resource_id)
    REFERENCES reward_grant(tenant_id, id) ON DELETE RESTRICT;

CREATE FUNCTION fideleo_insert_reward_grant(
  input_id uuid,
  input_tenant_id uuid,
  input_membership_id uuid,
  input_reward_version_id uuid,
  input_source_type text,
  input_source_ref text,
  input_granted_at timestamptz,
  input_expires_at timestamptz,
  input_actor_ref text,
  input_request_id uuid,
  input_created_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Reward grant scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_id IS NULL OR input_membership_id IS NULL OR input_reward_version_id IS NULL
    OR input_granted_at IS NULL OR input_created_at IS NULL
    OR input_expires_at <= input_granted_at
    OR input_source_type IS NULL OR char_length(input_source_type) NOT BETWEEN 1 AND 100
    OR input_source_type IS DISTINCT FROM btrim(input_source_type)
    OR input_source_type ~ '[[:cntrl:]]'
    OR input_source_ref IS NULL OR char_length(input_source_ref) NOT BETWEEN 1 AND 200
    OR input_source_ref IS DISTINCT FROM btrim(input_source_ref)
    OR input_source_ref ~ '[[:cntrl:]]'
    OR input_actor_ref IS NULL OR input_request_id IS NULL
  THEN
    RAISE EXCEPTION 'Reward grant input is invalid.' USING ERRCODE = 'P3501';
  END IF;

  PERFORM 1 FROM public.membership
   WHERE tenant_id = input_tenant_id AND id = input_membership_id AND status = 'ACTIVE'
   FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership is not eligible for a reward grant.' USING ERRCODE = 'P3502';
  END IF;

  PERFORM 1
    FROM public.reward_version version
    JOIN public.reward
      ON reward.tenant_id = version.tenant_id AND reward.id = version.reward_id
   WHERE version.tenant_id = input_tenant_id
     AND version.id = input_reward_version_id
     AND version.status = 'PUBLISHED'
     AND version.published_at <= input_granted_at
     AND reward.status = 'ACTIVE'
   FOR KEY SHARE OF version, reward;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Published reward version is not available.' USING ERRCODE = 'P3504';
  END IF;

  INSERT INTO public.reward_grant(
    id, tenant_id, membership_id, reward_version_id, source_type, source_ref,
    granted_at, expires_at, status, created_at
  ) VALUES (
    input_id, input_tenant_id, input_membership_id, input_reward_version_id,
    input_source_type, input_source_ref, input_granted_at, input_expires_at,
    'ACTIVE', input_created_at
  );

  INSERT INTO public.audit_event(
    id, tenant_id, actor_ref, action, resource_type, resource_id,
    outcome, request_id, occurred_at, details
  ) VALUES (
    gen_random_uuid(), input_tenant_id, input_actor_ref, 'reward.granted', 'reward-grant',
    input_id, 'success', input_request_id, input_created_at,
    jsonb_build_object(
      'membershipId', input_membership_id,
      'rewardVersionId', input_reward_version_id,
      'sourceType', input_source_type,
      'grantedAt', input_granted_at,
      'expiresAt', input_expires_at
    )
  );
END;
$$;

CREATE FUNCTION fideleo_find_reward_grant_by_source(
  input_tenant_id uuid,
  input_membership_id uuid,
  input_source_type text,
  input_source_ref text
)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  membership_id uuid,
  reward_version_id uuid,
  source_type text,
  source_ref text,
  granted_at timestamptz,
  expires_at timestamptz,
  status text,
  created_at timestamptz,
  idempotency_record_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Reward grant scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT grant_row.id, grant_row.tenant_id, grant_row.membership_id,
           grant_row.reward_version_id, grant_row.source_type, grant_row.source_ref,
           grant_row.granted_at, grant_row.expires_at, grant_row.status,
           grant_row.created_at, event.idempotency_record_id
      FROM public.reward_grant grant_row
      JOIN public.outbox_event event
        ON event.tenant_id = grant_row.tenant_id
       AND event.aggregate_type = 'reward-grant'
       AND event.aggregate_id = grant_row.id
       AND event.aggregate_version = 1
       AND event.event_type = 'reward.granted'
     WHERE grant_row.tenant_id = input_tenant_id
       AND grant_row.membership_id = input_membership_id
       AND grant_row.source_type = input_source_type
       AND grant_row.source_ref = input_source_ref;
END;
$$;

-- FID-31/FID-32 restrict source replays to their known aggregate types. Extend the same narrow
-- primitive for reward grants without weakening its event-backed proof.
CREATE OR REPLACE FUNCTION fideleo_complete_idempotent_replay(
  input_tenant_id uuid,
  input_reservation_token uuid,
  input_original_record_id uuid,
  input_activity_id uuid,
  input_completed_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_record public.idempotency_record%ROWTYPE;
  original_record public.idempotency_record%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_activity_id IS NULL
    OR input_completed_at IS NULL
  THEN
    RAISE EXCEPTION 'Idempotency replay scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO current_record FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id AND reservation_token = input_reservation_token
    AND status = 'PROCESSING' FOR UPDATE;
  SELECT * INTO original_record FROM public.idempotency_record
  WHERE tenant_id = input_tenant_id AND id = input_original_record_id
    AND status = 'COMPLETED' FOR SHARE;
  IF current_record.id IS NULL OR original_record.id IS NULL
    OR current_record.command_name IS DISTINCT FROM original_record.command_name
    OR original_record.result IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM public.outbox_event
      WHERE tenant_id = input_tenant_id AND idempotency_record_id = original_record.id
        AND aggregate_id = input_activity_id
        AND aggregate_version = 1
        AND (
          (aggregate_type = 'activity' AND event_type = 'activity.accepted')
          OR (aggregate_type = 'activity-reversal' AND event_type = 'loyalty.adjusted')
          OR (aggregate_type = 'reward-grant' AND event_type = 'reward.granted')
        )
    )
  THEN
    RAISE EXCEPTION 'Idempotency source replay is not available.' USING ERRCODE = 'P3102';
  END IF;
  UPDATE public.idempotency_record
  SET status = 'COMPLETED', result = original_record.result,
      updated_at = input_completed_at, completed_at = input_completed_at
  WHERE id = current_record.id;
  RETURN original_record.result;
END;
$$;

CREATE FUNCTION fideleo_list_customer_reward_grants(
  input_membership_id uuid,
  input_limit integer,
  input_cursor_granted_at timestamptz,
  input_cursor_id uuid,
  input_now timestamptz
)
RETURNS TABLE (
  grant_id uuid,
  tenant_id uuid,
  membership_id uuid,
  reward_version_id uuid,
  granted_at timestamptz,
  expires_at timestamptz,
  grant_status text,
  created_at timestamptz,
  reward_id uuid,
  reward_name text,
  reward_version integer,
  description text,
  unit text,
  cost_units bigint,
  conditions jsonb,
  validity text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
DECLARE scoped_customer_id uuid; scoped_tenant_id uuid;
BEGIN
  scoped_customer_id := public.fideleo_current_customer_id();
  IF scoped_customer_id IS NULL OR public.fideleo_current_tenant_id() IS NULL
    OR input_membership_id IS NULL OR input_now IS NULL
    OR input_limit NOT BETWEEN 1 AND 51
    OR ((input_cursor_granted_at IS NULL) <> (input_cursor_id IS NULL))
  THEN
    RAISE EXCEPTION 'Customer reward grant scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT membership.tenant_id INTO scoped_tenant_id
    FROM public.membership
   WHERE membership.id = input_membership_id
     AND membership.tenant_id = public.fideleo_current_tenant_id()
     AND membership.customer_id = scoped_customer_id
     AND membership.status = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reward grant Membership was not found.' USING ERRCODE = 'P3505';
  END IF;

  RETURN QUERY
    SELECT grant_row.id, grant_row.tenant_id, grant_row.membership_id,
           grant_row.reward_version_id, grant_row.granted_at, grant_row.expires_at,
           grant_row.status, grant_row.created_at, reward.id, reward.name,
           version.version, version.description, version.unit, version.cost_units,
           version.conditions,
           CASE
             WHEN input_now < grant_row.granted_at THEN 'NOT_YET_VALID'
             WHEN grant_row.expires_at IS NOT NULL AND input_now >= grant_row.expires_at
               THEN 'EXPIRED'
             ELSE 'VALID'
           END
      FROM public.reward_grant grant_row
      JOIN public.reward_version version
        ON version.tenant_id = grant_row.tenant_id
       AND version.id = grant_row.reward_version_id
      JOIN public.reward
        ON reward.tenant_id = version.tenant_id AND reward.id = version.reward_id
     WHERE grant_row.tenant_id = scoped_tenant_id
       AND grant_row.membership_id = input_membership_id
       AND (input_cursor_granted_at IS NULL
         OR (grant_row.granted_at, grant_row.id) < (input_cursor_granted_at, input_cursor_id))
     ORDER BY grant_row.granted_at DESC, grant_row.id DESC
     LIMIT input_limit;
END;
$$;

CREATE FUNCTION fideleo_assert_reward_grant_usable(
  input_tenant_id uuid,
  input_grant_id uuid,
  input_membership_id uuid,
  input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_now IS NULL
  THEN
    RAISE EXCEPTION 'Reward grant scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM public.reward_grant
   WHERE tenant_id = input_tenant_id AND id = input_grant_id
     AND membership_id = input_membership_id AND status = 'ACTIVE'
     AND granted_at <= input_now AND (expires_at IS NULL OR input_now < expires_at);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reward grant is not usable.' USING ERRCODE = 'P3507';
  END IF;
END;
$$;

CREATE FUNCTION fideleo_reward_grant_commit_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.outbox_event event
     WHERE event.tenant_id = NEW.tenant_id
       AND event.aggregate_type = 'reward-grant'
       AND event.aggregate_id = NEW.id
       AND event.aggregate_version = 1
       AND event.event_type = 'reward.granted'
       AND event.event_version = 1
       AND event.payload ->> 'grantId' = NEW.id::text
       AND event.payload ->> 'membershipId' = NEW.membership_id::text
       AND event.payload ->> 'rewardVersionId' = NEW.reward_version_id::text
       AND (event.payload ->> 'grantedAt')::timestamptz = NEW.granted_at
       AND (
         (NEW.expires_at IS NULL AND event.payload -> 'expiresAt' = 'null'::jsonb)
         OR (event.payload ->> 'expiresAt')::timestamptz = NEW.expires_at
       )
  ) THEN
    RAISE EXCEPTION 'Reward grant requires its durable event.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER reward_grant_commit_integrity
AFTER INSERT ON reward_grant DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_reward_grant_commit_integrity();

CREATE FUNCTION fideleo_reward_grant_event_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.event_type = 'reward.granted' AND NOT EXISTS (
    SELECT 1 FROM public.reward_grant grant_row
     WHERE grant_row.tenant_id = NEW.tenant_id
       AND grant_row.id = NEW.aggregate_id
       AND NEW.aggregate_type = 'reward-grant'
       AND NEW.aggregate_version = 1
       AND NEW.event_version = 1
       AND NEW.payload ->> 'grantId' = grant_row.id::text
       AND NEW.payload ->> 'membershipId' = grant_row.membership_id::text
       AND NEW.payload ->> 'rewardVersionId' = grant_row.reward_version_id::text
       AND (NEW.payload ->> 'grantedAt')::timestamptz = grant_row.granted_at
       AND (
         (grant_row.expires_at IS NULL AND NEW.payload -> 'expiresAt' = 'null'::jsonb)
         OR (NEW.payload ->> 'expiresAt')::timestamptz = grant_row.expires_at
       )
  ) THEN
    RAISE EXCEPTION 'Reward granted event requires its grant.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER reward_grant_event_integrity
AFTER INSERT ON outbox_event DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION fideleo_reward_grant_event_integrity();

REVOKE ALL ON FUNCTION fideleo_insert_reward_grant(uuid,uuid,uuid,uuid,text,text,timestamptz,timestamptz,text,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_find_reward_grant_by_source(uuid,uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_list_customer_reward_grants(uuid,integer,timestamptz,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_assert_reward_grant_usable(uuid,uuid,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_complete_idempotent_replay(uuid,uuid,uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_insert_reward_grant(uuid,uuid,uuid,uuid,text,text,timestamptz,timestamptz,text,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_find_reward_grant_by_source(uuid,uuid,text,text) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_list_customer_reward_grants(uuid,integer,timestamptz,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_assert_reward_grant_usable(uuid,uuid,uuid,timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_complete_idempotent_replay(uuid,uuid,uuid,uuid,timestamptz) TO fideleo_app;
