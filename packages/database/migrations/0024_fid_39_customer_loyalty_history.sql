-- FID-39: Customer-owned canonical loyalty position and stable ledger history.

CREATE INDEX ledger_entry_account_occurred_idx
  ON ledger_entry (tenant_id, account_id, occurred_at DESC, id DESC);

CREATE FUNCTION fideleo_customer_loyalty_position(
  input_tenant_id uuid,
  input_membership_id uuid,
  input_now timestamptz
)
RETURNS TABLE (
  membership_status text,
  program_name text,
  program_status text,
  unit text,
  balance bigint,
  available bigint,
  debt bigint,
  active_holds bigint,
  as_of timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_customer_id uuid;
  membership_row public.membership%ROWTYPE;
  selected_account_id uuid;
  selected_program_name text;
  selected_program_status text;
  selected_unit text;
  canonical_balance bigint;
  canonical_available bigint;
  canonical_debt bigint;
  canonical_active_holds bigint;
  previous_customer text;
BEGIN
  current_customer_id := public.fideleo_current_customer_id();
  IF current_customer_id IS NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_membership_id IS NULL
    OR input_now IS NULL
  THEN
    RAISE EXCEPTION 'Customer loyalty input is invalid.' USING ERRCODE = 'P3903';
  END IF;

  SELECT membership.* INTO membership_row
  FROM public.membership membership
  WHERE membership.tenant_id = input_tenant_id
    AND membership.id = input_membership_id
    AND membership.customer_id = current_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer loyalty was not found.' USING ERRCODE = 'P3901';
  END IF;

  SELECT account.id, account.unit, program.name, program.status
    INTO selected_account_id, selected_unit, selected_program_name, selected_program_status
  FROM public.loyalty_account account
  JOIN public.loyalty_program program
    ON program.tenant_id = account.tenant_id AND program.id = account.program_id
  WHERE account.tenant_id = input_tenant_id
    AND account.membership_id = input_membership_id
  ORDER BY (program.status = 'ACTIVE') DESC, account.created_at DESC, account.id DESC
  LIMIT 1;

  IF FOUND THEN
    previous_customer := current_setting('app.customer_id', true);
    PERFORM set_config('app.customer_id', '', true);
    SELECT position.balance, position.available, position.debt, position.active_holds
      INTO canonical_balance, canonical_available, canonical_debt, canonical_active_holds
    FROM public.fideleo_loyalty_position(input_tenant_id, selected_account_id, input_now) position;
    PERFORM set_config('app.customer_id', previous_customer, true);
  ELSE
    SELECT program.name, program.status, version.mode
      INTO selected_program_name, selected_program_status, selected_unit
    FROM public.loyalty_program program
    JOIN LATERAL (
      SELECT candidate.mode
      FROM public.program_version candidate
      WHERE candidate.tenant_id = program.tenant_id
        AND candidate.program_id = program.id
        AND candidate.status IN ('PUBLISHED', 'RETIRED')
      ORDER BY (candidate.status = 'PUBLISHED') DESC, candidate.version DESC
      LIMIT 1
    ) version ON true
    WHERE program.tenant_id = input_tenant_id
    ORDER BY (program.status = 'ACTIVE') DESC, program.updated_at DESC, program.id DESC
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Customer loyalty program is unavailable.' USING ERRCODE = 'P3902';
    END IF;
    canonical_balance := 0;
    canonical_available := 0;
    canonical_debt := 0;
    canonical_active_holds := 0;
  END IF;

  RETURN QUERY SELECT
    membership_row.status,
    selected_program_name,
    selected_program_status,
    selected_unit,
    canonical_balance,
    canonical_available,
    canonical_debt,
    canonical_active_holds,
    input_now;
END;
$$;

CREATE FUNCTION fideleo_list_customer_loyalty_history(
  input_tenant_id uuid,
  input_membership_id uuid,
  input_limit integer,
  input_cursor_occurred_at timestamptz,
  input_cursor_entry_id uuid
)
RETURNS TABLE (
  ledger_entry_id uuid,
  entry_kind text,
  quantity bigint,
  occurred_at timestamptz,
  recorded_at timestamptz,
  source_kind text,
  adjustment_id uuid,
  adjustment_kind text,
  activity_id uuid,
  activity_kind text,
  activity_occurred_at timestamptz,
  original_quantity bigint,
  store_id uuid,
  store_name text,
  redemption_id uuid,
  reward_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  current_customer_id uuid;
  selected_account_id uuid;
BEGIN
  current_customer_id := public.fideleo_current_customer_id();
  IF current_customer_id IS NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_membership_id IS NULL
    OR input_limit NOT BETWEEN 1 AND 101
    OR ((input_cursor_occurred_at IS NULL) <> (input_cursor_entry_id IS NULL))
  THEN
    RAISE EXCEPTION 'Customer loyalty history pagination is invalid.' USING ERRCODE = 'P3903';
  END IF;

  SELECT account.id INTO selected_account_id
  FROM public.membership membership
  LEFT JOIN public.loyalty_account account
    ON account.tenant_id = membership.tenant_id AND account.membership_id = membership.id
  LEFT JOIN public.loyalty_program program
    ON program.tenant_id = account.tenant_id AND program.id = account.program_id
  WHERE membership.tenant_id = input_tenant_id
    AND membership.id = input_membership_id
    AND membership.customer_id = current_customer_id
  ORDER BY (program.status = 'ACTIVE') DESC, account.created_at DESC, account.id DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer loyalty was not found.' USING ERRCODE = 'P3901';
  END IF;
  IF selected_account_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    entry.id,
    entry.entry_kind,
    entry.quantity,
    entry.occurred_at,
    entry.recorded_at,
    CASE
      WHEN reversal.id IS NOT NULL THEN 'ADJUSTMENT'
      WHEN fulfilled.id IS NOT NULL THEN 'REWARD_FULFILLMENT'
      WHEN earned.id IS NOT NULL THEN 'ACTIVITY'
      WHEN entry.source_key LIKE 'expiration:%' THEN 'EXPIRATION'
      ELSE 'OTHER'
    END,
    reversal.id,
    reversal.kind,
    COALESCE(reversal_activity.id, earned.id),
    COALESCE(reversal_activity.kind, earned.kind),
    COALESCE(reversal_activity.occurred_at, earned.occurred_at),
    COALESCE(reversal_activity.earned_quantity, earned.earned_quantity),
    COALESCE(reversal_store.id, earned_store.id, fulfillment_store.id),
    COALESCE(reversal_store.name, earned_store.name, fulfillment_store.name),
    fulfilled.id,
    fulfilled_reward.name
  FROM public.ledger_entry entry
  LEFT JOIN public.activity_reversal reversal
    ON reversal.tenant_id = entry.tenant_id AND reversal.ledger_entry_id = entry.id
  LEFT JOIN public.activity reversal_activity
    ON reversal_activity.tenant_id = reversal.tenant_id
   AND reversal_activity.id = reversal.activity_id
  LEFT JOIN public.store reversal_store
    ON reversal_store.tenant_id = reversal_activity.tenant_id
   AND reversal_store.id = reversal_activity.store_id
  LEFT JOIN public.activity earned
    ON entry.entry_kind = 'CREDIT'
   AND earned.tenant_id = entry.tenant_id
   AND entry.source_key = 'activity:' || earned.id::text
  LEFT JOIN public.store earned_store
    ON earned_store.tenant_id = earned.tenant_id AND earned_store.id = earned.store_id
  LEFT JOIN public.redemption fulfilled
    ON fulfilled.tenant_id = entry.tenant_id
   AND fulfilled.fulfillment_ledger_entry_id = entry.id
   AND fulfilled.status = 'FULFILLED'
  LEFT JOIN public.reward fulfilled_reward
    ON fulfilled_reward.tenant_id = fulfilled.tenant_id
   AND fulfilled_reward.id = fulfilled.reward_id
  LEFT JOIN public.store fulfillment_store
    ON fulfillment_store.tenant_id = fulfilled.tenant_id
   AND fulfillment_store.id = fulfilled.store_id
  WHERE entry.tenant_id = input_tenant_id
    AND entry.account_id = selected_account_id
    AND (
      input_cursor_occurred_at IS NULL
      OR (entry.occurred_at, entry.id) < (input_cursor_occurred_at, input_cursor_entry_id)
    )
  ORDER BY entry.occurred_at DESC, entry.id DESC
  LIMIT input_limit;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_customer_loyalty_position(uuid,uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_list_customer_loyalty_history(uuid,uuid,integer,timestamptz,uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_customer_loyalty_position(uuid,uuid,timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_list_customer_loyalty_history(uuid,uuid,integer,timestamptz,uuid)
  TO fideleo_app;
