CREATE TABLE loyalty_account (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  program_id uuid NOT NULL,
  unit text NOT NULL CHECK (unit IN ('POINTS', 'VISITS')),
  balance bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT loyalty_account_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT loyalty_account_tenant_membership_program_key
    UNIQUE (tenant_id, membership_id, program_id),
  CONSTRAINT loyalty_account_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loyalty_account_program_fkey
    FOREIGN KEY (tenant_id, program_id)
    REFERENCES loyalty_program(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loyalty_account_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX loyalty_account_membership_idx
  ON loyalty_account (tenant_id, membership_id, created_at, id);

CREATE TABLE ledger_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  entry_kind text NOT NULL CHECK (entry_kind IN ('CREDIT', 'DEBIT')),
  quantity bigint NOT NULL,
  source_key text NOT NULL
    CHECK (
      char_length(source_key) BETWEEN 1 AND 200
      AND source_key = btrim(source_key)
      AND source_key !~ '[[:cntrl:]]'
    ),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  CONSTRAINT ledger_entry_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT ledger_entry_tenant_account_source_key
    UNIQUE (tenant_id, account_id, source_key),
  CONSTRAINT ledger_entry_account_fkey
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES loyalty_account(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT ledger_entry_quantity_kind_check CHECK (
    (entry_kind = 'CREDIT' AND quantity > 0)
    OR (entry_kind = 'DEBIT' AND quantity < 0)
  ),
  CONSTRAINT ledger_entry_timestamps_check CHECK (recorded_at >= occurred_at)
);

CREATE INDEX ledger_entry_account_recorded_idx
  ON ledger_entry (tenant_id, account_id, recorded_at, id);

CREATE FUNCTION fideleo_loyalty_account_immutable_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
    OR NEW.program_id IS DISTINCT FROM OLD.program_id
    OR NEW.unit IS DISTINCT FROM OLD.unit
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Loyalty account structural fields are immutable.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER loyalty_account_immutable_fields
BEFORE UPDATE ON loyalty_account
FOR EACH ROW EXECUTE FUNCTION fideleo_loyalty_account_immutable_fields();

CREATE FUNCTION fideleo_ledger_entry_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Ledger entries are append-only.' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER ledger_entry_append_only
BEFORE UPDATE OR DELETE ON ledger_entry
FOR EACH ROW EXECUTE FUNCTION fideleo_ledger_entry_append_only();

CREATE FUNCTION fideleo_ensure_loyalty_account(
  input_tenant_id uuid,
  input_account_id uuid,
  input_membership_id uuid,
  input_program_id uuid,
  input_unit text,
  input_created_at timestamptz
)
RETURNS TABLE (
  account_id uuid,
  account_unit text,
  account_balance bigint,
  account_version bigint,
  account_created_at timestamptz,
  account_updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  existing_account public.loyalty_account%ROWTYPE;
  published_mode text;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Loyalty account scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_unit NOT IN ('POINTS', 'VISITS') OR input_created_at IS NULL THEN
    RAISE EXCEPTION 'Loyalty account input is invalid.' USING ERRCODE = 'P3001';
  END IF;

  PERFORM 1
  FROM public.membership
  WHERE tenant_id = input_tenant_id AND id = input_membership_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT * INTO existing_account
  FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id
    AND membership_id = input_membership_id
    AND program_id = input_program_id
  FOR UPDATE;
  IF FOUND THEN
    IF existing_account.unit IS DISTINCT FROM input_unit THEN
      RAISE EXCEPTION 'Loyalty account unit is incompatible.' USING ERRCODE = 'P3004';
    END IF;
    RETURN QUERY SELECT existing_account.id, existing_account.unit,
      existing_account.balance, existing_account.version,
      existing_account.created_at, existing_account.updated_at;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.loyalty_program
  WHERE tenant_id = input_tenant_id AND id = input_program_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty program was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT mode INTO published_mode
  FROM public.program_version
  WHERE tenant_id = input_tenant_id
    AND program_id = input_program_id
    AND status = 'PUBLISHED';
  IF published_mode IS NULL THEN
    RAISE EXCEPTION 'Published program version was not found.' USING ERRCODE = 'P3003';
  END IF;
  IF published_mode IS DISTINCT FROM input_unit THEN
    RAISE EXCEPTION 'Loyalty account unit is incompatible.' USING ERRCODE = 'P3004';
  END IF;

  INSERT INTO public.loyalty_account (
    id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
  ) VALUES (
    input_account_id, input_tenant_id, input_membership_id, input_program_id,
    input_unit, 0, 0, input_created_at, input_created_at
  )
  RETURNING * INTO existing_account;

  RETURN QUERY SELECT existing_account.id, existing_account.unit,
    existing_account.balance, existing_account.version,
    existing_account.created_at, existing_account.updated_at;
END;
$$;

CREATE FUNCTION fideleo_post_loyalty_entry(
  input_tenant_id uuid,
  input_entry_id uuid,
  input_account_id uuid,
  input_entry_kind text,
  input_quantity bigint,
  input_source_key text,
  input_occurred_at timestamptz,
  input_recorded_at timestamptz
)
RETURNS TABLE (
  entry_id uuid,
  account_balance bigint,
  account_version bigint,
  entry_recorded_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  locked_account public.loyalty_account%ROWTYPE;
  existing_entry public.ledger_entry%ROWTYPE;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Loyalty posting scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_entry_kind NOT IN ('CREDIT', 'DEBIT')
    OR input_quantity = 0
    OR (input_entry_kind = 'CREDIT' AND input_quantity < 0)
    OR (input_entry_kind = 'DEBIT' AND input_quantity > 0)
    OR input_source_key IS NULL
    OR char_length(input_source_key) NOT BETWEEN 1 AND 200
    OR input_source_key IS DISTINCT FROM btrim(input_source_key)
    OR input_source_key ~ '[[:cntrl:]]'
    OR input_occurred_at IS NULL
    OR input_recorded_at IS NULL
    OR input_recorded_at < input_occurred_at
  THEN
    RAISE EXCEPTION 'Loyalty entry input is invalid.' USING ERRCODE = 'P3001';
  END IF;

  SELECT * INTO locked_account
  FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT * INTO existing_entry
  FROM public.ledger_entry
  WHERE tenant_id = input_tenant_id
    AND account_id = input_account_id
    AND source_key = input_source_key;
  IF FOUND THEN
    IF existing_entry.entry_kind IS DISTINCT FROM input_entry_kind
      OR existing_entry.quantity IS DISTINCT FROM input_quantity
      OR existing_entry.occurred_at IS DISTINCT FROM input_occurred_at
    THEN
      RAISE EXCEPTION 'Ledger source key already has different content.' USING ERRCODE = 'P3002';
    END IF;
    RETURN QUERY SELECT existing_entry.id, locked_account.balance,
      locked_account.version, existing_entry.recorded_at;
    RETURN;
  END IF;

  INSERT INTO public.ledger_entry (
    id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
  ) VALUES (
    input_entry_id, input_tenant_id, input_account_id, input_entry_kind,
    input_quantity, input_source_key, input_occurred_at, input_recorded_at
  );

  UPDATE public.loyalty_account
  SET balance = balance + input_quantity,
      version = version + 1,
      updated_at = input_recorded_at
  WHERE tenant_id = input_tenant_id AND id = input_account_id
  RETURNING * INTO locked_account;

  RETURN QUERY SELECT input_entry_id, locked_account.balance,
    locked_account.version, input_recorded_at;
END;
$$;

CREATE FUNCTION fideleo_rebuild_loyalty_account(
  input_tenant_id uuid,
  input_account_id uuid,
  input_rebuilt_at timestamptz
)
RETURNS TABLE (
  account_balance bigint,
  account_version bigint,
  account_updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  locked_account public.loyalty_account%ROWTYPE;
  rebuilt_balance bigint;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Loyalty rebuild scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_rebuilt_at IS NULL THEN
    RAISE EXCEPTION 'Loyalty rebuild input is invalid.' USING ERRCODE = 'P3001';
  END IF;

  SELECT * INTO locked_account
  FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id AND id = input_account_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty account was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT COALESCE(sum(quantity), 0)::bigint INTO rebuilt_balance
  FROM public.ledger_entry
  WHERE tenant_id = input_tenant_id AND account_id = input_account_id;

  IF locked_account.balance IS DISTINCT FROM rebuilt_balance THEN
    UPDATE public.loyalty_account
    SET balance = rebuilt_balance, updated_at = input_rebuilt_at
    WHERE tenant_id = input_tenant_id AND id = input_account_id
    RETURNING * INTO locked_account;
  END IF;

  RETURN QUERY SELECT locked_account.balance, locked_account.version,
    locked_account.updated_at;
END;
$$;

ALTER TABLE loyalty_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_account FORCE ROW LEVEL SECURITY;
CREATE POLICY loyalty_account_business_policy ON loyalty_account
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

ALTER TABLE ledger_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY ledger_entry_business_policy ON ledger_entry
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

GRANT SELECT ON loyalty_account, ledger_entry TO fideleo_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON loyalty_account, ledger_entry FROM fideleo_app;

REVOKE ALL ON FUNCTION fideleo_ensure_loyalty_account(uuid, uuid, uuid, uuid, text, timestamptz)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_ensure_loyalty_account(uuid, uuid, uuid, uuid, text, timestamptz)
  TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_post_loyalty_entry(uuid, uuid, uuid, text, bigint, text, timestamptz, timestamptz)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_post_loyalty_entry(uuid, uuid, uuid, text, bigint, text, timestamptz, timestamptz)
  TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_rebuild_loyalty_account(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_rebuild_loyalty_account(uuid, uuid, timestamptz) FROM fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
