-- FID-78 (ADR-014, proposé) : carte de fidélité Wallet, étape 2.
-- Un code de carte fixe par Membership, stocké haché (SHA-256), révocable et renouvelable.
-- Le code suffit à identifier la Membership en caisse ; il ne permet aucune remise de
-- récompense (la remise reste liée au nonce de Redemption, FID-36/37).

CREATE TABLE wallet_card (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  code_hash bytea NOT NULL,
  issued_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT wallet_card_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT wallet_card_code_hash_key UNIQUE (code_hash),
  CONSTRAINT wallet_card_code_hash_length_check CHECK (octet_length(code_hash) = 32),
  CONSTRAINT wallet_card_revocation_check CHECK (revoked_at IS NULL OR revoked_at >= issued_at)
);

CREATE UNIQUE INDEX wallet_card_one_active_per_membership_idx
  ON wallet_card (tenant_id, membership_id)
  WHERE revoked_at IS NULL;

-- Révision monotone de la carte affichée chez les fournisseurs (ADR-014 §6).
CREATE TABLE wallet_card_revision (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, membership_id),
  CONSTRAINT wallet_card_revision_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT
);

-- Journal des lectures de carte en caisse (append-only), pour l'audit et la détection d'abus.
CREATE TABLE wallet_card_resolution (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  wallet_card_id uuid NOT NULL REFERENCES wallet_card(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT wallet_card_resolution_store_fkey
    FOREIGN KEY (tenant_id, store_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT wallet_card_resolution_staff_membership_fkey
    FOREIGN KEY (tenant_id, staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT wallet_card_resolution_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT wallet_card_resolution_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX wallet_card_resolution_card_idx
  ON wallet_card_resolution (tenant_id, wallet_card_id, created_at);

ALTER TABLE wallet_card ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_card FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_card_tenant_select_policy ON wallet_card
  FOR SELECT
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

ALTER TABLE wallet_card_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_card_revision FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_card_revision_tenant_select_policy ON wallet_card_revision
  FOR SELECT
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

ALTER TABLE wallet_card_resolution ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_card_resolution FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_card_resolution_tenant_policy ON wallet_card_resolution
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

-- Émission par le Customer propriétaire d'une Membership ACTIVE : révoque la carte active
-- précédente, enregistre le nouveau hachage et incrémente la révision de carte.
CREATE FUNCTION fideleo_issue_wallet_card(
  input_id uuid,
  input_membership_id uuid,
  input_code_hash bytea,
  input_issued_at timestamptz
)
RETURNS TABLE (card_tenant_id uuid, card_revision bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  owner_customer_id uuid := public.fideleo_current_customer_id();
  target public.membership%ROWTYPE;
  next_revision bigint;
BEGIN
  IF owner_customer_id IS NULL OR input_issued_at IS NULL THEN
    RAISE EXCEPTION 'Wallet card scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO target
  FROM public.membership
  WHERE id = input_membership_id
  FOR UPDATE;

  IF NOT FOUND OR target.customer_id IS DISTINCT FROM owner_customer_id THEN
    RAISE EXCEPTION 'Wallet card scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF target.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Wallet card requires an active Membership.' USING ERRCODE = 'P4781';
  END IF;

  UPDATE public.wallet_card
  SET revoked_at = GREATEST(input_issued_at, issued_at)
  WHERE tenant_id = target.tenant_id
    AND membership_id = target.id
    AND revoked_at IS NULL;

  INSERT INTO public.wallet_card (id, tenant_id, membership_id, code_hash, issued_at, revoked_at)
  VALUES (input_id, target.tenant_id, target.id, input_code_hash, input_issued_at, NULL);

  INSERT INTO public.wallet_card_revision (tenant_id, membership_id, revision, updated_at)
  VALUES (target.tenant_id, target.id, 1, input_issued_at)
  ON CONFLICT (tenant_id, membership_id) DO UPDATE
    SET revision = public.wallet_card_revision.revision + 1,
        updated_at = GREATEST(public.wallet_card_revision.updated_at, EXCLUDED.updated_at)
  RETURNING revision INTO next_revision;

  RETURN QUERY SELECT target.tenant_id, next_revision;
END;
$$;

-- Révocation par le Customer propriétaire (perte ou partage de la carte).
CREATE FUNCTION fideleo_revoke_wallet_cards(
  input_membership_id uuid,
  input_revoked_at timestamptz
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  owner_customer_id uuid := public.fideleo_current_customer_id();
  target public.membership%ROWTYPE;
  affected bigint;
BEGIN
  IF owner_customer_id IS NULL OR input_revoked_at IS NULL THEN
    RAISE EXCEPTION 'Wallet card scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO target
  FROM public.membership
  WHERE id = input_membership_id
  FOR UPDATE;

  IF NOT FOUND OR target.customer_id IS DISTINCT FROM owner_customer_id THEN
    RAISE EXCEPTION 'Wallet card scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.wallet_card
  SET revoked_at = GREATEST(input_revoked_at, issued_at)
  WHERE tenant_id = target.tenant_id
    AND membership_id = target.id
    AND revoked_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;

  IF affected > 0 THEN
    UPDATE public.wallet_card_revision
    SET revision = revision + 1,
        updated_at = GREATEST(updated_at, input_revoked_at)
    WHERE tenant_id = target.tenant_id
      AND membership_id = target.id;
  END IF;
  RETURN affected;
END;
$$;

REVOKE ALL ON wallet_card, wallet_card_revision, wallet_card_resolution FROM PUBLIC;
REVOKE ALL ON wallet_card, wallet_card_revision FROM fideleo_app;
GRANT SELECT ON wallet_card, wallet_card_revision TO fideleo_app;
GRANT SELECT, INSERT ON wallet_card_resolution TO fideleo_app;
REVOKE UPDATE, DELETE, TRUNCATE ON wallet_card_resolution FROM fideleo_app;

REVOKE ALL ON FUNCTION fideleo_issue_wallet_card(uuid, uuid, bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_revoke_wallet_cards(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_issue_wallet_card(uuid, uuid, bytea, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_revoke_wallet_cards(uuid, timestamptz) TO fideleo_app;
