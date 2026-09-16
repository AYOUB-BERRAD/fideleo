import {
  CustomerQrError,
  type CustomerQrRepository,
  type CustomerQrToken,
  type MembershipStatus,
  type QrResolution,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';

interface ConsumedTokenRow {
  qr_token_id: string;
  qr_customer_id: string;
}

interface MembershipRow {
  id: string;
  status: MembershipStatus;
}

function hashBytes(tokenHash: string): Buffer {
  return Buffer.from(tokenHash, 'hex');
}

export class PostgresCustomerQrRepository implements CustomerQrRepository {
  constructor(private readonly pool: Pool) {}

  issueForCustomer(token: CustomerQrToken): Promise<void> {
    return withCustomerTransaction(this.pool, token.customerId, async (client) => {
      try {
        await client.query('SELECT fideleo_issue_customer_qr_token($1, $2, $3, $4, $5)', [
          token.id,
          token.customerId,
          hashBytes(token.tokenHash),
          token.issuedAt,
          token.expiresAt,
        ]);
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23514'
        ) {
          throw new CustomerQrError(
            'QR_STATE_INVALID',
            'A closed Customer cannot issue a QR token.',
          );
        }
        throw error;
      }
    });
  }

  revokeForCustomer(customerId: string, now: Date): Promise<number> {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      const result = await client.query<{ count: string }>(
        'SELECT fideleo_revoke_customer_qr_tokens($1, $2)::text AS count',
        [customerId, now],
      );
      return Number(result.rows[0]?.count ?? 0);
    });
  }

  consumeForResolution(input: {
    tokenHash: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
    resolutionId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<QrResolution | null> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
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
      if (!scope.rows[0]?.authorized) {
        throw new CustomerQrError('QR_SCOPE_INVALID', 'The QR resolution scope is invalid.');
      }

      const consumed = await client.query<ConsumedTokenRow>(
        'SELECT qr_token_id, qr_customer_id FROM fideleo_consume_customer_qr_token($1, $2)',
        [hashBytes(input.tokenHash), input.now],
      );
      const token = consumed.rows[0];
      if (!token) return null;

      const membershipResult = await client.query<MembershipRow>(
        `SELECT id, status
         FROM membership
         WHERE tenant_id = $1 AND customer_id = $2`,
        [input.tenantId, token.qr_customer_id],
      );
      const membership = membershipResult.rows[0] ?? null;
      const status = membership ? 'MEMBERSHIP_FOUND' : 'MEMBERSHIP_REQUIRED';

      await client.query(
        `INSERT INTO qr_operation_context (
           id, tenant_id, store_id, staff_membership_id, customer_id,
           membership_id, qr_token_id, resolution_status, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          input.resolutionId,
          input.tenantId,
          input.storeId,
          input.staffMembershipId,
          token.qr_customer_id,
          membership?.id ?? null,
          token.qr_token_id,
          status,
          input.now,
          input.expiresAt,
        ],
      );

      return {
        resolutionId: input.resolutionId,
        status,
        membershipId: membership?.id ?? null,
        membershipStatus: membership?.status ?? null,
        expiresAt: new Date(input.expiresAt),
      };
    });
  }
}
