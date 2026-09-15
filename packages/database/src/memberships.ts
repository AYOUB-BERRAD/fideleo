import {
  reconstituteMembership,
  type BusinessMembershipProfile,
  type Membership,
  type MembershipPage,
  type MembershipRepository,
  type MembershipStatus,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import {
  withCustomerTenantTransaction,
  withCustomerTransaction,
  withTenantTransaction,
} from './tenant-context';

interface MembershipRow {
  id: string;
  tenant_id: string;
  customer_id: string;
  status: MembershipStatus;
  created_at: Date;
  updated_at: Date;
  suspended_at: Date | null;
  closed_at: Date | null;
  reactivated_at: Date | null;
}

interface BusinessMembershipRow extends MembershipRow {
  verified_email: string | null;
}

const columns = `
  id, tenant_id, customer_id, status, created_at, updated_at,
  suspended_at, closed_at, reactivated_at`;

function toMembership(row: MembershipRow): Membership {
  return reconstituteMembership({
    id: row.id,
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    suspendedAt: row.suspended_at,
    closedAt: row.closed_at,
    reactivatedAt: row.reactivated_at,
  });
}

function nextCursor(membership: Membership): string {
  return Buffer.from(
    JSON.stringify({ createdAt: membership.createdAt.toISOString(), id: membership.id }),
    'utf8',
  ).toString('base64url');
}

async function transition(
  client: PoolClient,
  sql: string,
  values: unknown[],
): Promise<Membership | null> {
  const result = await client.query<MembershipRow>(sql, values);
  return result.rows[0] ? toMembership(result.rows[0]) : null;
}

export class PostgresMembershipRepository implements MembershipRepository {
  constructor(private readonly pool: Pool) {}

  join(input: {
    id: string;
    tenantId: string;
    customerId: string;
    now: Date;
  }): Promise<Membership | null> {
    return withCustomerTenantTransaction(
      this.pool,
      input.customerId,
      input.tenantId,
      async (client) => {
        const result = await client.query<MembershipRow>(
          `WITH eligible_tenant AS MATERIALIZED (
             SELECT id FROM tenant WHERE id = $2 AND status = 'ACTIVE' FOR SHARE
           ), eligible_customer AS MATERIALIZED (
             SELECT id FROM customer WHERE id = $3 AND status = 'ACTIVE' FOR SHARE
           )
           INSERT INTO membership (
             id, tenant_id, customer_id, status, created_at, updated_at,
             suspended_at, closed_at, reactivated_at
           )
           SELECT $1, tenant.id, customer.id, 'ACTIVE', $4, $4, NULL, NULL, NULL
           FROM eligible_tenant AS tenant
           CROSS JOIN eligible_customer AS customer
           ON CONFLICT (tenant_id, customer_id) DO UPDATE
           SET status = CASE
                 WHEN membership.status = 'CLOSED' THEN 'ACTIVE'
                 ELSE membership.status
               END,
               updated_at = CASE
                 WHEN membership.status = 'CLOSED' THEN EXCLUDED.updated_at
                 ELSE membership.updated_at
               END,
               reactivated_at = CASE
                 WHEN membership.status = 'CLOSED' THEN EXCLUDED.updated_at
                 ELSE membership.reactivated_at
               END
           RETURNING ${columns}`,
          [input.id, input.tenantId, input.customerId, input.now],
        );
        return result.rows[0] ? toMembership(result.rows[0]) : null;
      },
    );
  }

  listForCustomer(
    customerId: string,
    page: { limit: number; cursor: { createdAt: Date; id: string } | null },
  ): Promise<MembershipPage> {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      const result = await client.query<MembershipRow>(
        `SELECT ${columns}
         FROM membership
         WHERE customer_id = $1
           AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::uuid))
         ORDER BY created_at, id
         LIMIT $4`,
        [customerId, page.cursor?.createdAt ?? null, page.cursor?.id ?? null, page.limit + 1],
      );
      const memberships = result.rows.map(toMembership);
      const hasNextPage = memberships.length > page.limit;
      const items = memberships.slice(0, page.limit);
      return {
        items,
        nextCursor: hasNextPage && items.length > 0 ? nextCursor(items.at(-1)!) : null,
      };
    });
  }

  closeForCustomer(
    customerId: string,
    membershipId: string,
    now: Date,
  ): Promise<Membership | null> {
    return withCustomerTransaction(this.pool, customerId, (client) =>
      transition(
        client,
        `UPDATE membership
         SET status = CASE WHEN status IN ('ACTIVE', 'SUSPENDED') THEN 'CLOSED' ELSE status END,
             updated_at = CASE WHEN status IN ('ACTIVE', 'SUSPENDED') THEN $3 ELSE updated_at END,
             closed_at = CASE WHEN status IN ('ACTIVE', 'SUSPENDED') THEN $3 ELSE closed_at END
         WHERE customer_id = $1 AND id = $2
         RETURNING ${columns}`,
        [customerId, membershipId, now],
      ),
    );
  }

  findForTenant(tenantId: string, membershipId: string): Promise<BusinessMembershipProfile | null> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query<BusinessMembershipRow>(
        `SELECT membership.id, membership.tenant_id, membership.customer_id, membership.status,
                membership.created_at, membership.updated_at, membership.suspended_at,
                membership.closed_at, membership.reactivated_at,
                CASE WHEN customer.status = 'ACTIVE' THEN customer.verified_email ELSE NULL END
                  AS verified_email
         FROM membership
         JOIN customer ON customer.id = membership.customer_id
         WHERE membership.tenant_id = $1 AND membership.id = $2`,
        [tenantId, membershipId],
      );
      const row = result.rows[0];
      return row ? { membership: toMembership(row), verifiedEmail: row.verified_email } : null;
    });
  }

  suspendForTenant(tenantId: string, membershipId: string, now: Date): Promise<Membership | null> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      transition(
        client,
        `UPDATE membership
         SET status = CASE WHEN status = 'ACTIVE' THEN 'SUSPENDED' ELSE status END,
             updated_at = CASE WHEN status = 'ACTIVE' THEN $3 ELSE updated_at END,
             suspended_at = CASE WHEN status = 'ACTIVE' THEN $3 ELSE suspended_at END
         WHERE tenant_id = $1 AND id = $2
           AND EXISTS (
             SELECT 1 FROM customer
             WHERE customer.id = membership.customer_id AND customer.status = 'ACTIVE'
           )
         RETURNING ${columns}`,
        [tenantId, membershipId, now],
      ),
    );
  }

  activateForTenant(tenantId: string, membershipId: string, now: Date): Promise<Membership | null> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      transition(
        client,
        `UPDATE membership
         SET status = CASE WHEN status = 'SUSPENDED' THEN 'ACTIVE' ELSE status END,
             updated_at = CASE WHEN status = 'SUSPENDED' THEN $3 ELSE updated_at END,
             reactivated_at = CASE WHEN status = 'SUSPENDED' THEN $3 ELSE reactivated_at END
         WHERE tenant_id = $1 AND id = $2
           AND EXISTS (
             SELECT 1 FROM customer
             WHERE customer.id = membership.customer_id AND customer.status = 'ACTIVE'
           )
         RETURNING ${columns}`,
        [tenantId, membershipId, now],
      ),
    );
  }
}
