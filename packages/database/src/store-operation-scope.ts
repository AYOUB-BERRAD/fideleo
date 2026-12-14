import type { PoolClient } from 'pg';

/**
 * Vrai si le Staff peut opérer en caisse dans ce magasin : Staff et magasin actifs, rôle de
 * caisse (OWNER, MANAGER, CASHIER) et magasin dans son périmètre. À appeler dans une transaction
 * tenant (RLS).
 */
export async function staffCanOperateStore(
  client: PoolClient,
  input: { tenantId: string; storeId: string; staffMembershipId: string },
): Promise<boolean> {
  const scope = await client.query<{ authorized: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM staff_membership
       JOIN staff_user ON staff_user.id = staff_membership.staff_user_id
       JOIN store
         ON store.tenant_id = staff_membership.tenant_id
        AND store.id = $2
        AND store.status = 'ACTIVE'
       WHERE staff_membership.tenant_id = $1
         AND staff_membership.id = $3
         AND staff_membership.status = 'ACTIVE'
         AND staff_membership.role IN ('OWNER', 'MANAGER', 'CASHIER')
         AND staff_user.status = 'ACTIVE'
         AND (
           staff_membership.all_stores
           OR EXISTS (
             SELECT 1 FROM staff_store_scope
             WHERE staff_store_scope.tenant_id = staff_membership.tenant_id
               AND staff_store_scope.staff_membership_id = staff_membership.id
               AND staff_store_scope.store_id = store.id
           )
         )
     ) AS authorized`,
    [input.tenantId, input.storeId, input.staffMembershipId],
  );
  return scope.rows[0]?.authorized === true;
}
