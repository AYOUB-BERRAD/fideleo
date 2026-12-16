-- FID-84 (lot A3, extension d'ADR-014) : notification « à proximité du magasin » sur la carte Wallet.
-- La carte porte la position des magasins ACTIFS du commerce, saisie dans les paramètres de
-- l'annuaire (latitude/longitude, publiés ou non). Le fournisseur (Google Wallet
-- `merchantLocations`) déclenche seul la notification ; Fideleo ne lit jamais la position du client.

-- Lecture par le runtime (fideleo_app), dans le contexte du Tenant uniquement : la table de
-- l'annuaire reste inaccessible en direct.
CREATE FUNCTION fideleo_wallet_card_store_locations(input_tenant_id uuid)
RETURNS TABLE (latitude double precision, longitude double precision)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT d.latitude, d.longitude
  FROM public.directory_store_publication d
  JOIN public.store s ON s.tenant_id = d.tenant_id AND s.id = d.store_id
  WHERE d.tenant_id = input_tenant_id
    AND input_tenant_id = public.fideleo_current_tenant_id()
    AND public.fideleo_current_customer_id() IS NULL
    AND s.status = 'ACTIVE'
    AND d.latitude IS NOT NULL
    AND d.longitude IS NOT NULL
  ORDER BY s.created_at, s.id
  LIMIT 10
$$;

-- Toutes les cartes Wallet d'un commerce à resynchroniser (même règle que pour une Membership).
CREATE FUNCTION fideleo_mark_tenant_wallet_card_syncs_dirty(input_tenant_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.wallet_card_sync
  SET dirty_version = dirty_version + 1,
      due_at = CASE WHEN status = 'FAILED' OR due_at IS NULL THEN now() ELSE due_at END,
      attempt_count = CASE WHEN status = 'FAILED' THEN 0 ELSE attempt_count END,
      status = 'ACTIVE',
      updated_at = GREATEST(updated_at, now())
  WHERE tenant_id = input_tenant_id
$$;

CREATE FUNCTION fideleo_wallet_card_sync_on_store_location_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.fideleo_mark_tenant_wallet_card_syncs_dirty(NEW.tenant_id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER wallet_card_sync_store_location_insert_trigger
  AFTER INSERT ON directory_store_publication
  FOR EACH ROW
  WHEN (NEW.latitude IS NOT NULL)
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_store_location_change();

CREATE TRIGGER wallet_card_sync_store_location_update_trigger
  AFTER UPDATE OF latitude, longitude ON directory_store_publication
  FOR EACH ROW
  WHEN (
    OLD.latitude IS DISTINCT FROM NEW.latitude
    OR OLD.longitude IS DISTINCT FROM NEW.longitude
  )
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_store_location_change();

CREATE TRIGGER wallet_card_sync_store_status_trigger
  AFTER UPDATE OF status ON store
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_store_location_change();

REVOKE ALL ON FUNCTION fideleo_wallet_card_store_locations(uuid) FROM PUBLIC, fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_wallet_card_store_locations(uuid) TO fideleo_app;
REVOKE ALL ON FUNCTION fideleo_mark_tenant_wallet_card_syncs_dirty(uuid)
  FROM PUBLIC, fideleo_app, fideleo_worker;
REVOKE ALL ON FUNCTION fideleo_wallet_card_sync_on_store_location_change()
  FROM PUBLIC, fideleo_app, fideleo_worker;
