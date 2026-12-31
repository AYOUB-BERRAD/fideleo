-- FID-107 (lot B5, ADR-025) : liste de clients importée par le commerçant, pour les inviter à
-- rejoindre la carte depuis son propre WhatsApp.
--
-- Un contact importé n'est ni un Customer, ni une Membership, ni un consentement : seulement un nom
-- et un téléphone, supprimés après 90 jours. Seule l'opposition d'une personne est gardée, sans son
-- nom, pour qu'un nouvel import ne la réinvite pas.

CREATE TABLE customer_contact_import (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  attestation_version text NOT NULL CHECK (char_length(attestation_version) BETWEEN 1 AND 60),
  submitted_count integer NOT NULL CHECK (submitted_count BETWEEN 1 AND 1000),
  added_count integer NOT NULL CHECK (added_count BETWEEN 0 AND submitted_count),
  created_by_staff_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT customer_contact_import_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT customer_contact_import_staff_fkey
    FOREIGN KEY (tenant_id, created_by_staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE customer_contact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Ordre du fichier, pour la pagination.
  position bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  display_name text CHECK (char_length(display_name) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'INVITED', 'OPTED_OUT')),
  imported_at timestamptz NOT NULL,
  invited_at timestamptz,
  expires_at timestamptz,
  CONSTRAINT customer_contact_tenant_phone_key UNIQUE (tenant_id, phone),
  CONSTRAINT customer_contact_state_check CHECK (
    (status = 'PENDING' AND invited_at IS NULL AND expires_at IS NOT NULL)
    OR (status = 'INVITED' AND invited_at IS NOT NULL AND expires_at IS NOT NULL)
    OR (status = 'OPTED_OUT' AND display_name IS NULL AND expires_at IS NULL)
  )
);

CREATE INDEX customer_contact_tenant_status_position_idx
  ON customer_contact (tenant_id, status, position);
CREATE INDEX customer_contact_expires_idx
  ON customer_contact (expires_at) WHERE expires_at IS NOT NULL;

ALTER TABLE customer_contact_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_contact_import FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_contact_import_tenant_policy ON customer_contact_import
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

ALTER TABLE customer_contact ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_contact FORCE ROW LEVEL SECURITY;
CREATE POLICY customer_contact_select_policy ON customer_contact FOR SELECT
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
CREATE POLICY customer_contact_insert_policy ON customer_contact FOR INSERT
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
-- Une opposition est définitive : le runtime ne peut ni la modifier ni la supprimer.
CREATE POLICY customer_contact_update_policy ON customer_contact FOR UPDATE
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id()
    AND status <> 'OPTED_OUT')
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());
CREATE POLICY customer_contact_delete_policy ON customer_contact FOR DELETE
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id()
    AND status <> 'OPTED_OUT');

-- Worker : supprime les contacts arrivés au bout de leur durée, tous commerces confondus.
CREATE FUNCTION fideleo_purge_customer_contacts(input_now timestamptz, input_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  purged integer;
BEGIN
  IF input_now IS NULL OR input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Customer contact purge input is invalid.' USING ERRCODE = 'P4786';
  END IF;
  DELETE FROM public.customer_contact
  WHERE id IN (
    SELECT contact.id FROM public.customer_contact contact
    WHERE contact.expires_at <= input_now
    ORDER BY contact.expires_at
    LIMIT input_limit
    FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS purged = ROW_COUNT;
  RETURN purged;
END;
$$;

REVOKE ALL ON customer_contact_import, customer_contact FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_purge_customer_contacts(timestamptz, integer) FROM PUBLIC;
GRANT SELECT, INSERT ON customer_contact_import TO fideleo_app;
GRANT SELECT, INSERT, DELETE ON customer_contact TO fideleo_app;
GRANT UPDATE (status, display_name, invited_at, expires_at) ON customer_contact TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_purge_customer_contacts(timestamptz, integer) TO fideleo_worker;
