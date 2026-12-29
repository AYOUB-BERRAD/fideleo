-- FID-103 : deux premiers passages de clients différents, au même instant et dans la même enseigne, se
-- bloquaient mutuellement (PostgreSQL 40P01). Chaque transaction garde déjà le programme en KEY SHARE,
-- puis demandait FOR UPDATE sur la même ligne et attendait l'autre.
--
-- FOR SHARE suffit : la fonction lit le programme sans le modifier. Une publication (FOR UPDATE) attend
-- toujours la fin des passages en cours, donc l'unité du compte reste celle de la version publiée.
-- Seul ce verrou change ; droits et signature restent ceux de la migration 0012.
CREATE OR REPLACE FUNCTION public.fideleo_ensure_loyalty_account(input_tenant_id uuid, input_account_id uuid, input_membership_id uuid, input_program_id uuid, input_unit text, input_created_at timestamp with time zone)
 RETURNS TABLE(account_id uuid, account_unit text, account_balance bigint, account_version bigint, account_created_at timestamp with time zone, account_updated_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  existing_account public.loyalty_account%ROWTYPE;
  published_mode text;
BEGIN
  IF public.fideleo_current_customer_id() IS NOT NULL
    OR input_tenant_id IS DISTINCT FROM public.fideleo_current_tenant_id()
  THEN
    RAISE EXCEPTION 'Loyalty account scope is invalid.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF input_unit NOT IN ('POINTS', 'VISITS') OR input_created_at IS NULL THEN
    RAISE EXCEPTION 'Loyalty account input is invalid.' USING ERRCODE = 'P3001';
  END IF;

  PERFORM 1
  FROM public.membership
  WHERE tenant_id = input_tenant_id AND id = input_membership_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT * INTO existing_account
  FROM public.loyalty_account
  WHERE tenant_id = input_tenant_id
    AND membership_id = input_membership_id
    AND program_id = input_program_id
  FOR UPDATE;
  IF FOUND THEN
    IF existing_account.unit IS DISTINCT FROM input_unit THEN
      RAISE EXCEPTION 'Loyalty account unit is incompatible.' USING ERRCODE = 'P3004';
    END IF;
    RETURN QUERY SELECT existing_account.id, existing_account.unit,
      existing_account.balance, existing_account.version,
      existing_account.created_at, existing_account.updated_at;
    RETURN;
  END IF;

  PERFORM 1
  FROM public.loyalty_program
  WHERE tenant_id = input_tenant_id AND id = input_program_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loyalty program was not found.' USING ERRCODE = 'P3003';
  END IF;

  SELECT mode INTO published_mode
  FROM public.program_version
  WHERE tenant_id = input_tenant_id
    AND program_id = input_program_id
    AND status = 'PUBLISHED';
  IF published_mode IS NULL THEN
    RAISE EXCEPTION 'Published program version was not found.' USING ERRCODE = 'P3003';
  END IF;
  IF published_mode IS DISTINCT FROM input_unit THEN
    RAISE EXCEPTION 'Loyalty account unit is incompatible.' USING ERRCODE = 'P3004';
  END IF;

  INSERT INTO public.loyalty_account (
    id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
  ) VALUES (
    input_account_id, input_tenant_id, input_membership_id, input_program_id,
    input_unit, 0, 0, input_created_at, input_created_at
  )
  RETURNING * INTO existing_account;

  RETURN QUERY SELECT existing_account.id, existing_account.unit,
    existing_account.balance, existing_account.version,
    existing_account.created_at, existing_account.updated_at;
END;
$function$;
