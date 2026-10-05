import type { Pool, PoolClient } from 'pg';
import { withTenantSnapshotTransaction } from './tenant-context';
export interface CrmReadAudit {
  staffId: string;
  requestId: string;
  kind: 'CRM_LIST' | 'CRM_PROFILE' | 'CRM_TIMELINE' | 'CRM_NOTES' | 'SEGMENT_PREVIEW';
  membershipId?: string;
}
export async function withCrmRead<T>(
  pool: Pool,
  tenant: string,
  audit: CrmReadAudit | undefined,
  action: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTenantSnapshotTransaction(pool, tenant, async (client) => {
    if (audit) {
      const actor = (
        await client.query<{ value: { allStores: boolean } }>(
          'SELECT fideleo_crm_actor($1,$2) AS value',
          [tenant, audit.staffId],
        )
      ).rows[0]!.value;
      if (!actor.allStores) {
        const error = new Error('CRM access denied');
        Object.assign(error, { code: '42501' });
        throw error;
      }
    }
    const result = await action(client);
    if (audit) {
      const count =
        typeof result === 'object' &&
        result !== null &&
        'items' in result &&
        Array.isArray(result.items)
          ? result.items.length
          : 1;
      await client.query('SELECT fideleo_crm_audit($1,$2,$3,$4,NULL,$5,$6)', [
        tenant,
        audit.staffId,
        audit.kind,
        audit.membershipId ?? null,
        count,
        audit.requestId,
      ]);
    }
    return result;
  });
}
