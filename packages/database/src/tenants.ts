import {
  reconstituteTenant,
  TenantError,
  type AuditEvent,
  type BrandConfiguration,
  type Tenant,
  type TenantRepository,
  type TenantStatus,
  type TenantTransaction,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';

export interface TenantRow {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  locale: string;
  brand_config: BrandConfiguration;
  created_at: Date;
  updated_at: Date;
  suspended_at: Date | null;
}

export function toTenant(row: TenantRow): Tenant {
  return reconstituteTenant({
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    locale: row.locale,
    brandConfiguration: row.brand_config,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    suspendedAt: row.suspended_at,
  });
}

function isSlugConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'tenant_slug_key'
  );
}

export class PostgresTenantTransaction implements TenantTransaction {
  constructor(private readonly client: PoolClient) {}

  async insertTenant(tenant: Tenant): Promise<void> {
    try {
      await this.client.query(
        `INSERT INTO tenant (
          id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          tenant.id,
          tenant.name,
          tenant.slug,
          tenant.status,
          tenant.locale,
          tenant.brandConfiguration,
          tenant.createdAt,
          tenant.updatedAt,
          tenant.suspendedAt,
        ],
      );
    } catch (error) {
      if (isSlugConflict(error)) {
        throw new TenantError('TENANT_SLUG_CONFLICT', 'Tenant slug is already in use.');
      }
      throw error;
    }
  }

  async findTenantById(id: string, lock = false): Promise<Tenant | null> {
    const result = await this.client.query<TenantRow>(
      `SELECT id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       FROM tenant WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return result.rows[0] ? toTenant(result.rows[0]) : null;
  }

  async updateTenant(tenant: Tenant): Promise<void> {
    const result = await this.client.query(
      `UPDATE tenant
       SET status = $2, updated_at = $3, suspended_at = $4
       WHERE id = $1`,
      [tenant.id, tenant.status, tenant.updatedAt, tenant.suspendedAt],
    );
    if (result.rowCount !== 1) throw new TenantError('TENANT_NOT_FOUND', 'Tenant was not found.');
  }

  async appendAuditEvent(event: AuditEvent): Promise<void> {
    await this.client.query(
      `INSERT INTO audit_event (
        id, tenant_id, actor_ref, action, resource_type, resource_id,
        outcome, request_id, occurred_at, details
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        event.id,
        event.tenantId,
        event.actorRef,
        event.action,
        event.resourceType,
        event.resourceId,
        event.outcome,
        event.requestId,
        event.occurredAt,
        event.details,
      ],
    );
  }
}

export class PostgresTenantRepository implements TenantRepository {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(operation: (transaction: TenantTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(new PostgresTenantTransaction(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findTenantById(id: string): Promise<Tenant | null> {
    const client = await this.pool.connect();
    try {
      return await new PostgresTenantTransaction(client).findTenantById(id);
    } finally {
      client.release();
    }
  }
}
