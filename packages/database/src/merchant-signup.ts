import type {
  AuditEvent,
  ExternalStaffIdentity,
  PendingMerchantSignup,
  MerchantSignupRepository,
  MerchantSignupTransaction,
  StaffMembership,
  StaffUser,
  Tenant,
  TenantBusinessProfile,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresStaffAccessTransaction } from './staff-access';
import { withTenantTransaction } from './tenant-context';
import { PostgresTenantTransaction } from './tenants';

class PostgresMerchantSignupTransaction implements MerchantSignupTransaction {
  private readonly tenants: PostgresTenantTransaction;
  private readonly staff: PostgresStaffAccessTransaction;

  constructor(private readonly client: PoolClient) {
    this.tenants = new PostgresTenantTransaction(client);
    this.staff = new PostgresStaffAccessTransaction(client);
  }

  ensureStaffUser(candidate: StaffUser): Promise<StaffUser> {
    return this.staff.ensureStaffUser(candidate);
  }

  insertTenant(tenant: Tenant): Promise<void> {
    return this.tenants.insertTenant(tenant);
  }

  insertStaffMembership(membership: StaffMembership): Promise<void> {
    return this.staff.insertStaffMembership(membership);
  }

  async insertBusinessProfile(profile: TenantBusinessProfile): Promise<void> {
    await this.client.query(
      `INSERT INTO tenant_business_profile
         (tenant_id, activity, city, district, whatsapp_phone, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        profile.tenantId,
        profile.activity,
        profile.city,
        profile.district,
        profile.whatsappPhone,
        profile.createdAt,
        profile.updatedAt,
      ],
    );
  }

  appendAuditEvent(event: AuditEvent): Promise<void> {
    return this.tenants.appendAuditEvent(event);
  }
}

/** FID-81 : enseigne, Owner, profil commerce et audit dans une seule transaction RLS. */
export class PostgresMerchantSignupRepository implements MerchantSignupRepository {
  constructor(private readonly pool: Pool) {}

  async listPending(identity: ExternalStaffIdentity): Promise<readonly PendingMerchantSignup[]> {
    const result = await this.pool.query<{
      tenant_id: string;
      tenant_name: string;
      created_at: Date;
    }>(
      `SELECT tenant_id, tenant_name, created_at
       FROM fideleo_list_pending_merchant_signups($1, $2)`,
      [identity.provider, identity.subject],
    );
    return result.rows.map((row) => ({
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      createdAt: row.created_at,
    }));
  }

  transaction<T>(
    tenantId: string,
    operation: (transaction: MerchantSignupTransaction) => Promise<T>,
  ): Promise<T> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      operation(new PostgresMerchantSignupTransaction(client)),
    );
  }
}
