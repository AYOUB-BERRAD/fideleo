-- FID-88 (lot A2, ADR-020 proposé) : relances Wallet automatiques.
--
-- Trois messages de service au dos de la carte Google Wallet, avec notification :
-- - WELCOME : 10 minutes après l'inscription de la carte chez Google (une fois par carte) ;
-- - REWARD_READY : une récompense est disponible (une fois par cycle de code de retrait) ;
-- - WINBACK : aucune visite acceptée depuis X jours (une fois par dernière visite).
--
-- PostgreSQL décide ce qui est dû et dédoublonne ; le worker relit la carte, décide au dernier
-- moment (réglages, plafonds RG-12 : 1 relance par 24 h et 3 par 7 jours, plage silencieuse
-- 21 h–9 h locale) et compose le texte. Aucun texte n'est stocké.

CREATE TABLE wallet_reminder_setting (
  tenant_id uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE RESTRICT,
  welcome_enabled boolean NOT NULL,
  reward_ready_enabled boolean NOT NULL,
  winback_enabled boolean NOT NULL,
  winback_days integer NOT NULL CHECK (winback_days BETWEEN 14 AND 180),
  updated_by_staff_membership_id uuid,
  updated_at timestamptz NOT NULL,
  CONSTRAINT wallet_reminder_setting_staff_fkey
    FOREIGN KEY (tenant_id, updated_by_staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE wallet_reminder_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_reminder_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_reminder_setting_tenant_policy ON wallet_reminder_setting
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id())
  WITH CHECK (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

CREATE TABLE wallet_card_reminder (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  wallet_card_id uuid NOT NULL REFERENCES wallet_card(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('GOOGLE_WALLET', 'APPLE_WALLET')),
  kind text NOT NULL CHECK (kind IN ('WELCOME', 'REWARD_READY', 'WINBACK')),
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 120),
  status text NOT NULL CHECK (status IN ('PENDING', 'SENT', 'SKIPPED', 'FAILED')),
  due_at timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner text CHECK (lease_owner IS NULL OR char_length(lease_owner) BETWEEN 1 AND 120),
  lease_expires_at timestamptz,
  outcome_code text CHECK (
    outcome_code IS NULL
    OR (char_length(outcome_code) BETWEEN 1 AND 80 AND outcome_code ~ '^[A-Z0-9_]+$')
  ),
  sent_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT wallet_card_reminder_dedupe_key UNIQUE (wallet_card_id, provider, dedupe_key),
  -- Une relance n'a pas de sens sans sa Membership : elle disparaît avec elle (effacement).
  CONSTRAINT wallet_card_reminder_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT wallet_card_reminder_lease_check CHECK (
    (lease_owner IS NULL) = (lease_expires_at IS NULL)
  ),
  CONSTRAINT wallet_card_reminder_sent_check CHECK ((status = 'SENT') = (sent_at IS NOT NULL)),
  CONSTRAINT wallet_card_reminder_timestamps_check CHECK (updated_at >= created_at)
);

CREATE INDEX wallet_card_reminder_due_idx
  ON wallet_card_reminder (due_at, id)
  WHERE status = 'PENDING';
CREATE INDEX wallet_card_reminder_card_sent_idx
  ON wallet_card_reminder (wallet_card_id, provider, sent_at DESC)
  WHERE status = 'SENT';
CREATE INDEX wallet_card_reminder_tenant_sent_idx
  ON wallet_card_reminder (tenant_id, sent_at)
  WHERE status = 'SENT';
CREATE INDEX wallet_card_reminder_membership_idx
  ON wallet_card_reminder (tenant_id, membership_id);

ALTER TABLE wallet_card_reminder ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_card_reminder FORCE ROW LEVEL SECURITY;
CREATE POLICY wallet_card_reminder_tenant_select_policy ON wallet_card_reminder
  FOR SELECT
  USING (fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id());

-- Bienvenue : planifiée à l'inscription de la carte chez Google. Le client vient de recevoir son
-- lien « Ajouter à Google Wallet » ; 10 minutes lui laissent le temps de l'ajouter.
CREATE FUNCTION fideleo_wallet_card_reminder_on_sync_registration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.provider = 'GOOGLE_WALLET' THEN
    INSERT INTO public.wallet_card_reminder (
      tenant_id, membership_id, wallet_card_id, provider, kind, dedupe_key, status, due_at,
      created_at, updated_at
    ) VALUES (
      NEW.tenant_id, NEW.membership_id, NEW.wallet_card_id, NEW.provider, 'WELCOME', 'welcome',
      'PENDING', NEW.created_at + interval '10 minutes', NEW.created_at, NEW.created_at
    )
    ON CONFLICT (wallet_card_id, provider, dedupe_key) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER wallet_card_reminder_sync_registration_trigger
  AFTER INSERT ON wallet_card_sync
  FOR EACH ROW EXECUTE FUNCTION fideleo_wallet_card_reminder_on_sync_registration();

-- Worker : récompense disponible, vue par la synchronisation de la carte. Une seule relance par
-- cycle de code de retrait (le code change après chaque retrait, FID-85).
CREATE FUNCTION fideleo_enqueue_wallet_card_reward_reminder(
  input_wallet_card_id uuid,
  input_provider text,
  input_now timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  inserted integer;
BEGIN
  IF input_wallet_card_id IS NULL OR input_now IS NULL
    OR input_provider NOT IN ('GOOGLE_WALLET', 'APPLE_WALLET')
  THEN
    RAISE EXCEPTION 'Wallet reminder input is invalid.' USING ERRCODE = 'P4783';
  END IF;
  IF input_provider <> 'GOOGLE_WALLET' THEN RETURN false; END IF;

  INSERT INTO public.wallet_card_reminder (
    tenant_id, membership_id, wallet_card_id, provider, kind, dedupe_key, status, due_at,
    created_at, updated_at
  )
  SELECT card.tenant_id, card.membership_id, card.id, input_provider, 'REWARD_READY',
    'reward:' || (floor(extract(epoch FROM code.rotated_at) * 1000))::bigint::text,
    'PENDING', input_now, input_now, input_now
  FROM public.wallet_card card
  JOIN public.wallet_card_sync sync
    ON sync.wallet_card_id = card.id AND sync.provider = input_provider
  JOIN public.membership_withdrawal_code code
    ON code.tenant_id = card.tenant_id AND code.membership_id = card.membership_id
  WHERE card.id = input_wallet_card_id AND card.revoked_at IS NULL
  ON CONFLICT (wallet_card_id, provider, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted = 1;
END;
$$;

-- Worker : clients absents. Une relance par dernière visite acceptée, si elle date de plus de
-- `winback_days` jours (réglage du commerce, 30 par défaut) et de moins d'un an.
CREATE FUNCTION fideleo_enqueue_wallet_card_winbacks(input_now timestamptz, input_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  inserted integer;
BEGIN
  IF input_now IS NULL OR input_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Wallet reminder input is invalid.' USING ERRCODE = 'P4783';
  END IF;

  INSERT INTO public.wallet_card_reminder (
    tenant_id, membership_id, wallet_card_id, provider, kind, dedupe_key, status, due_at,
    created_at, updated_at
  )
  SELECT candidate.tenant_id, candidate.membership_id, candidate.wallet_card_id,
    candidate.provider, 'WINBACK', candidate.dedupe_key, 'PENDING', input_now, input_now, input_now
  FROM (
    SELECT sync.tenant_id, sync.membership_id, sync.wallet_card_id, sync.provider,
      'winback:' || last_visit.id::text AS dedupe_key
    FROM public.wallet_card_sync sync
    JOIN public.wallet_card card ON card.id = sync.wallet_card_id AND card.revoked_at IS NULL
    JOIN public.membership membership
      ON membership.tenant_id = sync.tenant_id AND membership.id = sync.membership_id
     AND membership.status = 'ACTIVE'
    LEFT JOIN public.wallet_reminder_setting setting ON setting.tenant_id = sync.tenant_id
    JOIN LATERAL (
      SELECT activity.id, activity.occurred_at
      FROM public.activity activity
      WHERE activity.tenant_id = sync.tenant_id
        AND activity.membership_id = sync.membership_id
        AND activity.status = 'ACCEPTED'
      ORDER BY activity.occurred_at DESC, activity.id DESC
      LIMIT 1
    ) last_visit ON true
    WHERE sync.provider = 'GOOGLE_WALLET'
      AND COALESCE(setting.winback_enabled, true)
      AND last_visit.occurred_at
        <= input_now - make_interval(days => COALESCE(setting.winback_days, 30))
      AND last_visit.occurred_at > input_now - interval '365 days'
      AND NOT EXISTS (
        SELECT 1 FROM public.wallet_card_reminder existing
        WHERE existing.wallet_card_id = sync.wallet_card_id
          AND existing.provider = sync.provider
          AND existing.dedupe_key = 'winback:' || last_visit.id::text
      )
    ORDER BY last_visit.occurred_at, sync.wallet_card_id
    LIMIT input_limit
  ) candidate
  ON CONFLICT (wallet_card_id, provider, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$$;

-- Worker : réserve des relances dues, avec bail exclusif, et ce qu'il faut pour décider.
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
  last_sent_at timestamptz,
  sent_last_7_days integer,
  last_visit_at timestamptz,
  timezone text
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
    -- Plage silencieuse (RG-12) dans le fuseau du plus ancien magasin actif du commerce.
    COALESCE(
      (
        SELECT store.timezone FROM public.store store
        WHERE store.tenant_id = claimed.tenant_id AND store.status = 'ACTIVE'
        ORDER BY store.created_at, store.id
        LIMIT 1
      ),
      'Africa/Casablanca'
    )
  FROM claimed
  LEFT JOIN public.wallet_reminder_setting setting ON setting.tenant_id = claimed.tenant_id;
END;
$$;

-- Worker : termine une relance réservée.
CREATE FUNCTION fideleo_complete_wallet_card_reminder(
  input_id uuid,
  input_owner text,
  input_now timestamptz,
  input_outcome text,
  input_code text,
  input_retry_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  affected integer;
BEGIN
  IF input_id IS NULL OR input_now IS NULL
    OR input_outcome NOT IN ('SENT', 'RETRY', 'SKIPPED', 'FAILED')
    OR (input_outcome = 'RETRY' AND (input_retry_at IS NULL OR input_retry_at < input_now))
    OR (input_outcome <> 'SENT' AND input_code IS NULL)
  THEN
    RAISE EXCEPTION 'Wallet reminder completion input is invalid.' USING ERRCODE = 'P4783';
  END IF;

  UPDATE public.wallet_card_reminder reminder
  SET status = CASE WHEN input_outcome = 'RETRY' THEN 'PENDING' ELSE input_outcome END,
      due_at = CASE WHEN input_outcome = 'RETRY' THEN input_retry_at ELSE reminder.due_at END,
      attempt_count = reminder.attempt_count + 1,
      outcome_code = CASE WHEN input_outcome = 'SENT' THEN NULL ELSE input_code END,
      sent_at = CASE WHEN input_outcome = 'SENT' THEN input_now END,
      lease_owner = NULL,
      lease_expires_at = NULL,
      updated_at = GREATEST(reminder.updated_at, input_now)
  WHERE reminder.id = input_id
    AND reminder.status = 'PENDING'
    AND reminder.lease_owner = input_owner;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected = 1;
END;
$$;

REVOKE ALL ON wallet_reminder_setting, wallet_card_reminder FROM PUBLIC;
REVOKE ALL ON wallet_reminder_setting, wallet_card_reminder FROM fideleo_app, fideleo_worker;
GRANT SELECT, INSERT, UPDATE ON wallet_reminder_setting TO fideleo_app;
GRANT SELECT ON wallet_card_reminder TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_wallet_card_reminder_on_sync_registration() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_enqueue_wallet_card_reward_reminder(uuid, text, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_enqueue_wallet_card_winbacks(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_complete_wallet_card_reminder(
  uuid, text, timestamptz, text, text, timestamptz
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION fideleo_enqueue_wallet_card_reward_reminder(uuid, text, timestamptz)
  TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_enqueue_wallet_card_winbacks(timestamptz, integer)
  TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer)
  TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_complete_wallet_card_reminder(
  uuid, text, timestamptz, text, text, timestamptz
) TO fideleo_worker;
