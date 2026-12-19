-- FID-88 étape 2 (lot A2, avenant ADR-020 §8 proposé) : relance d'anniversaire.
--
-- - nouveau canal de consentement WALLET (messages du commerçant sur la carte Wallet) ;
-- - date d'anniversaire (jour et mois, jamais l'année) donnée par le client, seulement avec ce
--   consentement, effacée quand il le retire ou ferme son compte ;
-- - relance BIRTHDAY le jour local de l'anniversaire, une fois par an (29 février : le 28 les
--   années non bissextiles), réglable par le commerce.

ALTER TABLE consent_decision DROP CONSTRAINT consent_decision_channel_check;
ALTER TABLE consent_decision ADD CONSTRAINT consent_decision_channel_check
  CHECK (channel IN ('EMAIL', 'WALLET'));

ALTER TABLE wallet_card_reminder DROP CONSTRAINT wallet_card_reminder_kind_check;
ALTER TABLE wallet_card_reminder ADD CONSTRAINT wallet_card_reminder_kind_check
  CHECK (kind IN ('WELCOME', 'REWARD_READY', 'WINBACK', 'BIRTHDAY'));

ALTER TABLE wallet_reminder_setting ADD COLUMN birthday_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE membership_birthday (
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  birth_month smallint NOT NULL CHECK (birth_month BETWEEN 1 AND 12),
  birth_day smallint NOT NULL CHECK (birth_day BETWEEN 1 AND 31),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, membership_id),
  CONSTRAINT membership_birthday_membership_fkey
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT membership_birthday_date_check CHECK (
    birth_day <= CASE birth_month
      WHEN 2 THEN 29
      WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30
      ELSE 31
    END
  )
);

CREATE INDEX membership_birthday_day_idx ON membership_birthday (birth_month, birth_day);

ALTER TABLE membership_birthday ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_birthday FORCE ROW LEVEL SECURITY;
-- Aucun accès direct : ni le commerçant ni le runtime ne lisent la date ; seulement les fonctions.
REVOKE ALL ON membership_birthday FROM PUBLIC, fideleo_app, fideleo_worker;

-- Consentement WALLET en vigueur : dernière décision de la Membership sur ce canal.
CREATE FUNCTION fideleo_wallet_consent_granted(input_tenant_id uuid, input_membership_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT COALESCE((
    SELECT decision.decision = 'GRANTED'
    FROM public.consent_decision decision
    WHERE decision.tenant_id = input_tenant_id
      AND decision.membership_id = input_membership_id
      AND decision.channel = 'WALLET'
    ORDER BY decision.decision_sequence DESC
    LIMIT 1
  ), false)
$$;

-- Client : enregistre (ou remplace) sa date d'anniversaire pour une de ses Memberships, à
-- condition d'avoir donné son consentement WALLET à ce commerce.
CREATE FUNCTION fideleo_set_membership_birthday(
  input_membership_id uuid,
  input_month integer,
  input_day integer,
  input_now timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  owner_customer_id uuid := public.fideleo_current_customer_id();
  target public.membership%ROWTYPE;
BEGIN
  IF owner_customer_id IS NULL OR input_membership_id IS NULL OR input_now IS NULL
    OR input_month NOT BETWEEN 1 AND 12 OR input_day NOT BETWEEN 1 AND 31
    -- 2000 est bissextile : le 29 février est accepté.
    OR input_day > extract(day FROM make_date(2000, input_month, 1) + interval '1 month - 1 day')
  THEN
    RAISE EXCEPTION 'Birthday input is invalid.' USING ERRCODE = 'P4784';
  END IF;

  SELECT membership.* INTO target
  FROM public.membership membership
  JOIN public.customer customer ON customer.id = membership.customer_id
  WHERE membership.id = input_membership_id
    AND membership.customer_id = owner_customer_id
    AND membership.status = 'ACTIVE'
    AND customer.status = 'ACTIVE';
  IF NOT FOUND THEN RETURN 'MEMBERSHIP_NOT_FOUND'; END IF;
  IF NOT public.fideleo_wallet_consent_granted(target.tenant_id, target.id) THEN
    RETURN 'CONSENT_REQUIRED';
  END IF;

  INSERT INTO public.membership_birthday (
    tenant_id, membership_id, birth_month, birth_day, recorded_at
  ) VALUES (target.tenant_id, target.id, input_month, input_day, input_now)
  ON CONFLICT (tenant_id, membership_id) DO UPDATE SET
    birth_month = EXCLUDED.birth_month,
    birth_day = EXCLUDED.birth_day,
    recorded_at = EXCLUDED.recorded_at;
  RETURN 'RECORDED';
END;
$$;

-- Retrait du consentement WALLET : la date n'a plus de raison d'être gardée.
CREATE FUNCTION fideleo_membership_birthday_on_consent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.channel = 'WALLET' AND NEW.decision = 'DENIED' THEN
    DELETE FROM public.membership_birthday birthday
    WHERE birthday.tenant_id = NEW.tenant_id AND birthday.membership_id = NEW.membership_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER membership_birthday_consent_trigger
  AFTER INSERT ON consent_decision
  FOR EACH ROW EXECUTE FUNCTION fideleo_membership_birthday_on_consent();

-- Compte client fermé ou effacé : ses dates d'anniversaire disparaissent.
CREATE FUNCTION fideleo_membership_birthday_on_customer_close()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  DELETE FROM public.membership_birthday birthday
  USING public.membership membership
  WHERE membership.customer_id = NEW.id
    AND birthday.tenant_id = membership.tenant_id
    AND birthday.membership_id = membership.id;
  RETURN NULL;
END;
$$;

CREATE TRIGGER membership_birthday_customer_close_trigger
  AFTER UPDATE OF status ON customer
  FOR EACH ROW
  WHEN (OLD.status = 'ACTIVE' AND NEW.status <> 'ACTIVE')
  EXECUTE FUNCTION fideleo_membership_birthday_on_customer_close();

-- Worker : relances d'anniversaire du jour local du commerce (fuseau du plus ancien magasin
-- actif, sinon Africa/Casablanca). Une par an et par carte.
CREATE FUNCTION fideleo_enqueue_wallet_card_birthdays(input_now timestamptz, input_limit integer)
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
    candidate.provider, 'BIRTHDAY', candidate.dedupe_key, 'PENDING', input_now, input_now,
    input_now
  FROM (
    SELECT sync.tenant_id, sync.membership_id, sync.wallet_card_id, sync.provider,
      'birthday:' || extract(year FROM local.day)::integer::text AS dedupe_key
    FROM public.wallet_card_sync sync
    JOIN public.wallet_card card ON card.id = sync.wallet_card_id AND card.revoked_at IS NULL
    JOIN public.membership membership
      ON membership.tenant_id = sync.tenant_id AND membership.id = sync.membership_id
     AND membership.status = 'ACTIVE'
    JOIN public.customer customer
      ON customer.id = membership.customer_id AND customer.status = 'ACTIVE'
    JOIN public.membership_birthday birthday
      ON birthday.tenant_id = sync.tenant_id AND birthday.membership_id = sync.membership_id
    LEFT JOIN public.wallet_reminder_setting setting ON setting.tenant_id = sync.tenant_id
    CROSS JOIN LATERAL (
      SELECT (input_now AT TIME ZONE COALESCE(
        (
          SELECT store.timezone FROM public.store store
          WHERE store.tenant_id = sync.tenant_id AND store.status = 'ACTIVE'
          ORDER BY store.created_at, store.id
          LIMIT 1
        ),
        'Africa/Casablanca'
      ))::date AS day
    ) local
    WHERE sync.provider = 'GOOGLE_WALLET'
      AND COALESCE(setting.birthday_enabled, true)
      AND public.fideleo_wallet_consent_granted(sync.tenant_id, sync.membership_id)
      AND extract(month FROM local.day) = birthday.birth_month
      AND extract(day FROM local.day) = CASE
        -- 29 février fêté le 28 les années non bissextiles.
        WHEN birthday.birth_month = 2 AND birthday.birth_day = 29
          AND extract(day FROM (date_trunc('year', local.day) + interval '2 months' - interval '1 day')) = 28
        THEN 28
        ELSE birthday.birth_day
      END
      AND NOT EXISTS (
        SELECT 1 FROM public.wallet_card_reminder existing
        WHERE existing.wallet_card_id = sync.wallet_card_id
          AND existing.provider = sync.provider
          AND existing.dedupe_key = 'birthday:' || extract(year FROM local.day)::integer::text
      )
    ORDER BY sync.wallet_card_id
    LIMIT input_limit
  ) candidate
  ON CONFLICT (wallet_card_id, provider, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$$;

-- La réservation renvoie aussi le réglage anniversaire et le consentement WALLET en vigueur.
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
  wallet_consent boolean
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
    -- Plage silencieuse (RG-12) dans le fuseau du plus ancien magasin actif du commerce.
    COALESCE(
      (
        SELECT store.timezone FROM public.store store
        WHERE store.tenant_id = claimed.tenant_id AND store.status = 'ACTIVE'
        ORDER BY store.created_at, store.id
        LIMIT 1
      ),
      'Africa/Casablanca'
    ),
    public.fideleo_wallet_consent_granted(claimed.tenant_id, claimed.membership_id)
  FROM claimed
  LEFT JOIN public.wallet_reminder_setting setting ON setting.tenant_id = claimed.tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_wallet_consent_granted(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_set_membership_birthday(uuid, integer, integer, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_membership_birthday_on_consent() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_membership_birthday_on_customer_close() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_enqueue_wallet_card_birthdays(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION fideleo_set_membership_birthday(uuid, integer, integer, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_enqueue_wallet_card_birthdays(timestamptz, integer)
  TO fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_claim_wallet_card_reminders(text, timestamptz, integer, integer)
  TO fideleo_worker;
