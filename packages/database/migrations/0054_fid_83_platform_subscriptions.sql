-- FID-83 (ADR-017, proposé) : console superadmin, offres et abonnements suivis à la main.
-- Fideleo n'encaisse rien : un règlement est saisi par le superadmin après un virement ou des
-- espèces reçus hors Fideleo. Montants en dirhams entiers.

-- Offres : catalogue plateforme, sans enseigne. Un prix NULL veut dire « à fixer » : l'offre ne
-- peut pas être publiée tant qu'il manque.
CREATE TABLE subscription_plan (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9-]{1,31}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  monthly_price_mad integer CHECK (monthly_price_mad BETWEEN 0 AND 1000000),
  max_customers integer CHECK (max_customers > 0),
  max_stores integer CHECK (max_stores > 0),
  features text[] NOT NULL DEFAULT '{}' CHECK (cardinality(features) <= 8),
  status text NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT subscription_plan_published_price_check
    CHECK (status <> 'PUBLISHED' OR monthly_price_mad IS NOT NULL),
  CONSTRAINT subscription_plan_timestamps_check CHECK (updated_at >= created_at)
);

-- Réglages uniques : essai gratuit et remises par durée. NULL = à fixer.
CREATE TABLE subscription_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  trial_days integer CHECK (trial_days BETWEEN 0 AND 365),
  semiannual_discount_percent integer CHECK (semiannual_discount_percent BETWEEN 0 AND 90),
  annual_discount_percent integer CHECK (annual_discount_percent BETWEEN 0 AND 90),
  post_trial_plan_id uuid REFERENCES subscription_plan(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  updated_at timestamptz NOT NULL
);

REVOKE ALL ON subscription_plan, subscription_settings FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT, INSERT ON subscription_plan TO fideleo_app;
GRANT UPDATE (name, monthly_price_mad, max_customers, max_stores, features, status, version, updated_at)
  ON subscription_plan TO fideleo_app;
GRANT SELECT ON subscription_settings TO fideleo_app;
GRANT UPDATE (
  trial_days, semiannual_discount_percent, annual_discount_percent, post_trial_plan_id, version,
  updated_at
) ON subscription_settings TO fideleo_app;

-- Les trois offres de la planche validée le 15/12/2026. Seule l'offre gratuite a un prix ; les
-- autres restent en brouillon jusqu'à ce qu'ayoub fixe leur prix dans la console.
INSERT INTO subscription_plan (
  id, code, name, monthly_price_mad, max_customers, max_stores, features, status, version,
  created_at, updated_at
) VALUES
  ('0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a01', 'decouverte', 'Découverte', 0, NULL, 1,
   ARRAY['1 carte de fidélité', 'Caisse sur téléphone'], 'PUBLISHED', 1,
   '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z'),
  ('0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a02', 'commerce', 'Commerce', NULL, NULL, 1,
   ARRAY['Clients illimités', 'Relances WhatsApp', 'Tableau de bord complet'], 'DRAFT', 1,
   '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z'),
  ('0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a03', 'reseau', 'Réseau', NULL, NULL, NULL,
   ARRAY['Tout Commerce', 'Plusieurs points de vente', 'Accès multi-caisses'], 'DRAFT', 1,
   '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z');

INSERT INTO subscription_settings (
  singleton, trial_days, semiannual_discount_percent, annual_discount_percent,
  post_trial_plan_id, version, updated_at
) VALUES (
  true, NULL, NULL, NULL, '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a01', 1, '2026-12-16T00:00:00Z'
);

-- Abonnement d'une enseigne. Absent = essai depuis la création de l'enseigne.
CREATE TABLE tenant_subscription (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE RESTRICT,
  plan_id uuid NOT NULL REFERENCES subscription_plan(id) ON DELETE RESTRICT,
  billing_period text NOT NULL CHECK (billing_period IN ('MONTHLY', 'SEMIANNUAL', 'ANNUAL')),
  price_mad integer CHECK (price_mad BETWEEN 0 AND 1000000),
  status text NOT NULL CHECK (status IN ('TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED')),
  trial_ends_at timestamptz,
  paid_until timestamptz,
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT tenant_subscription_timestamps_check CHECK (updated_at >= created_at)
);

-- Règlement reçu hors Fideleo, saisi par le superadmin. Jamais modifié ni supprimé : une saisie
-- erronée est annulée (date et auteur gardés).
CREATE TABLE subscription_payment (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  amount_mad integer NOT NULL CHECK (amount_mad BETWEEN 1 AND 10000000),
  method text NOT NULL CHECK (method IN ('VIREMENT', 'ESPECES', 'AUTRE')),
  reference text CHECK (
    reference IS NULL
    OR (char_length(reference) BETWEEN 1 AND 80 AND reference = btrim(reference)
      AND reference !~ '[[:cntrl:]]')
  ),
  received_at timestamptz NOT NULL,
  covered_until timestamptz NOT NULL,
  recorded_by text NOT NULL CHECK (char_length(recorded_by) BETWEEN 1 AND 200),
  recorded_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  cancelled_by text CHECK (cancelled_by IS NULL OR char_length(cancelled_by) BETWEEN 1 AND 200),
  CONSTRAINT subscription_payment_cancel_shape_check
    CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CONSTRAINT subscription_payment_cancel_after_record_check
    CHECK (cancelled_at IS NULL OR cancelled_at >= recorded_at)
);

CREATE INDEX subscription_payment_tenant_received_idx
  ON subscription_payment (tenant_id, received_at DESC, id);

ALTER TABLE tenant_subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_subscription FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_subscription_isolation_policy ON tenant_subscription
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

ALTER TABLE subscription_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_payment FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_payment_isolation_policy ON subscription_payment
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

REVOKE ALL ON tenant_subscription, subscription_payment FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT, INSERT ON tenant_subscription TO fideleo_app;
GRANT UPDATE (plan_id, billing_period, price_mad, status, trial_ends_at, paid_until, version, updated_at)
  ON tenant_subscription TO fideleo_app;
GRANT SELECT, INSERT ON subscription_payment TO fideleo_app;
GRANT UPDATE (cancelled_at, cancelled_by) ON subscription_payment TO fideleo_app;

-- Audit des écritures superadmin. Ajout seul : ni modification ni suppression.
CREATE TABLE platform_audit_event (
  id uuid PRIMARY KEY,
  actor_ref text NOT NULL CHECK (char_length(actor_ref) BETWEEN 1 AND 200),
  action text NOT NULL CHECK (action IN (
    'subscription_plan.created',
    'subscription_plan.updated',
    'subscription_settings.updated',
    'tenant_subscription.updated',
    'subscription_payment.recorded',
    'subscription_payment.cancelled'
  )),
  resource_type text NOT NULL CHECK (resource_type IN (
    'subscription_plan', 'subscription_settings', 'tenant_subscription', 'subscription_payment'
  )),
  resource_id text NOT NULL CHECK (char_length(resource_id) BETWEEN 1 AND 100),
  tenant_id uuid REFERENCES tenant(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  details jsonb NOT NULL CHECK (jsonb_typeof(details) = 'object')
);

CREATE INDEX platform_audit_event_occurred_at_idx ON platform_audit_event (occurred_at, id);

REVOKE ALL ON platform_audit_event FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT, INSERT ON platform_audit_event TO fideleo_app;

-- Lectures multi-enseignes de la console. Elles ne renvoient que des agrégats et des champs
-- d'enseigne, jamais une donnée de client. L'API ne les appelle que pour un superadmin de la liste
-- blanche FIDELEO_PLATFORM_OPERATORS (ADR-017).
CREATE FUNCTION fideleo_platform_list_merchants()
RETURNS TABLE (
  tenant_id uuid,
  tenant_name text,
  tenant_status text,
  created_at timestamptz,
  activity text,
  city text,
  plan_code text,
  plan_name text,
  billing_period text,
  price_mad integer,
  subscription_status text,
  trial_ends_at timestamptz,
  paid_until timestamptz,
  active_members bigint,
  last_activity_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS $$
  SELECT
    tenant.id,
    tenant.name,
    tenant.status,
    tenant.created_at,
    profile.activity,
    profile.city,
    plan.code,
    plan.name,
    subscription.billing_period,
    subscription.price_mad,
    subscription.status,
    subscription.trial_ends_at,
    subscription.paid_until,
    (SELECT count(*) FROM public.membership membership
      WHERE membership.tenant_id = tenant.id AND membership.status = 'ACTIVE'),
    (SELECT max(activity.occurred_at) FROM public.activity activity
      WHERE activity.tenant_id = tenant.id AND activity.status = 'ACCEPTED')
  FROM public.tenant tenant
  LEFT JOIN public.tenant_business_profile profile ON profile.tenant_id = tenant.id
  LEFT JOIN public.tenant_subscription subscription ON subscription.tenant_id = tenant.id
  LEFT JOIN public.subscription_plan plan ON plan.id = subscription.plan_id
  ORDER BY tenant.created_at DESC, tenant.id;
$$;

CREATE FUNCTION fideleo_platform_network_activity(input_since timestamptz)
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
    (SELECT count(*) FROM public.reward_grant WHERE granted_at >= input_since);
END;
$$;

REVOKE ALL ON FUNCTION fideleo_platform_list_merchants() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_platform_network_activity(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_platform_list_merchants() TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_platform_network_activity(timestamptz) TO fideleo_app;
