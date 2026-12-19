-- FID-89 (lot A4, ADR-021) : message du commerçant sur la carte Google Wallet.
--
-- Le commerçant écrit un message court (offre du jour, événement). Il part sur la carte des
-- clients qui ont donné leur consentement WALLET à ce commerce (ADR-020 §8), au plus une fois
-- par 7 jours et par commerce, puis passe par les plafonds RG-12 de chaque carte (worker).

ALTER TABLE wallet_card_reminder DROP CONSTRAINT wallet_card_reminder_kind_check;
ALTER TABLE wallet_card_reminder ADD CONSTRAINT wallet_card_reminder_kind_check
  CHECK (kind IN ('WELCOME', 'REWARD_READY', 'WINBACK', 'BIRTHDAY', 'MERCHANT'));

CREATE TABLE wallet_merchant_message (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  header text NOT NULL CHECK (char_length(header) BETWEEN 1 AND 40),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200),
  recipient_count integer NOT NULL CHECK (recipient_count >= 0),
  created_by_staff_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT wallet_merchant_message_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT wallet_merchant_message_staff_fkey
    FOREIGN KEY (tenant_id, created_by_staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX wallet_merchant_message_tenant_created_idx
  ON wallet_merchant_message (tenant_id, created_at DESC);

ALTER TABLE wallet_merchant_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_merchant_message FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_merchant_message_tenant_select_policy ON wallet_merchant_message
  FOR SELECT
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

-- Chaque envoi sur une carte garde le message d'origine ; il disparaît avec la carte.
ALTER TABLE wallet_card_reminder ADD COLUMN merchant_message_id uuid;
ALTER TABLE wallet_card_reminder ADD CONSTRAINT wallet_card_reminder_merchant_message_fkey
  FOREIGN KEY (tenant_id, merchant_message_id)
  REFERENCES wallet_merchant_message(tenant_id, id) ON DELETE RESTRICT;
ALTER TABLE wallet_card_reminder ADD CONSTRAINT wallet_card_reminder_merchant_message_check
  CHECK ((kind = 'MERCHANT') = (merchant_message_id IS NOT NULL));
CREATE INDEX wallet_card_reminder_merchant_message_idx
  ON wallet_card_reminder (tenant_id, merchant_message_id)
  WHERE merchant_message_id IS NOT NULL;

-- Runtime (staff du commerce courant) : enregistre le message et le met en file pour chaque carte
-- Google active dont le client a donné son consentement WALLET. Refuse un second message moins
-- de 7 jours après le précédent. Renvoie le nombre de cartes, ou NULL si c'est trop tôt. Un
-- message sans aucun destinataire n'est pas gardé (il ne consomme pas la semaine) et renvoie 0.
CREATE FUNCTION fideleo_send_wallet_merchant_message(
  input_message_id uuid,
  input_header text,
  input_body text,
  input_staff_membership_id uuid,
  input_now timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_tenant uuid := public.fideleo_current_tenant_id();
  recipients integer;
BEGIN
  IF current_tenant IS NULL OR public.fideleo_current_customer_id() IS NOT NULL THEN
    RAISE EXCEPTION 'A tenant context is required.' USING ERRCODE = '42501';
  END IF;
  IF input_message_id IS NULL OR input_now IS NULL OR input_staff_membership_id IS NULL
    OR input_header IS NULL OR char_length(input_header) NOT BETWEEN 1 AND 40
    OR input_body IS NULL OR char_length(input_body) NOT BETWEEN 1 AND 200
  THEN
    RAISE EXCEPTION 'Wallet merchant message input is invalid.' USING ERRCODE = 'P4785';
  END IF;

  -- Un seul envoi à la fois par commerce : le verrou rend la règle des 7 jours exacte.
  PERFORM pg_advisory_xact_lock(hashtextextended('wallet_merchant_message:' || current_tenant::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.wallet_merchant_message message
    WHERE message.tenant_id = current_tenant
      AND message.created_at > input_now - interval '7 days'
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.wallet_merchant_message (
    id, tenant_id, header, body, recipient_count, created_by_staff_membership_id, created_at
  ) VALUES (
    input_message_id, current_tenant, input_header, input_body, 0,
    input_staff_membership_id, input_now
  );

  INSERT INTO public.wallet_card_reminder (
    tenant_id, membership_id, wallet_card_id, provider, kind, dedupe_key, status, due_at,
    created_at, updated_at, merchant_message_id
  )
  SELECT sync.tenant_id, sync.membership_id, sync.wallet_card_id, sync.provider, 'MERCHANT',
    'merchant:' || input_message_id::text, 'PENDING', input_now, input_now, input_now,
    input_message_id
  FROM public.wallet_card_sync sync
  JOIN public.wallet_card card ON card.id = sync.wallet_card_id AND card.revoked_at IS NULL
  JOIN public.membership membership
    ON membership.tenant_id = sync.tenant_id AND membership.id = sync.membership_id
   AND membership.status = 'ACTIVE'
  JOIN public.customer customer
    ON customer.id = membership.customer_id AND customer.status = 'ACTIVE'
  WHERE sync.tenant_id = current_tenant
    AND sync.provider = 'GOOGLE_WALLET'
    AND public.fideleo_wallet_consent_granted(sync.tenant_id, sync.membership_id)
  ON CONFLICT (wallet_card_id, provider, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS recipients = ROW_COUNT;

  IF recipients = 0 THEN
    DELETE FROM public.wallet_merchant_message
    WHERE tenant_id = current_tenant AND id = input_message_id;
    RETURN 0;
  END IF;

  UPDATE public.wallet_merchant_message
  SET recipient_count = recipients
  WHERE tenant_id = current_tenant AND id = input_message_id;
  RETURN recipients;
END;
$$;

-- Runtime : nombre de cartes Google actives qui recevraient un message aujourd'hui.
CREATE FUNCTION fideleo_wallet_merchant_message_audience()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT count(*)::integer
  FROM public.wallet_card_sync sync
  JOIN public.wallet_card card ON card.id = sync.wallet_card_id AND card.revoked_at IS NULL
  JOIN public.membership membership
    ON membership.tenant_id = sync.tenant_id AND membership.id = sync.membership_id
   AND membership.status = 'ACTIVE'
  JOIN public.customer customer
    ON customer.id = membership.customer_id AND customer.status = 'ACTIVE'
  WHERE public.fideleo_current_customer_id() IS NULL
    AND sync.tenant_id = public.fideleo_current_tenant_id()
    AND sync.provider = 'GOOGLE_WALLET'
    AND public.fideleo_wallet_consent_granted(sync.tenant_id, sync.membership_id)
$$;

-- La réservation renvoie aussi le texte du message du commerçant.
DROP FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer);
CREATE FUNCTION fideleo_claim_wallet_card_reminders(
  input_owner text,
  input_now timestamptz,
  input_lease_ms integer,
  input_limit integer
)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  wallet_card_id uuid,
  provider text,
  kind text,
  attempt_count integer,
  created_at timestamptz,
  welcome_enabled boolean,
  reward_ready_enabled boolean,
  winback_enabled boolean,
  winback_days integer,
  birthday_enabled boolean,
  last_sent_at timestamptz,
  sent_last_7_days integer,
  last_visit_at timestamptz,
  timezone text,
  wallet_consent boolean,
  merchant_header text,
  merchant_body text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF input_owner IS NULL OR char_length(input_owner) NOT BETWEEN 1 AND 120
    OR input_now IS NULL OR input_lease_ms NOT BETWEEN 1000 AND 600000
    OR input_limit NOT BETWEEN 1 AND 100
  THEN
    RAISE EXCEPTION 'Wallet reminder claim input is invalid.' USING ERRCODE = 'P4783';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT reminder.id
    FROM public.wallet_card_reminder reminder
    WHERE reminder.status = 'PENDING'
      AND reminder.due_at <= input_now
      AND (reminder.lease_expires_at IS NULL OR reminder.lease_expires_at <= input_now)
    ORDER BY reminder.due_at, reminder.id
    LIMIT input_limit
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.wallet_card_reminder reminder
    SET lease_owner = input_owner,
        lease_expires_at = input_now + make_interval(secs => input_lease_ms / 1000.0),
        updated_at = GREATEST(reminder.updated_at, input_now)
    FROM due
    WHERE reminder.id = due.id
    RETURNING reminder.*
  )
  SELECT claimed.id, claimed.tenant_id, claimed.wallet_card_id, claimed.provider, claimed.kind,
    claimed.attempt_count, claimed.created_at,
    COALESCE(setting.welcome_enabled, true),
    COALESCE(setting.reward_ready_enabled, true),
    COALESCE(setting.winback_enabled, true),
    COALESCE(setting.winback_days, 30),
    COALESCE(setting.birthday_enabled, true),
    (
      SELECT max(sent.sent_at) FROM public.wallet_card_reminder sent
      WHERE sent.wallet_card_id = claimed.wallet_card_id
        AND sent.provider = claimed.provider
        AND sent.status = 'SENT'
    ),
    (
      SELECT count(*)::integer FROM public.wallet_card_reminder sent
      WHERE sent.wallet_card_id = claimed.wallet_card_id
        AND sent.provider = claimed.provider
        AND sent.status = 'SENT'
        AND sent.sent_at > input_now - interval '7 days'
    ),
    (
      SELECT max(activity.occurred_at) FROM public.activity activity
      WHERE activity.tenant_id = claimed.tenant_id
        AND activity.membership_id = claimed.membership_id
        AND activity.status = 'ACCEPTED'
    ),
    COALESCE(
      (
        SELECT store.timezone FROM public.store store
        WHERE store.tenant_id = claimed.tenant_id AND store.status = 'ACTIVE'
        ORDER BY store.created_at, store.id
        LIMIT 1
      ),
      'Africa/Casablanca'
    ),
    public.fideleo_wallet_consent_granted(claimed.tenant_id, claimed.membership_id),
    message.header,
    message.body
  FROM claimed
  LEFT JOIN public.wallet_reminder_setting setting ON setting.tenant_id = claimed.tenant_id
  LEFT JOIN public.wallet_merchant_message message
    ON message.tenant_id = claimed.tenant_id AND message.id = claimed.merchant_message_id;
END;
$$;

REVOKE ALL ON wallet_merchant_message FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_send_wallet_merchant_message(uuid, text, text, uuid, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_wallet_merchant_message_audience() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer)
  FROM PUBLIC;

GRANT SELECT ON wallet_merchant_message TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_send_wallet_merchant_message(uuid, text, text, uuid, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_wallet_merchant_message_audience() TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer)
  TO fideleo_worker;
