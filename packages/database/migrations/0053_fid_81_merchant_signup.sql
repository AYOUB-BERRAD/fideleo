-- FID-81 (ADR-016, proposé) : inscription commerçant en libre-service.
-- Le profil commerce garde ce que l'enseigne ne porte pas : métier, ville, quartier et WhatsApp du
-- commerce. Une ligne par enseigne, créée dans la même transaction que l'enseigne et son Owner.

CREATE TABLE tenant_business_profile (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE RESTRICT,
  activity text NOT NULL CHECK (activity IN (
    'CAFE', 'BARBER', 'BEAUTY_INSTITUTE', 'DRY_CLEANING', 'BAKERY', 'CAR_WASH', 'GYM', 'OTHER'
  )),
  city text NOT NULL CHECK (char_length(city) BETWEEN 1 AND 80 AND city = btrim(city)),
  district text CHECK (
    district IS NULL OR (char_length(district) BETWEEN 1 AND 80 AND district = btrim(district))
  ),
  whatsapp_phone text NOT NULL CHECK (whatsapp_phone ~ '^\+212[5-7][0-9]{8}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT tenant_business_profile_timestamps_check CHECK (updated_at >= created_at)
);

ALTER TABLE tenant_business_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_business_profile FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_business_profile_isolation_policy ON tenant_business_profile
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  )
  WITH CHECK (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

REVOKE ALL ON tenant_business_profile FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT, INSERT ON tenant_business_profile TO fideleo_app;
GRANT UPDATE (activity, city, district, whatsapp_phone, updated_at)
  ON tenant_business_profile TO fideleo_app;

-- Reprise de l'inscription : une enseigne créée par l'inscription mais encore sans magasin actif
-- n'apparaît pas dans fideleo_list_staff_operation_contexts. Cette projection étroite la rend à son
-- seul Owner, pour qu'il reprenne au lieu de créer une seconde enseigne.
CREATE FUNCTION fideleo_list_pending_merchant_signups(
  input_provider text,
  input_subject text
)
RETURNS TABLE (
  tenant_id uuid,
  tenant_name text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_provider IS NULL OR btrim(input_provider) = ''
    OR input_subject IS NULL OR btrim(input_subject) = ''
  THEN
    RAISE EXCEPTION 'Merchant signup identity is invalid.' USING ERRCODE = 'P4001';
  END IF;

  RETURN QUERY
  SELECT tenant.id, tenant.name, tenant.created_at
  FROM public.staff_user staff
  JOIN public.staff_membership membership
    ON membership.staff_user_id = staff.id
   AND membership.status = 'ACTIVE'
   AND membership.role = 'OWNER'
  JOIN public.tenant tenant
    ON tenant.id = membership.tenant_id
   AND tenant.status = 'ACTIVE'
  JOIN public.tenant_business_profile profile
    ON profile.tenant_id = tenant.id
  WHERE staff.provider = input_provider
    AND staff.subject = input_subject
    AND staff.status = 'ACTIVE'
    AND NOT EXISTS (
      SELECT 1 FROM public.store store
      WHERE store.tenant_id = tenant.id AND store.status = 'ACTIVE'
    )
  ORDER BY tenant.created_at DESC, tenant.id;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_list_pending_merchant_signups(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_list_pending_merchant_signups(text, text) TO fideleo_app;
