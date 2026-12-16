-- FID-85 (lot A7, ADR-018 proposé) : remise d'une récompense en caisse à un client qui n'a que sa
-- carte Wallet. Le code de carte identifie la Membership (FID-78) mais ne permet aucune remise ;
-- la remise exige en plus un code de retrait à 4 chiffres, affiché au dos de la carte Wallet
-- quand une récompense est disponible et dit par le client au caissier.
--
-- - un code par Membership, tiré au hasard, changé après chaque retrait ;
-- - 5 codes faux bloquent les retraits de la Membership pendant 15 minutes ;
-- - une lecture de carte (wallet_card_resolution) sert à un seul retrait.

CREATE FUNCTION fideleo_random_withdrawal_code()
RETURNS text
LANGUAGE sql
VOLATILE
SET search_path = pg_catalog
AS $$
  -- 32 bits issus du générateur cryptographique de gen_random_uuid ; biais modulo < 0,0003 %.
  SELECT lpad(
    ((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(32)::bigint) % 10000)::text,
    4,
    '0'
  )
$$;

CREATE TABLE membership_withdrawal_code (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[0-9]{4}$'),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  locked_until timestamptz,
  rotated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, membership_id),
  -- Le code n'a pas de sens sans sa Membership : il disparaît avec elle (effacement, nettoyage).
  CONSTRAINT membership_withdrawal_code_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE CASCADE
);

-- Un retrait par lecture de carte : la clé primaire interdit de réutiliser une lecture.
CREATE TABLE wallet_counter_redemption (
  resolution_id uuid PRIMARY KEY REFERENCES wallet_card_resolution(id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT wallet_counter_redemption_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT wallet_counter_redemption_staff_fkey
    FOREIGN KEY (tenant_id, staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE membership_withdrawal_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_withdrawal_code FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_withdrawal_code_tenant_policy ON membership_withdrawal_code
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
ALTER TABLE wallet_counter_redemption ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_counter_redemption FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_counter_redemption_tenant_policy ON wallet_counter_redemption
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
-- Aucun accès direct : seulement par les fonctions ci-dessous.
REVOKE ALL ON membership_withdrawal_code, wallet_counter_redemption
  FROM PUBLIC, fideleo_app, fideleo_worker;

INSERT INTO membership_withdrawal_code (tenant_id, membership_id, code, rotated_at)
SELECT membership.tenant_id, membership.id, fideleo_random_withdrawal_code(), now()
FROM membership;

CREATE FUNCTION fideleo_membership_withdrawal_code_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.membership_withdrawal_code (tenant_id, membership_id, code, rotated_at)
  VALUES (NEW.tenant_id, NEW.id, public.fideleo_random_withdrawal_code(), NEW.created_at)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

CREATE TRIGGER membership_withdrawal_code_insert_trigger
  AFTER INSERT ON membership
  FOR EACH ROW EXECUTE FUNCTION fideleo_membership_withdrawal_code_on_insert();

-- Code affiché sur la carte Wallet, lu par le runtime dans le contexte du Tenant.
CREATE FUNCTION fideleo_wallet_card_withdrawal_code(input_tenant_id uuid, input_membership_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT code.code
  FROM public.membership_withdrawal_code code
  WHERE code.tenant_id = input_tenant_id
    AND code.membership_id = input_membership_id
    AND input_tenant_id = public.fideleo_current_tenant_id()
    AND public.fideleo_current_customer_id() IS NULL
$$;

-- Vérifie la lecture de carte et le code de retrait, dans la transaction du retrait.
-- Résultat : CODE_INVALID (rien n'est écrit ; l'appelant compte l'échec à part, après
-- annulation) ou OK (lecture consommée, code changé, compteur remis à zéro, carte à renvoyer).
CREATE FUNCTION fideleo_withdrawal_prepare_redemption(
  input_tenant_id uuid,
  input_store_id uuid,
  input_staff_membership_id uuid,
  input_resolution_id uuid,
  input_code text,
  input_now timestamptz
)
RETURNS TABLE (outcome text, membership_id uuid, customer_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  resolution_row public.wallet_card_resolution%ROWTYPE;
  code_row public.membership_withdrawal_code%ROWTYPE;
  owner_id uuid;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_store_id IS NULL OR input_staff_membership_id IS NULL
    OR input_resolution_id IS NULL OR input_now IS NULL
    OR input_code IS NULL OR input_code !~ '^[0-9]{4}$'
  THEN RAISE EXCEPTION 'Counter redemption input is invalid.' USING ERRCODE = 'P3801'; END IF;

  SELECT * INTO resolution_row FROM public.wallet_card_resolution resolution
  WHERE resolution.tenant_id = input_tenant_id AND resolution.id = input_resolution_id
    AND resolution.store_id = input_store_id
    AND resolution.staff_membership_id = input_staff_membership_id
    AND resolution.expires_at > input_now;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.wallet_counter_redemption used
    WHERE used.resolution_id = input_resolution_id
  ) THEN
    RAISE EXCEPTION 'Wallet card reading is not usable.' USING ERRCODE = 'P3802';
  END IF;

  SELECT membership.customer_id INTO owner_id FROM public.membership membership
  WHERE membership.tenant_id = input_tenant_id AND membership.id = resolution_row.membership_id
    AND membership.status = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet card reading is not usable.' USING ERRCODE = 'P3802';
  END IF;

  SELECT * INTO code_row FROM public.membership_withdrawal_code code
  WHERE code.tenant_id = input_tenant_id AND code.membership_id = resolution_row.membership_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet card reading is not usable.' USING ERRCODE = 'P3802';
  END IF;
  IF code_row.locked_until IS NOT NULL AND code_row.locked_until > input_now THEN
    RAISE EXCEPTION 'Withdrawal code is locked.' USING ERRCODE = 'P3803';
  END IF;
  IF code_row.code <> input_code THEN
    RETURN QUERY SELECT 'CODE_INVALID'::text, resolution_row.membership_id, owner_id;
    RETURN;
  END IF;

  INSERT INTO public.wallet_counter_redemption (
    resolution_id, tenant_id, membership_id, staff_membership_id, created_at
  ) VALUES (
    input_resolution_id, input_tenant_id, resolution_row.membership_id,
    input_staff_membership_id, input_now
  );
  UPDATE public.membership_withdrawal_code rotated
  SET code = public.fideleo_random_withdrawal_code(), failed_attempts = 0, locked_until = NULL,
      rotated_at = input_now
  WHERE rotated.tenant_id = input_tenant_id
    AND rotated.membership_id = resolution_row.membership_id;
  -- Le nouveau code n'est affiché qu'à la prochaine récompense : la carte est renvoyée.
  PERFORM public.fideleo_mark_wallet_card_syncs_dirty(
    input_tenant_id, resolution_row.membership_id, NULL
  );
  RETURN QUERY SELECT 'OK'::text, resolution_row.membership_id, owner_id;
END;
$$;

-- Compte un code faux, dans sa propre transaction ; 5 échecs = blocage de 15 minutes.
CREATE FUNCTION fideleo_record_withdrawal_code_failure(
  input_tenant_id uuid,
  input_store_id uuid,
  input_staff_membership_id uuid,
  input_resolution_id uuid,
  input_now timestamptz
)
RETURNS TABLE (failed_attempts integer, locked_until timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  target_membership_id uuid;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
    OR input_now IS NULL
  THEN RAISE EXCEPTION 'Counter redemption input is invalid.' USING ERRCODE = 'P3801'; END IF;
  SELECT resolution.membership_id INTO target_membership_id
  FROM public.wallet_card_resolution resolution
  WHERE resolution.tenant_id = input_tenant_id AND resolution.id = input_resolution_id
    AND resolution.store_id = input_store_id
    AND resolution.staff_membership_id = input_staff_membership_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet card reading is not usable.' USING ERRCODE = 'P3802';
  END IF;
  RETURN QUERY
  UPDATE public.membership_withdrawal_code code
  SET failed_attempts = CASE WHEN code.failed_attempts >= 4 THEN 0 ELSE code.failed_attempts + 1 END,
      locked_until = CASE
        WHEN code.failed_attempts >= 4 THEN input_now + interval '15 minutes'
        ELSE code.locked_until
      END
  WHERE code.tenant_id = input_tenant_id AND code.membership_id = target_membership_id
  RETURNING code.failed_attempts, code.locked_until;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_random_withdrawal_code() FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_membership_withdrawal_code_on_insert()
  FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_wallet_card_withdrawal_code(uuid, uuid) FROM PUBLIC, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_wallet_card_withdrawal_code(uuid, uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_withdrawal_prepare_redemption(uuid, uuid, uuid, uuid, text, timestamptz)
  FROM PUBLIC, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_withdrawal_prepare_redemption(uuid, uuid, uuid, uuid, text, timestamptz)
  TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_record_withdrawal_code_failure(uuid, uuid, uuid, uuid, timestamptz)
  FROM PUBLIC, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_record_withdrawal_code_failure(uuid, uuid, uuid, uuid, timestamptz)
  TO fideleo_app;
