CREATE TABLE customer_qr_token (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer(id) ON DELETE RESTRICT,
  token_hash bytea NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  consumed_at timestamptz,
  CONSTRAINT customer_qr_token_hash_key UNIQUE (token_hash),
  CONSTRAINT customer_qr_token_hash_length_check CHECK (octet_length(token_hash) = 32),
  CONSTRAINT customer_qr_token_expiry_check CHECK (expires_at > issued_at),
  CONSTRAINT customer_qr_token_state_check CHECK (
    (revoked_at IS NULL OR revoked_at >= issued_at)
    AND (consumed_at IS NULL OR consumed_at >= issued_at)
    AND NOT (revoked_at IS NOT NULL AND consumed_at IS NOT NULL)
  )
);

CREATE INDEX customer_qr_token_customer_active_idx
  ON customer_qr_token (customer_id, expires_at)
  WHERE revoked_at IS NULL AND consumed_at IS NULL;

CREATE TABLE qr_operation_context (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES customer(id) ON DELETE RESTRICT,
  membership_id uuid,
  qr_token_id uuid NOT NULL REFERENCES customer_qr_token(id) ON DELETE RESTRICT,
  resolution_status text NOT NULL
    CHECK (resolution_status IN ('MEMBERSHIP_FOUND', 'MEMBERSHIP_REQUIRED')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT qr_operation_context_token_key UNIQUE (qr_token_id),
  CONSTRAINT qr_operation_context_store_fkey
    FOREIGN KEY (tenant_id, store_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT qr_operation_context_staff_membership_fkey
    FOREIGN KEY (tenant_id, staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT qr_operation_context_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT qr_operation_context_resolution_check CHECK (
    (resolution_status = 'MEMBERSHIP_FOUND' AND membership_id IS NOT NULL)
    OR (resolution_status = 'MEMBERSHIP_REQUIRED' AND membership_id IS NULL)
  ),
  CONSTRAINT qr_operation_context_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX qr_operation_context_tenant_expiry_idx
  ON qr_operation_context (tenant_id, expires_at, id);

ALTER TABLE qr_operation_context ENABLE ROW LEVEL SECURITY;
ALTER TABLE qr_operation_context FORCE ROW LEVEL SECURITY;
CREATE POLICY qr_operation_context_tenant_policy ON qr_operation_context
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

CREATE FUNCTION fideleo_issue_customer_qr_token(
  input_id uuid,
  input_customer_id uuid,
  input_token_hash bytea,
  input_issued_at timestamptz,
  input_expires_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer QR scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1
  FROM public.customer
  WHERE id = input_customer_id
  FOR UPDATE;

  UPDATE public.customer_qr_token
  SET revoked_at = GREATEST(input_issued_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL
    AND consumed_at IS NULL
    AND expires_at > input_issued_at;

  INSERT INTO public.customer_qr_token (
    id, customer_id, token_hash, issued_at, expires_at, revoked_at, consumed_at
  ) VALUES (
    input_id, input_customer_id, input_token_hash, input_issued_at, input_expires_at, NULL, NULL
  );
END;
$$;

CREATE FUNCTION fideleo_revoke_customer_qr_tokens(
  input_customer_id uuid,
  input_revoked_at timestamptz
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affected bigint;
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer QR scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1
  FROM public.customer
  WHERE id = input_customer_id
  FOR UPDATE;

  UPDATE public.customer_qr_token
  SET revoked_at = GREATEST(input_revoked_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL
    AND consumed_at IS NULL
    AND expires_at > input_revoked_at;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

CREATE FUNCTION fideleo_consume_customer_qr_token(
  input_token_hash bytea,
  input_consumed_at timestamptz
)
RETURNS TABLE (qr_token_id uuid, qr_customer_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.customer_qr_token
  SET consumed_at = input_consumed_at
  WHERE token_hash = input_token_hash
    AND expires_at > input_consumed_at
    AND revoked_at IS NULL
    AND consumed_at IS NULL
  RETURNING id, customer_id
$$;

REVOKE ALL ON customer_qr_token FROM fideleo_app;
REVOKE ALL ON FUNCTION fideleo_issue_customer_qr_token(uuid, uuid, bytea, timestamptz, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_revoke_customer_qr_tokens(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_consume_customer_qr_token(bytea, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_issue_customer_qr_token(uuid, uuid, bytea, timestamptz, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_revoke_customer_qr_tokens(uuid, timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_consume_customer_qr_token(bytea, timestamptz) TO fideleo_app;

GRANT SELECT, INSERT ON qr_operation_context TO fideleo_app;
REVOKE UPDATE, DELETE, TRUNCATE ON qr_operation_context FROM fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
