CREATE TABLE customer_export_grant (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer(id) ON DELETE RESTRICT,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  downloaded_at timestamptz,
  CONSTRAINT customer_export_grant_expiry_check CHECK (expires_at > issued_at),
  CONSTRAINT customer_export_grant_timestamps_check CHECK (
    (revoked_at IS NULL OR revoked_at >= issued_at)
    AND (downloaded_at IS NULL OR downloaded_at >= issued_at)
  )
);

CREATE INDEX customer_export_grant_customer_active_idx
  ON customer_export_grant (customer_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE customer_erasure_journal (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer(id) ON DELETE RESTRICT,
  erasure_version integer NOT NULL CHECK (erasure_version = 1),
  event_type text NOT NULL CHECK (event_type IN ('REQUESTED', 'APPLIED')),
  occurred_at timestamptz NOT NULL,
  CONSTRAINT customer_erasure_journal_event_key
    UNIQUE (customer_id, erasure_version, event_type)
);

CREATE INDEX customer_erasure_journal_applied_idx
  ON customer_erasure_journal (occurred_at, customer_id)
  WHERE event_type = 'APPLIED';

CREATE FUNCTION fideleo_create_customer_export_grant(
  input_id uuid,
  input_customer_id uuid,
  input_issued_at timestamptz,
  input_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer export scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1
  FROM public.customer
  WHERE id = input_customer_id
    AND status = 'ACTIVE'
    AND NOT EXISTS (
      SELECT 1 FROM public.customer_erasure_journal
      WHERE customer_id = input_customer_id AND erasure_version = 1
    )
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.customer_export_grant (
    id, customer_id, issued_at, expires_at, revoked_at, downloaded_at
  ) VALUES (
    input_id, input_customer_id, input_issued_at, input_expires_at, NULL, NULL
  );
  RETURN true;
END;
$$;

CREATE FUNCTION fideleo_lock_customer_export_download(
  input_customer_id uuid,
  input_export_id uuid,
  input_downloaded_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer export scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1
  FROM public.customer
  WHERE id = input_customer_id
    AND status = 'ACTIVE'
    AND NOT EXISTS (
      SELECT 1 FROM public.customer_erasure_journal
      WHERE customer_id = input_customer_id AND erasure_version = 1
    )
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.customer_export_grant
  SET downloaded_at = COALESCE(downloaded_at, input_downloaded_at)
  WHERE id = input_export_id
    AND customer_id = input_customer_id
    AND revoked_at IS NULL
    AND expires_at > input_downloaded_at;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION fideleo_close_customer(
  input_customer_id uuid,
  input_closed_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer closure scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1 FROM public.customer WHERE id = input_customer_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.customer
  SET status = 'CLOSED',
      closed_at = COALESCE(closed_at, GREATEST(input_closed_at, created_at)),
      updated_at = CASE
        WHEN status = 'ACTIVE' THEN GREATEST(updated_at, input_closed_at)
        ELSE updated_at
      END
  WHERE id = input_customer_id;

  UPDATE public.customer_qr_token
  SET revoked_at = GREATEST(input_closed_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL
    AND consumed_at IS NULL
    AND expires_at > input_closed_at;

  UPDATE public.customer_export_grant
  SET revoked_at = GREATEST(input_closed_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL
    AND expires_at > input_closed_at;

  RETURN true;
END;
$$;

CREATE FUNCTION fideleo_request_customer_erasure(
  input_id uuid,
  input_customer_id uuid,
  input_requested_at timestamptz
)
RETURNS TABLE (erased_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer erasure scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1 FROM public.customer WHERE id = input_customer_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.customer_erasure_journal (
    id, customer_id, erasure_version, event_type, occurred_at
  ) VALUES (
    input_id, input_customer_id, 1, 'REQUESTED', input_requested_at
  ) ON CONFLICT (customer_id, erasure_version, event_type) DO NOTHING;

  UPDATE public.customer
  SET status = 'CLOSED',
      closed_at = COALESCE(closed_at, GREATEST(input_requested_at, created_at)),
      updated_at = CASE
        WHEN status = 'ACTIVE' THEN GREATEST(updated_at, input_requested_at)
        ELSE updated_at
      END
  WHERE id = input_customer_id;

  UPDATE public.customer_qr_token
  SET revoked_at = GREATEST(input_requested_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL
    AND consumed_at IS NULL;

  UPDATE public.customer_export_grant
  SET revoked_at = GREATEST(input_requested_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL;

  RETURN QUERY
  SELECT occurred_at
  FROM public.customer_erasure_journal
  WHERE customer_id = input_customer_id
    AND erasure_version = 1
    AND event_type = 'REQUESTED';
END;
$$;

CREATE FUNCTION fideleo_apply_customer_erasure(
  input_id uuid,
  input_customer_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  canonical_erased_at timestamptz;
BEGIN
  IF input_customer_id IS DISTINCT FROM public.fideleo_current_customer_id() THEN
    RAISE EXCEPTION 'Customer erasure scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1 FROM public.customer WHERE id = input_customer_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT occurred_at INTO canonical_erased_at
  FROM public.customer_erasure_journal
  WHERE customer_id = input_customer_id
    AND erasure_version = 1
    AND event_type = 'REQUESTED';
  IF canonical_erased_at IS NULL THEN
    RAISE EXCEPTION 'Customer erasure was not journaled.' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.customer
  SET provider = 'erased',
      subject = 'erased:' || id::text,
      verified_email = 'erased+' || id::text || '@example.invalid',
      email_verified_at = canonical_erased_at,
      status = 'CLOSED',
      updated_at = GREATEST(updated_at, canonical_erased_at),
      closed_at = COALESCE(closed_at, GREATEST(canonical_erased_at, created_at))
  WHERE id = input_customer_id;

  UPDATE public.customer_qr_token
  SET revoked_at = GREATEST(canonical_erased_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL
    AND consumed_at IS NULL;

  UPDATE public.customer_export_grant
  SET revoked_at = GREATEST(canonical_erased_at, issued_at)
  WHERE customer_id = input_customer_id
    AND revoked_at IS NULL;

  INSERT INTO public.customer_erasure_journal (
    id, customer_id, erasure_version, event_type, occurred_at
  ) VALUES (
    input_id, input_customer_id, 1, 'APPLIED', canonical_erased_at
  ) ON CONFLICT (customer_id, erasure_version, event_type) DO NOTHING;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION fideleo_issue_customer_qr_token(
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
  WHERE id = input_customer_id AND status = 'ACTIVE'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Closed Customer cannot issue a QR token.' USING ERRCODE = 'check_violation';
  END IF;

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

CREATE OR REPLACE FUNCTION fideleo_consume_customer_qr_token(
  input_token_hash bytea,
  input_consumed_at timestamptz
)
RETURNS TABLE (qr_token_id uuid, qr_customer_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  token_customer_id uuid;
BEGIN
  SELECT customer_id INTO token_customer_id
  FROM public.customer_qr_token
  WHERE token_hash = input_token_hash
    AND expires_at > input_consumed_at
    AND revoked_at IS NULL
    AND consumed_at IS NULL;
  IF token_customer_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.customer
  WHERE id = token_customer_id AND status = 'ACTIVE'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.customer_qr_token
  SET consumed_at = input_consumed_at
  WHERE token_hash = input_token_hash
    AND customer_id = token_customer_id
    AND expires_at > input_consumed_at
    AND revoked_at IS NULL
    AND consumed_at IS NULL
  RETURNING id, customer_id;
END;
$$;

DROP POLICY consent_decision_customer_insert_policy ON consent_decision;
CREATE POLICY consent_decision_customer_insert_policy ON consent_decision
  FOR INSERT
  WITH CHECK (
    collection_source = 'CUSTOMER_APP'
    AND EXISTS (
      SELECT 1
      FROM membership
      JOIN customer ON customer.id = membership.customer_id
      WHERE membership.tenant_id = consent_decision.tenant_id
        AND membership.id = consent_decision.membership_id
        AND membership.customer_id = fideleo_current_customer_id()
        AND membership.status <> 'CLOSED'
        AND customer.status = 'ACTIVE'
    )
  );

REVOKE ALL ON customer_export_grant FROM fideleo_app;
REVOKE ALL ON customer_erasure_journal FROM fideleo_app;

REVOKE ALL ON FUNCTION fideleo_create_customer_export_grant(uuid, uuid, timestamptz, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_lock_customer_export_download(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_close_customer(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_request_customer_erasure(uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_apply_customer_erasure(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION fideleo_create_customer_export_grant(uuid, uuid, timestamptz, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_lock_customer_export_download(uuid, uuid, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_close_customer(uuid, timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_request_customer_erasure(uuid, uuid, timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_apply_customer_erasure(uuid, uuid) TO fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
