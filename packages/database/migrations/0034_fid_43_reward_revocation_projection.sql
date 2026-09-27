-- FID-43: expose append-only challenge revocations without mutating RewardGrant history.
CREATE OR REPLACE FUNCTION fideleo_list_customer_reward_grants_v2(
  input_membership_id uuid,input_limit integer,input_cursor_granted_at timestamptz,
  input_cursor_id uuid,input_now timestamptz
)
RETURNS TABLE (
  grant_id uuid,tenant_id uuid,membership_id uuid,reward_version_id uuid,
  granted_at timestamptz,expires_at timestamptz,grant_status text,created_at timestamptz,
  reward_id uuid,reward_name text,reward_version integer,description text,unit text,
  cost_units bigint,conditions jsonb,validity text,consumed boolean
)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = pg_catalog AS $$
DECLARE scoped_customer_id uuid; scoped_tenant_id uuid;
BEGIN
  scoped_customer_id:=public.fideleo_current_customer_id();
  IF scoped_customer_id IS NULL OR public.fideleo_current_tenant_id() IS NULL
    OR input_membership_id IS NULL OR input_now IS NULL OR input_limit NOT BETWEEN 1 AND 51
    OR ((input_cursor_granted_at IS NULL)<>(input_cursor_id IS NULL))
  THEN RAISE EXCEPTION 'Customer reward grant scope is invalid.' USING ERRCODE='insufficient_privilege'; END IF;
  SELECT membership.tenant_id INTO scoped_tenant_id FROM public.membership
  WHERE membership.id=input_membership_id
    AND membership.tenant_id=public.fideleo_current_tenant_id()
    AND membership.customer_id=scoped_customer_id AND membership.status='ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Reward grant Membership was not found.' USING ERRCODE='P3505'; END IF;
  RETURN QUERY SELECT grant_row.id,grant_row.tenant_id,grant_row.membership_id,
    grant_row.reward_version_id,grant_row.granted_at,grant_row.expires_at,grant_row.status,
    grant_row.created_at,reward.id,reward.name,version.version,version.description,version.unit,
    version.cost_units,version.conditions,
    CASE WHEN revocation.id IS NOT NULL THEN 'REVOKED'
      WHEN input_now<grant_row.granted_at THEN 'NOT_YET_VALID'
      WHEN grant_row.expires_at IS NOT NULL AND input_now>=grant_row.expires_at THEN 'EXPIRED'
      ELSE 'VALID' END,
    EXISTS (SELECT 1 FROM public.redemption redemption
      WHERE redemption.tenant_id=grant_row.tenant_id AND redemption.grant_id=grant_row.id
        AND redemption.status='FULFILLED')
  FROM public.reward_grant grant_row
  JOIN public.reward_version version ON version.tenant_id=grant_row.tenant_id
    AND version.id=grant_row.reward_version_id
  JOIN public.reward ON reward.tenant_id=version.tenant_id AND reward.id=version.reward_id
  LEFT JOIN public.reward_grant_revocation revocation ON revocation.tenant_id=grant_row.tenant_id
    AND revocation.reward_grant_id=grant_row.id
  WHERE grant_row.tenant_id=scoped_tenant_id AND grant_row.membership_id=input_membership_id
    AND (input_cursor_granted_at IS NULL OR
      (grant_row.granted_at,grant_row.id)<(input_cursor_granted_at,input_cursor_id))
  ORDER BY grant_row.granted_at DESC,grant_row.id DESC LIMIT input_limit;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_list_customer_reward_grants_v2(
  uuid,integer,timestamptz,uuid,timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fideleo_list_customer_reward_grants_v2(
  uuid,integer,timestamptz,uuid,timestamptz
) TO fideleo_app;
