-- FID-114 (ADR-026) : apparence de la carte Wallet choisie par le commerçant.
-- Une ligne par commerce, créée au premier enregistrement. Sans ligne, la carte prend la couleur de
-- l'enseigne et le dessin par défaut. Le logo est un PNG réduit, 300 Ko au plus.

CREATE TABLE wallet_card_design (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version >= 1),
  card_color text NOT NULL CHECK (card_color ~ '^#[0-9A-F]{6}$'),
  stamp_color text NOT NULL CHECK (stamp_color ~ '^#[0-9A-F]{6}$'),
  font text NOT NULL CHECK (
    font IN ('AFFICHE', 'ELEGANT', 'MANUSCRIT', 'MODERNE', 'ROND', 'ARABE')
  ),
  pattern text NOT NULL CHECK (pattern IN ('UNI', 'VAGUES', 'ZELLIGE', 'POIS')),
  stamp_icon text NOT NULL CHECK (stamp_icon IN (
    'ETOILE', 'COEUR', 'TASSE', 'PAIN', 'CISEAUX', 'VOITURE', 'HALTERE', 'PATTE'
  )),
  logo_png bytea CHECK (logo_png IS NULL OR octet_length(logo_png) BETWEEN 1 AND 307200),
  updated_by_staff_membership_id uuid NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT wallet_card_design_staff_fkey
    FOREIGN KEY (tenant_id, updated_by_staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE wallet_card_design ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_card_design FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_card_design_tenant_policy ON wallet_card_design
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

REVOKE ALL ON wallet_card_design FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT, INSERT ON wallet_card_design TO fideleo_app;
GRANT UPDATE (
  version, card_color, stamp_color, font, pattern, stamp_icon, logo_png,
  updated_by_staff_membership_id, updated_at
) ON wallet_card_design TO fideleo_app;

-- Une apparence enregistrée met à jour toutes les cartes Wallet du commerce.
CREATE TRIGGER wallet_card_sync_design_trigger
  AFTER INSERT OR UPDATE ON wallet_card_design
  FOR EACH ROW
  EXECUTE FUNCTION fideleo_wallet_card_sync_on_store_location_change();
