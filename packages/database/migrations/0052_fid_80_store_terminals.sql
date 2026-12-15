-- FID-80 (ADR-015, proposé) : caisses activées par lien ou code.
-- Une caisse est un poste de magasin. Elle agit avec une identité technique `fideleo-terminal`
-- et une StaffMembership CASHIER limitée à son magasin : toutes les routes existantes relisent
-- donc les mêmes permissions, scopes et politiques RLS. Lien, code et identifiant de poste ne
-- sont stockés que hachés (SHA-256) ; seules les fonctions ci-dessous les comparent.

CREATE TABLE store_terminal (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60 AND label = btrim(label)),
  status text NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REVOKED')),
  activation_token_hash bytea,
  activation_code_hash bytea,
  activation_expires_at timestamptz,
  credential_hash bytea,
  created_by_staff_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  activated_at timestamptz,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT store_terminal_store_fkey
    FOREIGN KEY (tenant_id, store_id) REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_terminal_staff_membership_fkey
    FOREIGN KEY (tenant_id, staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_terminal_creator_fkey
    FOREIGN KEY (tenant_id, created_by_staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT store_terminal_staff_membership_key UNIQUE (staff_membership_id),
  CONSTRAINT store_terminal_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT store_terminal_hash_length_check CHECK (
    (activation_token_hash IS NULL OR octet_length(activation_token_hash) = 32)
    AND (activation_code_hash IS NULL OR octet_length(activation_code_hash) = 32)
    AND (credential_hash IS NULL OR octet_length(credential_hash) = 32)
  ),
  CONSTRAINT store_terminal_state_check CHECK (
    (
      status = 'PENDING'
      AND activation_token_hash IS NOT NULL
      AND activation_code_hash IS NOT NULL
      AND activation_expires_at > created_at
      AND credential_hash IS NULL
      AND activated_at IS NULL
      AND revoked_at IS NULL
    )
    OR (
      status = 'ACTIVE'
      AND activation_token_hash IS NULL
      AND activation_code_hash IS NULL
      AND credential_hash IS NOT NULL
      AND activated_at >= created_at
      AND revoked_at IS NULL
    )
    OR (
      status = 'REVOKED'
      AND activation_token_hash IS NULL
      AND activation_code_hash IS NULL
      AND credential_hash IS NULL
      AND revoked_at >= created_at
    )
  )
);

CREATE UNIQUE INDEX store_terminal_activation_token_idx
  ON store_terminal (activation_token_hash) WHERE activation_token_hash IS NOT NULL;
CREATE UNIQUE INDEX store_terminal_activation_code_idx
  ON store_terminal (activation_code_hash) WHERE activation_code_hash IS NOT NULL;
CREATE UNIQUE INDEX store_terminal_credential_idx
  ON store_terminal (credential_hash) WHERE credential_hash IS NOT NULL;
CREATE INDEX store_terminal_tenant_store_idx
  ON store_terminal (tenant_id, store_id, created_at, id);

ALTER TABLE store_terminal ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_terminal FORCE ROW LEVEL SECURITY;
CREATE POLICY store_terminal_tenant_select_policy ON store_terminal
  FOR SELECT
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

-- Le fournisseur `fideleo-terminal` est réservé aux fonctions de ce fichier : le rôle runtime ne
-- peut ni créer ni modifier une identité de caisse, ni changer le rôle ou le statut de sa
-- StaffMembership (ADR-015 §2).
CREATE FUNCTION fideleo_guard_terminal_staff_user()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user IN ('fideleo_app', 'fideleo_worker')
     AND (NEW.provider = 'fideleo-terminal'
          OR (TG_OP = 'UPDATE' AND OLD.provider = 'fideleo-terminal')) THEN
    RAISE EXCEPTION 'Terminal identities are managed by Fideleo only.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER staff_user_terminal_guard
  BEFORE INSERT OR UPDATE ON staff_user
  FOR EACH ROW EXECUTE FUNCTION fideleo_guard_terminal_staff_user();

CREATE FUNCTION fideleo_guard_terminal_staff_membership()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user IN ('fideleo_app', 'fideleo_worker')
     AND EXISTS (
       SELECT 1 FROM public.staff_user
       WHERE id IN (NEW.staff_user_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.staff_user_id END)
         AND provider = 'fideleo-terminal'
     ) THEN
    RAISE EXCEPTION 'Terminal memberships are managed by Fideleo only.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER staff_membership_terminal_guard
  BEFORE INSERT OR UPDATE ON staff_membership
  FOR EACH ROW EXECUTE FUNCTION fideleo_guard_terminal_staff_membership();

CREATE FUNCTION fideleo_guard_terminal_store_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  target_membership_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.staff_membership_id
                                    ELSE NEW.staff_membership_id END;
BEGIN
  IF current_user IN ('fideleo_app', 'fideleo_worker')
     AND EXISTS (
       SELECT 1
       FROM public.staff_membership membership
       JOIN public.staff_user identity ON identity.id = membership.staff_user_id
       WHERE membership.id = target_membership_id AND identity.provider = 'fideleo-terminal'
     ) THEN
    RAISE EXCEPTION 'Terminal store scopes are managed by Fideleo only.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER staff_store_scope_terminal_guard
  BEFORE INSERT OR DELETE ON staff_store_scope
  FOR EACH ROW EXECUTE FUNCTION fideleo_guard_terminal_store_scope();

-- Création par un Staff du tenant courant. Les permissions (`staff.manage`) sont vérifiées par
-- l'application ; la fonction revérifie un créateur OWNER actif et un magasin actif.
CREATE FUNCTION fideleo_create_store_terminal(
  input_terminal_id uuid,
  input_staff_user_id uuid,
  input_staff_membership_id uuid,
  input_store_scope_id uuid,
  input_store_id uuid,
  input_label text,
  input_creator_membership_id uuid,
  input_activation_token_hash bytea,
  input_activation_code_hash bytea,
  input_activation_expires_at timestamptz,
  input_audit_id uuid,
  input_request_id uuid,
  input_now timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  scope_tenant_id uuid := public.fideleo_current_tenant_id();
BEGIN
  IF scope_tenant_id IS NULL OR public.fideleo_current_customer_id() IS NOT NULL
     OR input_now IS NULL THEN
    RAISE EXCEPTION 'Store terminal scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1
  FROM public.staff_membership creator
  JOIN public.staff_user creator_user ON creator_user.id = creator.staff_user_id
  JOIN public.tenant ON tenant.id = creator.tenant_id AND tenant.status = 'ACTIVE'
  WHERE creator.tenant_id = scope_tenant_id
    AND creator.id = input_creator_membership_id
    AND creator.status = 'ACTIVE'
    AND creator.role = 'OWNER'
    AND creator_user.status = 'ACTIVE'
    AND creator_user.provider <> 'fideleo-terminal';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Store terminal scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM public.store
  WHERE tenant_id = scope_tenant_id AND id = input_store_id AND status = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Store terminal requires an active store.' USING ERRCODE = 'P4801';
  END IF;

  INSERT INTO public.staff_user (id, provider, subject, display_name, status, created_at, updated_at)
  VALUES (input_staff_user_id, 'fideleo-terminal', input_terminal_id::text, input_label, 'ACTIVE',
          input_now, input_now);
  INSERT INTO public.staff_membership (
    id, tenant_id, staff_user_id, role, status, all_stores, created_at, updated_at, revoked_at
  ) VALUES (
    input_staff_membership_id, scope_tenant_id, input_staff_user_id, 'CASHIER', 'SUSPENDED',
    false, input_now, input_now, NULL
  );
  INSERT INTO public.staff_store_scope (id, tenant_id, staff_membership_id, store_id, created_at)
  VALUES (input_store_scope_id, scope_tenant_id, input_staff_membership_id, input_store_id,
          input_now);
  INSERT INTO public.store_terminal (
    id, tenant_id, store_id, staff_membership_id, label, status, activation_token_hash,
    activation_code_hash, activation_expires_at, credential_hash, created_by_staff_membership_id,
    created_at, activated_at, last_seen_at, revoked_at
  ) VALUES (
    input_terminal_id, scope_tenant_id, input_store_id, input_staff_membership_id, input_label,
    'PENDING', input_activation_token_hash, input_activation_code_hash,
    input_activation_expires_at, NULL, input_creator_membership_id, input_now, NULL, NULL, NULL
  );
  INSERT INTO public.audit_event (
    id, tenant_id, actor_ref, action, resource_type, resource_id, outcome, request_id,
    occurred_at, details
  ) VALUES (
    input_audit_id, scope_tenant_id, 'staff-membership:' || input_creator_membership_id,
    'store-terminal.created', 'store-terminal', input_terminal_id, 'success', input_request_id,
    input_now, jsonb_build_object('storeId', input_store_id)
  );
END;
$$;

-- Activation sans tenant connu : un seul hachage (lien OU code), usage unique, avant échéance.
CREATE FUNCTION fideleo_activate_store_terminal(
  input_activation_token_hash bytea,
  input_activation_code_hash bytea,
  input_credential_hash bytea,
  input_audit_id uuid,
  input_now timestamptz
)
RETURNS TABLE (
  terminal_id uuid,
  terminal_tenant_id uuid,
  terminal_store_id uuid,
  terminal_label text,
  tenant_name text,
  store_name text,
  terminal_activated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  target public.store_terminal%ROWTYPE;
BEGIN
  IF input_now IS NULL OR input_credential_hash IS NULL
     OR octet_length(input_credential_hash) <> 32
     OR (input_activation_token_hash IS NULL) = (input_activation_code_hash IS NULL) THEN
    RETURN;
  END IF;

  SELECT * INTO target
  FROM public.store_terminal terminal
  WHERE terminal.status = 'PENDING'
    AND (
      (input_activation_token_hash IS NOT NULL
        AND terminal.activation_token_hash = input_activation_token_hash)
      OR (input_activation_code_hash IS NOT NULL
        AND terminal.activation_code_hash = input_activation_code_hash)
    )
  FOR UPDATE;
  IF NOT FOUND OR target.activation_expires_at <= input_now THEN
    RETURN;
  END IF;
  PERFORM 1
  FROM public.tenant
  JOIN public.store ON store.tenant_id = tenant.id AND store.id = target.store_id
  WHERE tenant.id = target.tenant_id AND tenant.status = 'ACTIVE' AND store.status = 'ACTIVE';
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.store_terminal
  SET status = 'ACTIVE',
      activation_token_hash = NULL,
      activation_code_hash = NULL,
      activation_expires_at = NULL,
      credential_hash = input_credential_hash,
      activated_at = GREATEST(input_now, created_at),
      last_seen_at = GREATEST(input_now, created_at)
  WHERE id = target.id;
  UPDATE public.staff_membership
  SET status = 'ACTIVE', updated_at = GREATEST(updated_at, input_now)
  WHERE tenant_id = target.tenant_id AND id = target.staff_membership_id
    AND status = 'SUSPENDED';
  INSERT INTO public.audit_event (
    id, tenant_id, actor_ref, action, resource_type, resource_id, outcome, request_id,
    occurred_at, details
  ) VALUES (
    input_audit_id, target.tenant_id, 'store-terminal:' || target.id,
    'store-terminal.activated', 'store-terminal', target.id, 'success', input_audit_id,
    input_now,
    jsonb_build_object(
      'storeId', target.store_id,
      'method', CASE WHEN input_activation_token_hash IS NOT NULL THEN 'link' ELSE 'code' END
    )
  );

  RETURN QUERY
  SELECT target.id, target.tenant_id, target.store_id, target.label, tenant.name, store.name,
         GREATEST(input_now, target.created_at)
  FROM public.tenant
  JOIN public.store ON store.tenant_id = tenant.id AND store.id = target.store_id
  WHERE tenant.id = target.tenant_id;
END;
$$;

-- Authentification d'une requête de caisse : identifiant haché -> poste actif. La date de
-- dernière activité n'est écrite qu'une fois toutes les 5 minutes.
CREATE FUNCTION fideleo_authenticate_store_terminal(
  input_credential_hash bytea,
  input_now timestamptz
)
RETURNS TABLE (
  terminal_id uuid,
  terminal_tenant_id uuid,
  terminal_store_id uuid,
  terminal_label text,
  terminal_activated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  target public.store_terminal%ROWTYPE;
BEGIN
  IF input_credential_hash IS NULL OR input_now IS NULL THEN
    RETURN;
  END IF;
  SELECT terminal.* INTO target
  FROM public.store_terminal terminal
  JOIN public.staff_membership membership
    ON membership.tenant_id = terminal.tenant_id
   AND membership.id = terminal.staff_membership_id
   AND membership.status = 'ACTIVE'
  JOIN public.staff_user identity
    ON identity.id = membership.staff_user_id AND identity.status = 'ACTIVE'
  JOIN public.tenant ON tenant.id = terminal.tenant_id AND tenant.status = 'ACTIVE'
  WHERE terminal.credential_hash = input_credential_hash
    AND terminal.status = 'ACTIVE';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF target.last_seen_at IS NULL OR target.last_seen_at < input_now - interval '5 minutes' THEN
    UPDATE public.store_terminal
    SET last_seen_at = input_now
    WHERE id = target.id AND status = 'ACTIVE';
  END IF;
  RETURN QUERY SELECT target.id, target.tenant_id, target.store_id, target.label,
                      target.activated_at;
END;
$$;

-- Révocation par un Staff du tenant courant : poste, Membership et identité technique.
CREATE FUNCTION fideleo_revoke_store_terminal(
  input_terminal_id uuid,
  input_actor_membership_id uuid,
  input_audit_id uuid,
  input_request_id uuid,
  input_now timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  scope_tenant_id uuid := public.fideleo_current_tenant_id();
  target public.store_terminal%ROWTYPE;
  terminal_user_id uuid;
BEGIN
  IF scope_tenant_id IS NULL OR public.fideleo_current_customer_id() IS NOT NULL
     OR input_now IS NULL THEN
    RAISE EXCEPTION 'Store terminal scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1
  FROM public.staff_membership actor
  JOIN public.staff_user actor_user ON actor_user.id = actor.staff_user_id
  WHERE actor.tenant_id = scope_tenant_id
    AND actor.id = input_actor_membership_id
    AND actor.status = 'ACTIVE'
    AND actor.role = 'OWNER'
    AND actor_user.status = 'ACTIVE'
    AND actor_user.provider <> 'fideleo-terminal';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Store terminal scope is invalid.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO target
  FROM public.store_terminal
  WHERE tenant_id = scope_tenant_id AND id = input_terminal_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Store terminal not found.' USING ERRCODE = 'P4802';
  END IF;
  IF target.status = 'REVOKED' THEN
    RETURN false;
  END IF;

  UPDATE public.store_terminal
  SET status = 'REVOKED',
      activation_token_hash = NULL,
      activation_code_hash = NULL,
      activation_expires_at = NULL,
      credential_hash = NULL,
      revoked_at = GREATEST(input_now, created_at)
  WHERE id = target.id;
  UPDATE public.staff_membership
  SET status = 'REVOKED',
      updated_at = GREATEST(updated_at, input_now),
      revoked_at = GREATEST(created_at, input_now)
  WHERE tenant_id = scope_tenant_id AND id = target.staff_membership_id
  RETURNING staff_user_id INTO terminal_user_id;
  UPDATE public.staff_user
  SET status = 'REVOKED', updated_at = GREATEST(updated_at, input_now)
  WHERE id = terminal_user_id;
  INSERT INTO public.audit_event (
    id, tenant_id, actor_ref, action, resource_type, resource_id, outcome, request_id,
    occurred_at, details
  ) VALUES (
    input_audit_id, scope_tenant_id, 'staff-membership:' || input_actor_membership_id,
    'store-terminal.revoked', 'store-terminal', target.id, 'success', input_request_id,
    input_now, jsonb_build_object('storeId', target.store_id)
  );
  RETURN true;
END;
$$;

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK(action IN(
  'tenant.created','tenant.suspended','store.created','store.updated','reward.created','reward.draft-created',
  'reward.draft-updated','reward.published','reward.archived','reward.stock-updated','reward.granted',
  'redemption.reserved','redemption.cancelled','redemption.expired','redemption.fulfilled',
  'pos.store-mapping-upserted','pos.member-mapping-upserted','onboarding.started',
  'onboarding.resource-linked','onboarding.publication-requested','onboarding.completed',
  'store-terminal.created','store-terminal.activated','store-terminal.revoked'));
ALTER TABLE audit_event DROP CONSTRAINT audit_event_resource_type_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_resource_type_check CHECK(resource_type IN(
  'tenant','store','reward','reward-version','reward-stock','reward-grant','redemption',
  'pos-store-mapping','pos-member-mapping','merchant-onboarding','store-terminal'));

REVOKE ALL ON store_terminal FROM PUBLIC, fideleo_app, fideleo_worker;
GRANT SELECT (
  id, tenant_id, store_id, staff_membership_id, label, status, activation_expires_at,
  created_by_staff_membership_id, created_at, activated_at, last_seen_at, revoked_at
) ON store_terminal TO fideleo_app;

REVOKE ALL ON FUNCTION fideleo_guard_terminal_staff_user() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_guard_terminal_staff_membership() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_guard_terminal_store_scope() FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_create_store_terminal(
  uuid, uuid, uuid, uuid, uuid, text, uuid, bytea, bytea, timestamptz, uuid, uuid, timestamptz
) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_activate_store_terminal(bytea, bytea, bytea, uuid, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_authenticate_store_terminal(bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION fideleo_revoke_store_terminal(uuid, uuid, uuid, uuid, timestamptz)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_create_store_terminal(
  uuid, uuid, uuid, uuid, uuid, text, uuid, bytea, bytea, timestamptz, uuid, uuid, timestamptz
) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_activate_store_terminal(bytea, bytea, bytea, uuid, timestamptz)
  TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_authenticate_store_terminal(bytea, timestamptz) TO fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_revoke_store_terminal(uuid, uuid, uuid, uuid, timestamptz)
  TO fideleo_app;
