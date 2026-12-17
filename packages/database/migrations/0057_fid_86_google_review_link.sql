-- FID-86 (lot A5, avenant ADR-014 §8) : demande d'avis Google neutre sur la carte Wallet.
-- La colonne store.google_review_url existe depuis FID-20 mais n'était ni exposée ni modifiable.
-- Règle RG-13 : le lien est proposé à tous les membres après une visite, sans filtre de
-- satisfaction ni récompense ; Fideleo ne sait pas si un avis est publié.

ALTER TABLE store
  ADD CONSTRAINT store_google_review_url_check CHECK (
    google_review_url IS NULL
    OR (
      char_length(google_review_url) BETWEEN 9 AND 500
      AND google_review_url ~ '^https://[^[:space:][:cntrl:]]+$'
    )
  );

GRANT UPDATE (google_review_url) ON store TO fideleo_app;

-- Un lien ajouté, changé ou retiré met à jour toutes les cartes Wallet du commerce.
CREATE TRIGGER wallet_card_sync_store_review_link_trigger
  AFTER UPDATE OF google_review_url ON store
  FOR EACH ROW
  WHEN (OLD.google_review_url IS DISTINCT FROM NEW.google_review_url)
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_store_location_change();
