import {
  reconstituteStore,
  StoreError,
  type AuditEvent,
  type BrandConfiguration,
  type Store,
  type StoreRepository,
  type StoreStatus,
  type StoreTransaction,
  type WeeklyHours,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './tenant-context';
import { toTenant, type TenantRow } from './tenants';

interface StoreRow {
  id: string;
  tenant_id: string;
  name: string;
  code: string;
  timezone: string;
  status: StoreStatus;
  hours: WeeklyHours;
  brand_config: BrandConfiguration | null;
  google_review_url: string | null;
  version: string;
  created_at: Date;
  updated_at: Date;
  suspended_at: Date | null;
}

function toStore(row: StoreRow): Store {
  return reconstituteStore({
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    code: row.code,
    timezone: row.timezone,
    status: row.status,
    hours: row.hours,
    brandOverride: row.brand_config,
    googleReviewUrl: row.google_review_url,
    version: BigInt(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    suspendedAt: row.suspended_at,
  });
}

function isStoreCodeConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'store_tenant_code_key'
  );
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

class PostgresStoreTransaction implements StoreTransaction {
  constructor(private readonly client: PoolClient) {}

  async findTenantById(id: string, lock = false) {
    const result = await this.client.query<TenantRow>(
      `SELECT id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       FROM tenant WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return result.rows[0] ? toTenant(result.rows[0]) : null;
  }

  async insertStore(store: Store): Promise<void> {
    try {
      await this.client.query(
        `INSERT INTO store (
          id, tenant_id, name, code, timezone, status, hours, brand_config,
          version, created_at, updated_at, suspended_at, google_review_url
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          store.id,
          store.tenantId,
          store.name,
          store.code,
          store.timezone,
          store.status,
          store.hours,
          store.brandOverride,
          store.version.toString(),
          store.createdAt,
          store.updatedAt,
          store.suspendedAt,
          store.googleReviewUrl,
        ],
      );
    } catch (error) {
      if (isStoreCodeConflict(error)) {
        throw new StoreError(
          'STORE_CODE_CONFLICT',
          'Store code is already in use for this tenant.',
        );
      }
      throw error;
    }
  }

  async findStoreById(tenantId: string, storeId: string, lock = false): Promise<Store | null> {
    const result = await this.client.query<StoreRow>(
      `SELECT id, tenant_id, name, code, timezone, status, hours, brand_config,
              google_review_url, version, created_at, updated_at, suspended_at
       FROM store
       WHERE tenant_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [tenantId, storeId],
    );
    return result.rows[0] ? toStore(result.rows[0]) : null;
  }

  async updateStore(store: Store, expectedVersion: bigint): Promise<void> {
    let rowCount: number | null;
    try {
      const result = await this.client.query(
        `UPDATE store
       SET name = $3, timezone = $4, status = $5, hours = $6, brand_config = $7,
           version = $8, updated_at = $9, suspended_at = $10, google_review_url = $12
       WHERE tenant_id = $1 AND id = $2 AND version = $11`,
        [
          store.tenantId,
          store.id,
          store.name,
          store.timezone,
          store.status,
          store.hours,
          store.brandOverride,
          store.version.toString(),
          store.updatedAt,
          store.suspendedAt,
          expectedVersion.toString(),
          store.googleReviewUrl,
        ],
      );
      rowCount = result.rowCount;
    } catch (error) {
      if (postgresErrorCode(error) === 'P7408')
        throw new StoreError(
          'ONBOARDING_PUBLICATION_IN_PROGRESS',
          'Onboarding publication is in progress.',
        );
      throw error;
    }
    if (rowCount !== 1) {
      throw new StoreError('STORE_VERSION_CONFLICT', 'Store version does not match If-Match.');
    }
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

export class PostgresStoreRepository implements StoreRepository {
  constructor(private readonly pool: Pool) {}

  transaction<T>(
    tenantId: string,
    operation: (transaction: StoreTransaction) => Promise<T>,
  ): Promise<T> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      operation(new PostgresStoreTransaction(client)),
    );
  }
}
