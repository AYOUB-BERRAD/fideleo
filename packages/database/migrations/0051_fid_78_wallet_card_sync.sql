-- FID-78 (ADR-014 §6, proposé) : synchronisation des cartes Wallet chez les fournisseurs.
-- PostgreSQL fait foi. Un déclencheur incrémente dirty_version à chaque changement visible sur la
-- carte (écriture au ledger, réservation, statut de Membership, révocation). Le worker relit l'état
-- complet et n'appelle le fournisseur que si l'empreinte de l'affichage a changé.

CREATE TABLE wallet_card_sync (
  wallet_card_id uuid NOT NULL REFERENCES wallet_card(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider IN ('GOOGLE_WALLET', 'APPLE_WALLET')),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'FAILED')),
  dirty_version bigint NOT NULL CHECK (dirty_version > 0),
  synced_version bigint NOT NULL DEFAULT 0 CHECK (synced_version >= 0),
  synced_state_hash bytea CHECK (synced_state_hash IS NULL OR octet_length(synced_state_hash) = 32),
  due_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner text CHECK (lease_owner IS NULL OR char_length(lease_owner) BETWEEN 1 AND 120),
  lease_expires_at timestamptz,
  last_error_code text CHECK (
    last_error_code IS NULL
    OR (char_length(last_error_code) BETWEEN 1 AND 80 AND last_error_code ~ '^[A-Z0-9_]+$')
  ),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (wallet_card_id, provider),
  CONSTRAINT wallet_card_sync_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT wallet_card_sync_lease_check CHECK (
    (lease_owner IS NULL) = (lease_expires_at IS NULL)
  ),
  CONSTRAINT wallet_card_sync_versions_check CHECK (synced_version <= dirty_version),
  CONSTRAINT wallet_card_sync_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX wallet_card_sync_membership_idx ON wallet_card_sync (tenant_id, membership_id);
CREATE INDEX wallet_card_sync_due_idx
  ON wallet_card_sync (due_at, wallet_card_id, provider)
  WHERE status = 'ACTIVE' AND due_at IS NOT NULL;

ALTER TABLE wallet_card_sync ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_card_sync FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_card_sync_tenant_select_policy ON wallet_card_sync
  FOR SELECT
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

-- Marque les cartes d'une Membership à resynchroniser. Une carte en attente de nouvel essai garde
-- son délai ; une carte abandonnée (FAILED) repart pour une nouvelle série d'essais.
CREATE FUNCTION fideleo_mark_wallet_card_syncs_dirty(
  input_tenant_id uuid,
  input_membership_id uuid,
  input_wallet_card_id uuid
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.wallet_card_sync
  SET dirty_version = dirty_version + 1,
      due_at = CASE WHEN status = 'FAILED' OR due_at IS NULL THEN now() ELSE due_at END,
      attempt_count = CASE WHEN status = 'FAILED' THEN 0 ELSE attempt_count END,
      status = 'ACTIVE',
      updated_at = GREATEST(updated_at, now())
  WHERE tenant_id = input_tenant_id
    AND (
      (input_membership_id IS NOT NULL AND membership_id = input_membership_id)
      OR (input_wallet_card_id IS NOT NULL AND wallet_card_id = input_wallet_card_id)
    )
$$;

CREATE FUNCTION fideleo_wallet_card_sync_on_account_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  target_membership_id uuid;
BEGIN
  SELECT account.membership_id INTO target_membership_id
  FROM public.loyalty_account account
  WHERE account.tenant_id = NEW.tenant_id AND account.id = NEW.account_id;
  IF target_membership_id IS NOT NULL THEN
    PERFORM public.fideleo_mark_wallet_card_syncs_dirty(NEW.tenant_id, target_membership_id, NULL);
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION fideleo_wallet_card_sync_on_membership_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.fideleo_mark_wallet_card_syncs_dirty(NEW.tenant_id, NEW.id, NULL);
  RETURN NULL;
END;
$$;

CREATE FUNCTION fideleo_wallet_card_sync_on_card_revocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.fideleo_mark_wallet_card_syncs_dirty(NEW.tenant_id, NULL, NEW.id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER wallet_card_sync_ledger_entry_trigger
  AFTER INSERT ON ledger_entry
  FOR EACH ROW EXECUTE FUNCTION fideleo_wallet_card_sync_on_account_change();

CREATE TRIGGER wallet_card_sync_loyalty_hold_trigger
  AFTER INSERT OR UPDATE OF status ON loyalty_hold
  FOR EACH ROW EXECUTE FUNCTION fideleo_wallet_card_sync_on_account_change();

CREATE TRIGGER wallet_card_sync_membership_trigger
  AFTER UPDATE OF status ON membership
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_membership_change();

CREATE TRIGGER wallet_card_sync_card_revocation_trigger
  AFTER UPDATE OF revoked_at ON wallet_card
  FOR EACH ROW
  WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_card_revocation();

-- Inscription d'une carte chez un fournisseur, par le Customer propriétaire, au moment où il
-- reçoit son lien « Ajouter à Wallet ». Idempotente. Avec input_start_synced, la carte part
-- synchronisée : le lien, produit APRÈS cette inscription, porte déjà l'état affiché, et tout
-- changement postérieur à l'inscription est marqué par les déclencheurs puis envoyé. L'empreinte
-- reste vide : le premier changement est donc toujours envoyé.
CREATE FUNCTION fideleo_register_wallet_card_sync(
  input_wallet_card_id uuid,
  input_provider text,
  input_registered_at timestamptz,
  input_start_synced boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  owner_customer_id uuid := public.fideleo_current_customer_id();
  card public.wallet_card%ROWTYPE;
BEGIN
  IF owner_customer_id IS NULL OR input_registered_at IS NULL
    OR input_provider NOT IN ('GOOGLE_WALLET', 'APPLE_WALLET')
    OR input_start_synced IS NULL
  THEN
    RAISE EXCEPTION 'Wallet card sync scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT wallet_card.* INTO card
  FROM public.wallet_card
  JOIN public.membership
    ON membership.tenant_id = wallet_card.tenant_id
   AND membership.id = wallet_card.membership_id
  WHERE wallet_card.id = input_wallet_card_id
    AND wallet_card.revoked_at IS NULL
    AND membership.customer_id = owner_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet card sync scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.wallet_card_sync (
    wallet_card_id, provider, tenant_id, membership_id, status, dirty_version, synced_version,
    synced_state_hash, due_at, attempt_count, lease_owner, lease_expires_at, last_error_code,
    created_at, updated_at
  ) VALUES (
    card.id, input_provider, card.tenant_id, card.membership_id, 'ACTIVE', 1,
    CASE WHEN input_start_synced THEN 1 ELSE 0 END,
    NULL,
    CASE WHEN input_start_synced THEN NULL ELSE input_registered_at END,
    0, NULL, NULL, NULL, input_registered_at, input_registered_at
  )
  ON CONFLICT (wallet_card_id, provider) DO NOTHING;
END;
$$;

-- Worker : réserve des synchronisations dues, avec bail exclusif.
CREATE FUNCTION fideleo_claim_wallet_card_syncs(
  input_owner text,
  input_now timestamptz,
  input_lease_ms integer,
  input_limit integer
)
RETURNS TABLE (
  wallet_card_id uuid,
  provider text,
  tenant_id uuid,
  dirty_version bigint,
  attempt_count integer,
  synced_state_hash bytea
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF input_owner IS NULL OR char_length(input_owner) NOT BETWEEN 1 AND 120
    OR input_now IS NULL OR input_lease_ms NOT BETWEEN 1000 AND 600000
    OR input_limit NOT BETWEEN 1 AND 100
  THEN
    RAISE EXCEPTION 'Wallet card sync claim input is invalid.' USING ERRCODE = 'P4782';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT sync.wallet_card_id, sync.provider
    FROM public.wallet_card_sync sync
    WHERE sync.status = 'ACTIVE'
      AND sync.due_at IS NOT NULL
      AND sync.due_at <= input_now
      AND sync.dirty_version > sync.synced_version
      AND (sync.lease_expires_at IS NULL OR sync.lease_expires_at <= input_now)
    ORDER BY sync.due_at, sync.wallet_card_id, sync.provider
    LIMIT input_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.wallet_card_sync sync
  SET lease_owner = input_owner,
      lease_expires_at = input_now + make_interval(secs => input_lease_ms / 1000.0),
      updated_at = GREATEST(sync.updated_at, input_now)
  FROM due
  WHERE sync.wallet_card_id = due.wallet_card_id AND sync.provider = due.provider
  RETURNING sync.wallet_card_id, sync.provider, sync.tenant_id, sync.dirty_version,
    sync.attempt_count, sync.synced_state_hash;
END;
$$;

-- Worker : termine une synchronisation réservée (voir le commentaire de la mise à jour ci-dessous).
CREATE FUNCTION fideleo_complete_wallet_card_sync(
  input_wallet_card_id uuid,
  input_provider text,
  input_owner text,
  input_dirty_version bigint,
  input_now timestamptz,
  input_outcome text,
  input_state_hash bytea,
  input_error_code text,
  input_retry_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affected integer;
BEGIN
  IF input_now IS NULL OR input_outcome NOT IN ('SYNCED', 'RETRY', 'FAILED')
    OR (input_outcome = 'SYNCED' AND octet_length(input_state_hash) IS DISTINCT FROM 32)
    OR (input_outcome = 'RETRY' AND (input_retry_at IS NULL OR input_retry_at < input_now))
    OR (input_outcome <> 'SYNCED' AND input_error_code IS NULL)
  THEN
    RAISE EXCEPTION 'Wallet card sync completion input is invalid.' USING ERRCODE = 'P4782';
  END IF;

  -- Un changement survenu pendant l'appel (dirty_version plus récent) n'est jamais abandonné :
  -- même après un échec définitif de l'ancienne version, la carte reste active et due pour la
  -- nouvelle, avec un compteur d'essais remis à zéro.
  UPDATE public.wallet_card_sync sync
  SET synced_version = CASE
        WHEN input_outcome = 'SYNCED' THEN GREATEST(sync.synced_version, input_dirty_version)
        ELSE sync.synced_version
      END,
      synced_state_hash = CASE
        WHEN input_outcome = 'SYNCED' THEN input_state_hash ELSE sync.synced_state_hash
      END,
      status = CASE
        WHEN input_outcome = 'FAILED' AND sync.dirty_version <= input_dirty_version THEN 'FAILED'
        ELSE 'ACTIVE'
      END,
      due_at = CASE
        WHEN input_outcome = 'RETRY' THEN input_retry_at
        WHEN sync.dirty_version > input_dirty_version THEN input_now
        ELSE NULL
      END,
      attempt_count = CASE
        WHEN input_outcome = 'SYNCED' THEN 0
        WHEN input_outcome = 'FAILED' AND sync.dirty_version > input_dirty_version THEN 0
        ELSE sync.attempt_count + 1
      END,
      last_error_code = CASE WHEN input_outcome = 'SYNCED' THEN NULL ELSE input_error_code END,
      lease_owner = NULL,
      lease_expires_at = NULL,
      updated_at = GREATEST(sync.updated_at, input_now)
  WHERE sync.wallet_card_id = input_wallet_card_id
    AND sync.provider = input_provider
    AND sync.lease_owner = input_owner;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected = 1;
END;
$$;

REVOKE ALL ON wallet_card_sync FROM PUBLIC;
REVOKE ALL ON wallet_card_sync FROM fideleo_app, fideleo_worker;
GRANT SELECT ON wallet_card_sync TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_mark_wallet_card_syncs_dirty(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_wallet_card_sync_on_account_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_wallet_card_sync_on_membership_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_wallet_card_sync_on_card_revocation() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_register_wallet_card_sync(uuid, text, timestamptz, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_claim_wallet_card_syncs(text, timestamptz, integer, integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_complete_wallet_card_sync(
  uuid, text, text, bigint, timestamptz, text, bytea, text, timestamptz
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION fideleo_register_wallet_card_sync(uuid, text, timestamptz, boolean)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_claim_wallet_card_syncs(text, timestamptz, integer, integer)
  TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_complete_wallet_card_sync(
  uuid, text, text, bigint, timestamptz, text, bytea, text, timestamptz
) TO fideleo_worker;
