import {
  reconstituteStaffMembership,
  reconstituteStaffUser,
  type ExternalStaffIdentity,
  type StaffAccess,
  type StaffAccessRepository,
  type StaffMembership,
  type StaffMembershipStatus,
  type StaffRole,
  type StaffTenantOnboardingRepository,
  type StaffTenantOnboardingTransaction,
  type StaffUser,
  type StaffUserStatus,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresTenantTransaction } from './tenants';

interface StaffUserRow {
  id: string;
  provider: string;
  subject: string;
  display_name: string;
  status: StaffUserStatus;
  created_at: Date;
  updated_at: Date;
}

interface StaffMembershipRow {
  id: string;
  tenant_id: string;
  staff_user_id: string;
  role: StaffRole;
  status: StaffMembershipStatus;
  all_stores: boolean;
  created_at: Date;
  updated_at: Date;
  revoked_at: Date | null;
}

interface StaffAccessRow extends StaffUserRow {
  membership_id: string;
  tenant_id: string;
  staff_user_id: string;
  role: StaffRole;
  membership_status: StaffMembershipStatus;
  all_stores: boolean;
  membership_created_at: Date;
  membership_updated_at: Date;
  revoked_at: Date | null;
  store_ids: string[];
}

function toStaffUser(row: StaffUserRow): StaffUser {
  return reconstituteStaffUser({
    id: row.id,
    provider: row.provider,
    subject: row.subject,
    displayName: row.display_name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toStaffMembership(row: StaffMembershipRow): StaffMembership {
  return reconstituteStaffMembership({
    id: row.id,
    tenantId: row.tenant_id,
    staffUserId: row.staff_user_id,
    role: row.role,
    status: row.status,
    allStores: row.all_stores,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revokedAt: row.revoked_at,
  });
}

export class PostgresStaffAccessTransaction {
  constructor(private readonly client: PoolClient) {}

  async ensureStaffUser(candidate: StaffUser): Promise<StaffUser> {
    const result = await this.client.query<StaffUserRow>(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (provider, subject) DO UPDATE
       SET display_name = EXCLUDED.display_name,
           updated_at = GREATEST(staff_user.updated_at, EXCLUDED.updated_at)
       RETURNING id, provider, subject, display_name, status, created_at, updated_at`,
      [
        candidate.id,
        candidate.provider,
        candidate.subject,
        candidate.displayName,
        candidate.status,
        candidate.createdAt,
        candidate.updatedAt,
      ],
    );
    return toStaffUser(result.rows[0]!);
  }

  async insertStaffMembership(membership: StaffMembership): Promise<void> {
    await this.client.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        membership.id,
        membership.tenantId,
        membership.staffUserId,
        membership.role,
        membership.status,
        membership.allStores,
        membership.createdAt,
        membership.updatedAt,
        membership.revokedAt,
      ],
    );
  }
}

export class PostgresStaffAccessRepository implements StaffAccessRepository {
  constructor(private readonly pool: Pool) {}

  async findAccess(identity: ExternalStaffIdentity, tenantId: string): Promise<StaffAccess | null> {
    const result = await this.pool.query<StaffAccessRow>(
      `SELECT
         staff_user.id, staff_user.provider, staff_user.subject, staff_user.display_name,
         staff_user.status, staff_user.created_at, staff_user.updated_at,
         staff_membership.id AS membership_id, staff_membership.tenant_id,
         staff_membership.staff_user_id, staff_membership.role,
         staff_membership.status AS membership_status, staff_membership.all_stores,
         staff_membership.created_at AS membership_created_at,
         staff_membership.updated_at AS membership_updated_at,
         staff_membership.revoked_at,
         COALESCE(
           array_agg(staff_store_scope.store_id) FILTER (WHERE staff_store_scope.store_id IS NOT NULL),
           ARRAY[]::uuid[]
         ) AS store_ids
       FROM staff_user
       JOIN staff_membership ON staff_membership.staff_user_id = staff_user.id
       JOIN tenant ON tenant.id = staff_membership.tenant_id AND tenant.status = 'ACTIVE'
       LEFT JOIN staff_store_scope
         ON staff_store_scope.tenant_id = staff_membership.tenant_id
        AND staff_store_scope.staff_membership_id = staff_membership.id
       WHERE staff_user.provider = $1
         AND staff_user.subject = $2
         AND staff_membership.tenant_id = $3
       GROUP BY staff_user.id, staff_membership.id`,
      [identity.provider, identity.subject, tenantId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      user: toStaffUser(row),
      membership: toStaffMembership({
        id: row.membership_id,
        tenant_id: row.tenant_id,
        staff_user_id: row.staff_user_id,
        role: row.role,
        status: row.membership_status,
        all_stores: row.all_stores,
        created_at: row.membership_created_at,
        updated_at: row.membership_updated_at,
        revoked_at: row.revoked_at,
      }),
      storeIds: row.store_ids,
    };
  }
}

class PostgresStaffTenantOnboardingTransaction implements StaffTenantOnboardingTransaction {
  private readonly tenantTransaction: PostgresTenantTransaction;
  private readonly staffTransaction: PostgresStaffAccessTransaction;

  constructor(client: PoolClient) {
    this.tenantTransaction = new PostgresTenantTransaction(client);
    this.staffTransaction = new PostgresStaffAccessTransaction(client);
  }

  ensureStaffUser(candidate: StaffUser): Promise<StaffUser> {
    return this.staffTransaction.ensureStaffUser(candidate);
  }

  insertTenant(tenant: Parameters<PostgresTenantTransaction['insertTenant']>[0]): Promise<void> {
    return this.tenantTransaction.insertTenant(tenant);
  }

  insertStaffMembership(membership: StaffMembership): Promise<void> {
    return this.staffTransaction.insertStaffMembership(membership);
  }

  appendAuditEvent(
    event: Parameters<PostgresTenantTransaction['appendAuditEvent']>[0],
  ): Promise<void> {
    return this.tenantTransaction.appendAuditEvent(event);
  }
}

export class PostgresStaffTenantOnboardingRepository implements StaffTenantOnboardingRepository {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(
    operation: (transaction: StaffTenantOnboardingTransaction) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(new PostgresStaffTenantOnboardingTransaction(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
