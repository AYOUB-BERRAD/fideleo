import { randomUUID } from 'node:crypto';
import { createStaffMembership, createStaffUser, createTenant } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresStaffTenantOnboardingRepository } from './staff-access';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid22-db-${randomUUID().slice(0, 8)}`;
const tenantTables = ['tenant', 'audit_event', 'store', 'staff_membership', 'staff_store_scope'];
const hours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

describe('PostgreSQL tenant isolation', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const onboardingRepository = new PostgresStaffTenantOnboardingRepository(runtimePool);
  let tenantA: string;
  let tenantB: string;
  let membershipA: string;
  let membershipB: string;
  let storeA: string;
  let storeB: string;
  let staffSubjectA: string;

  async function bootstrapTenant(suffix: 'a' | 'b') {
    const now = new Date();
    const tenant = createTenant({
      id: randomUUID(),
      name: `Tenant isolation ${suffix.toUpperCase()}`,
      slug: `${testPrefix}-${suffix}`,
      locale: 'fr-FR',
      brandConfiguration: { primaryColor: suffix === 'a' ? '#123ABC' : '#654321' },
      now,
    });
    const user = createStaffUser({
      id: randomUUID(),
      provider: 'workos',
      subject: `${testPrefix}-owner-${suffix}`,
      displayName: `Tenant owner ${suffix.toUpperCase()}`,
      now,
    });
    const membership = createStaffMembership({
      id: randomUUID(),
      tenantId: tenant.id,
      staffUserId: user.id,
      role: 'OWNER',
      allStores: true,
      now,
    });
    await onboardingRepository.transaction(tenant.id, async (transaction) => {
      const persistedUser = await transaction.ensureStaffUser(user);
      expect(persistedUser.id).toBe(user.id);
      await transaction.insertTenant(tenant);
      await transaction.insertStaffMembership(membership);
      await transaction.appendAuditEvent({
        id: randomUUID(),
        tenantId: tenant.id,
        actorRef: `staff-membership:${membership.id}`,
        action: 'tenant.created',
        resourceType: 'tenant',
        resourceId: tenant.id,
        outcome: 'success',
        requestId: randomUUID(),
        occurredAt: now,
        details: { status: tenant.status },
      });
    });
    return { tenant, membership, user };
  }

  async function cleanup(): Promise<void> {
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM staff_store_scope WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM store WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM staff_membership WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  beforeAll(async () => {
    await cleanup();
    staffSubjectA = `${testPrefix}-owner-a`;
    const [resultA, resultB] = await Promise.all([bootstrapTenant('a'), bootstrapTenant('b')]);
    tenantA = resultA.tenant.id;
    tenantB = resultB.tenant.id;
    membershipA = resultA.membership.id;
    membershipB = resultB.membership.id;
    storeA = randomUUID();
    storeB = randomUUID();
    const now = new Date();

    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      await client.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, brand_config,
           version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, 'Tenant A store', 'tenant-a', 'Africa/Nouakchott',
           'ACTIVE', $3, NULL, 1, $4, $4, NULL)`,
        [storeA, tenantA, hours, now],
      );
      await client.query(
        `INSERT INTO staff_store_scope (
           id, tenant_id, staff_membership_id, store_id, created_at
         ) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantA, membershipA, storeA, now],
      );
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      await client.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, brand_config,
           version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, 'Tenant B store', 'tenant-b', 'Africa/Nouakchott',
           'ACTIVE', $3, NULL, 1, $4, $4, NULL)`,
        [storeB, tenantB, hours, now],
      );
      await client.query(
        `INSERT INTO staff_store_scope (
           id, tenant_id, staff_membership_id, store_id, created_at
         ) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantB, membershipB, storeB, now],
      );
    });
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('exposes no tenant-owned rows or mutations without an explicit context', async () => {
    for (const table of tenantTables) {
      const result = await runtimePool.query<{ count: string }>(`SELECT count(*) FROM ${table}`);
      expect(result.rows[0]?.count, table).toBe('0');
    }

    await expect(
      runtimePool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, 'No context', $2, 'ACTIVE', 'fr-FR', $3, now(), now(), NULL)`,
        [randomUUID(), `${testPrefix}-no-context`, { primaryColor: '#123ABC' }],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtimePool.query('UPDATE store SET name = $1 WHERE id = $2', ['Invisible', storeA]),
    ).resolves.toMatchObject({ rowCount: 0 });
    await expect(
      runtimePool.query('DELETE FROM staff_store_scope WHERE store_id = $1', [storeA]),
    ).resolves.toMatchObject({ rowCount: 0 });

    const globalIdentity = await runtimePool.query<{ subject: string }>(
      'SELECT subject FROM staff_user WHERE subject = $1',
      [staffSubjectA],
    );
    expect(globalIdentity.rows).toEqual([{ subject: staffSubjectA }]);
  });

  it('isolates tenant A from tenant B for reads and writes', async () => {
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const visibleTenants = await client.query<{ id: string }>('SELECT id FROM tenant');
      const visibleStores = await client.query<{ id: string }>('SELECT id FROM store');
      const visibleMemberships = await client.query<{ id: string }>(
        'SELECT id FROM staff_membership',
      );
      expect(visibleTenants.rows).toEqual([{ id: tenantA }]);
      expect(visibleStores.rows).toEqual([{ id: storeA }]);
      expect(visibleMemberships.rows).toEqual([{ id: membershipA }]);

      const crossTenantUpdate = await client.query(
        'UPDATE store SET name = $1 WHERE tenant_id = $2 AND id = $3',
        ['Cross-tenant update', tenantB, storeB],
      );
      expect(crossTenantUpdate.rowCount).toBe(0);
      await expect(
        client.query(
          `INSERT INTO store (
             id, tenant_id, name, code, timezone, status, hours, brand_config,
             version, created_at, updated_at, suspended_at
           ) VALUES ($1, $2, 'Cross tenant', 'cross-tenant', 'Africa/Nouakchott',
             'ACTIVE', $3, NULL, 1, now(), now(), NULL)`,
          [randomUUID(), tenantB, hours],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('rejects cross-tenant composite references', async () => {
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `INSERT INTO staff_store_scope (
             id, tenant_id, staff_membership_id, store_id, created_at
           ) VALUES ($1, $2, $3, $4, now())`,
          [randomUUID(), tenantA, membershipA, storeB],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'staff_store_scope_store_fkey' });

    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `INSERT INTO audit_event (
             id, tenant_id, actor_ref, action, resource_type, resource_id,
             outcome, request_id, occurred_at, details
           ) VALUES ($1, $2, $3, 'store.updated', 'store', $4,
             'success', $5, now(), '{}'::jsonb)`,
          [randomUUID(), tenantA, `staff-membership:${membershipA}`, storeB, randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'audit_event_store_resource_fkey' });
  });

  it('clears context after commit, rollback, and pooled connection reuse', async () => {
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const result = await client.query<{ id: string }>('SELECT id FROM tenant');
      expect(result.rows).toEqual([{ id: tenantA }]);
    });
    await expect(runtimePool.query('SELECT id FROM tenant')).resolves.toMatchObject({ rows: [] });

    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        const result = await client.query<{ id: string }>('SELECT id FROM tenant');
        expect(result.rows).toEqual([{ id: tenantA }]);
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');
    const afterRollback = await runtimePool.query<{ tenant_id: string | null }>(
      "SELECT NULLIF(current_setting('app.tenant_id', true), '') AS tenant_id",
    );
    expect(afterRollback.rows).toEqual([{ tenant_id: null }]);
    await expect(runtimePool.query('SELECT id FROM tenant')).resolves.toMatchObject({ rows: [] });

    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      const result = await client.query<{ id: string }>('SELECT id FROM tenant');
      expect(result.rows).toEqual([{ id: tenantB }]);
    });
    await withTenantTransaction(runtimePool, 'invalid-tenant-context', async (client) => {
      const result = await client.query('SELECT id FROM tenant');
      expect(result.rows).toEqual([]);
    });
  });

  it('forces RLS on every tenant-owned table and keeps the runtime role constrained', async () => {
    const relations = await ownerPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname = ANY($1::text[])
       ORDER BY relname`,
      [tenantTables],
    );
    expect(relations.rows).toHaveLength(tenantTables.length);
    expect(relations.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);

    const policies = await ownerPool.query<{ tablename: string; policyname: string }>(
      `SELECT tablename, policyname FROM pg_policies
       WHERE tablename = ANY($1::text[])
       ORDER BY tablename`,
      [tenantTables],
    );
    expect(policies.rows).toHaveLength(tenantTables.length);
    expect(policies.rows.map(({ tablename }) => tablename).sort()).toEqual(
      [...tenantTables].sort(),
    );

    const role = await ownerPool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      owns_tenant_tables: boolean;
    }>(
      `SELECT role.rolsuper, role.rolbypassrls,
         EXISTS (
           SELECT 1 FROM pg_class relation
           WHERE relation.relname = ANY($1::text[]) AND relation.relowner = role.oid
         ) AS owns_tenant_tables
       FROM pg_roles role WHERE role.rolname = 'fideleo_app'`,
      [tenantTables],
    );
    expect(role.rows).toEqual([
      { rolsuper: false, rolbypassrls: false, owns_tenant_tables: false },
    ]);
  });
});
