-- FID-99 : préparation à la mise en production.
--
-- 1. ADR-014 §10 (proposé) : rescanner l'affiche ne doit plus annuler la carte déjà installée.
--    Cette fonction donne au Customer propriétaire la carte active de sa Membership, avec le
--    hachage du code : l'API recalcule le code et ne le redonne que s'il correspond.
CREATE FUNCTION fideleo_current_wallet_card(input_membership_id uuid)
RETURNS TABLE (
  card_id uuid,
  card_tenant_id uuid,
  card_code_hash bytea,
  card_revision bigint,
  card_issued_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  owner_customer_id uuid := public.fideleo_current_customer_id();
  target public.membership%ROWTYPE;
BEGIN
  SELECT * INTO target FROM public.membership WHERE id = input_membership_id;

  IF owner_customer_id IS NULL OR NOT FOUND
     OR target.customer_id IS DISTINCT FROM owner_customer_id THEN
    RAISE EXCEPTION 'Wallet card scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF target.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Wallet card requires an active Membership.' USING ERRCODE = 'P4781';
  END IF;

  RETURN QUERY
  SELECT card.id, card.tenant_id, card.code_hash, revision.revision, card.issued_at
  FROM public.wallet_card card
  JOIN public.wallet_card_revision revision
    ON revision.tenant_id = card.tenant_id AND revision.membership_id = card.membership_id
  WHERE card.tenant_id = target.tenant_id
    AND card.membership_id = target.id
    AND card.revoked_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_current_wallet_card(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_current_wallet_card(uuid) TO fideleo_app;

-- 2. Console superadmin : le compteur ne regardait que les récompenses accordées par le système
--    (`reward_grant`) et restait à 0 pour les remises en caisse. Il compte maintenant les
--    récompenses réellement remises. Le nom de colonne est gardé (contrat de l'API v1).
CREATE OR REPLACE FUNCTION fideleo_platform_network_activity(input_since timestamptz)
RETURNS TABLE (active_members bigint, accepted_activities bigint, reward_grants bigint)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_since IS NULL THEN
    RAISE EXCEPTION 'Network activity window is invalid.' USING ERRCODE = 'P4001';
  END IF;
  RETURN QUERY SELECT
    (SELECT count(*) FROM public.membership WHERE status = 'ACTIVE'),
    (SELECT count(*) FROM public.activity
      WHERE status = 'ACCEPTED' AND occurred_at >= input_since),
    (SELECT count(*) FROM public.redemption
      WHERE status = 'FULFILLED' AND fulfilled_at >= input_since);
END;
$$;
