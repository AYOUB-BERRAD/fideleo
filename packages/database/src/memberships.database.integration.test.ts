import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresMembershipRepository } from './memberships';
import {
  withCustomerTenantTransaction,
  withCustomerTransaction,
  withTenantTransaction,
} from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid24-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL consented Memberships', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresMembershipRepository(runtimePool);
  const concurrentRepository = new PostgresMembershipRepository(concurrencyPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantSuspended = randomUUID();
  const customerX = randomUUID();
  const customerY = randomUUID();
  let tick = Date.parse('2026-09-15T10:00:00.000Z');

  const now = () => new Date(++tick);
  const join = (tenantId: string, customerId: string) =>
    repository.join({ id: randomUUID(), tenantId, customerId, now: now() });

  async function cleanup(): Promise<void> {
    await ownerPool.query(
      `DELETE FROM membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)
          OR customer_id IN (SELECT id FROM customer WHERE subject LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  beforeAll(async () => {
    await cleanup();
    const createdAt = new Date('2026-09-15T09:00:00.000Z');
    for (const [id, suffix, status] of [
      [tenantA, 'tenant-a', 'ACTIVE'],
      [tenantB, 'tenant-b', 'ACTIVE'],
      [tenantSuspended, 'tenant-suspended', 'SUSPENDED'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, $4, 'fr-FR', $5, $6, $6, $7)`,
        [
          id,
          `FID-24 ${suffix}`,
          `${testPrefix}-${suffix}`,
          status,
          { primaryColor: '#123ABC' },
          createdAt,
          status === 'SUSPENDED' ? createdAt : null,
        ],
      );
    }
    for (const [id, suffix] of [
      [customerX, 'customer-x'],
      [customerY, 'customer-y'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [id, `${testPrefix}-${suffix}`, `${suffix}@example.test`, createdAt],
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('collapses 12 real concurrent joins into one row and one Membership id', async () => {
    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        concurrentRepository.join({
          id: randomUUID(),
          tenantId: tenantA,
          customerId: customerX,
          now: now(),
        }),
      ),
    );
    expect(responses.every(Boolean)).toBe(true);
    expect(new Set(responses.map((membership) => membership?.id))).toHaveLength(1);
    const rows = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM membership WHERE tenant_id = $1 AND customer_id = $2',
      [tenantA, customerX],
    );
    expect(rows.rows[0]?.count).toBe('1');
  });

  it('keeps tenants and Customers as independent uniqueness dimensions', async () => {
    const [xInA, xInB, yInA] = await Promise.all([
      join(tenantA, customerX),
      join(tenantB, customerX),
      join(tenantA, customerY),
    ]);
    expect(new Set([xInA?.id, xInB?.id])).toHaveLength(2);
    expect(new Set([xInA?.id, yInA?.id])).toHaveLength(2);
  });

  it('returns ACTIVE unchanged and preserves SUSPENDED against repeated join', async () => {
    const active = await join(tenantA, customerX);
    const activeRetry = await join(tenantA, customerX);
    expect(activeRetry).toEqual(active);

    const suspended = await repository.suspendForTenant(tenantA, active!.id, now());
    const attemptedJoin = await join(tenantA, customerX);
    expect(attemptedJoin).toEqual(suspended);
    expect(attemptedJoin?.status).toBe('SUSPENDED');
  });

  it('closes then explicitly rejoins the same row and Membership id', async () => {
    const initial = await join(tenantB, customerY);
    const closed = await repository.closeForCustomer(customerY, initial!.id, now());
    const rejoined = await join(tenantB, customerY);
    expect(closed?.status).toBe('CLOSED');
    expect(rejoined).toMatchObject({
      id: initial!.id,
      status: 'ACTIVE',
      closedAt: closed!.closedAt,
    });
    expect(rejoined?.reactivatedAt).not.toBeNull();
  });

  it('does not join an absent or non-operational tenant', async () => {
    await expect(join(randomUUID(), customerX)).resolves.toBeNull();
    await expect(join(tenantSuspended, customerX)).resolves.toBeNull();
  });

  it('applies explicit tenant and Customer RLS policies', async () => {
    const withoutContext = await runtimePool.query('SELECT id FROM membership');
    expect(withoutContext.rows).toEqual([]);
    expect((await runtimePool.query("UPDATE membership SET status = 'CLOSED'")).rowCount).toBe(0);

    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const rows = await client.query<{ tenant_id: string }>('SELECT tenant_id FROM membership');
      expect(new Set(rows.rows.map(({ tenant_id }) => tenant_id))).toEqual(new Set([tenantA]));
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      const rows = await client.query<{ tenant_id: string }>('SELECT tenant_id FROM membership');
      expect(new Set(rows.rows.map(({ tenant_id }) => tenant_id))).toEqual(new Set([tenantB]));
    });
    await withCustomerTransaction(runtimePool, customerX, async (client) => {
      const rows = await client.query<{ customer_id: string }>(
        'SELECT customer_id FROM membership',
      );
      expect(new Set(rows.rows.map(({ customer_id }) => customer_id))).toEqual(
        new Set([customerX]),
      );
    });
    await withCustomerTransaction(runtimePool, customerY, async (client) => {
      const rows = await client.query<{ customer_id: string }>(
        'SELECT customer_id FROM membership',
      );
      expect(new Set(rows.rows.map(({ customer_id }) => customer_id))).toEqual(
        new Set([customerY]),
      );
    });
  });

  it('does not grant tenant-wide access when Customer and tenant contexts coexist', async () => {
    await Promise.all([
      join(tenantA, customerX),
      join(tenantA, customerY),
      join(tenantB, customerX),
    ]);

    await withCustomerTenantTransaction(runtimePool, customerX, tenantA, async (client) => {
      const visible = await client.query<{ customer_id: string; tenant_id: string }>(
        'SELECT tenant_id, customer_id FROM membership ORDER BY tenant_id, customer_id',
      );
      expect(visible.rows.every(({ customer_id }) => customer_id === customerX)).toBe(true);
      expect(new Set(visible.rows.map(({ tenant_id }) => tenant_id))).toEqual(
        new Set([tenantA, tenantB]),
      );

      const attemptedHorizontalUpdate = await client.query(
        `UPDATE membership
         SET status = 'SUSPENDED', updated_at = $1, suspended_at = $1
         WHERE customer_id = $2`,
        [now(), customerY],
      );
      expect(attemptedHorizontalUpdate.rowCount).toBe(0);
    });

    const customerYInTenantA = await ownerPool.query<{ status: string }>(
      'SELECT status FROM membership WHERE tenant_id = $1 AND customer_id = $2',
      [tenantA, customerY],
    );
    expect(customerYInTenantA.rows).toEqual([{ status: 'ACTIVE' }]);

    await withCustomerTransaction(runtimePool, customerX, async (client) => {
      const visible = await client.query<{ customer_id: string; tenant_id: string }>(
        'SELECT tenant_id, customer_id FROM membership',
      );
      expect(visible.rows.every(({ customer_id }) => customer_id === customerX)).toBe(true);
      expect(new Set(visible.rows.map(({ tenant_id }) => tenant_id))).toEqual(
        new Set([tenantA, tenantB]),
      );
    });

    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const visible = await client.query<{ customer_id: string; tenant_id: string }>(
        'SELECT tenant_id, customer_id FROM membership',
      );
      expect(visible.rows.every(({ tenant_id }) => tenant_id === tenantA)).toBe(true);
      expect(new Set(visible.rows.map(({ customer_id }) => customer_id))).toEqual(
        new Set([customerX, customerY]),
      );
    });

    await expect(join(tenantA, customerX)).resolves.toMatchObject({
      customerId: customerX,
      tenantId: tenantA,
    });
  });

  it('does not leak tenant or Customer context through a max-one pool or rollback', async () => {
    await withTenantTransaction(runtimePool, tenantA, (client) =>
      client.query('SELECT id FROM membership'),
    );
    expect((await runtimePool.query('SELECT id FROM membership')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantB, (client) =>
      client.query('SELECT id FROM membership'),
    );
    expect((await runtimePool.query('SELECT id FROM membership')).rows).toEqual([]);

    await withCustomerTransaction(runtimePool, customerX, (client) =>
      client.query('SELECT id FROM membership'),
    );
    expect((await runtimePool.query('SELECT id FROM membership')).rows).toEqual([]);
    await withCustomerTransaction(runtimePool, customerY, (client) =>
      client.query('SELECT id FROM membership'),
    );
    expect((await runtimePool.query('SELECT id FROM membership')).rows).toEqual([]);

    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.customer_id', $1, true)", [customerX]);
      expect((await client.query('SELECT id FROM membership')).rowCount).toBeGreaterThan(0);
      await client.query('ROLLBACK');
      expect((await client.query('SELECT id FROM membership')).rows).toEqual([]);
    } finally {
      client.release();
    }
  });

  it('rejects horizontal inserts and false contexts', async () => {
    await expect(
      runtimePool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', now(), now(), NULL, NULL, NULL)`,
        [randomUUID(), tenantA, customerX],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await withCustomerTransaction(runtimePool, randomUUID(), async (client) => {
      expect((await client.query('SELECT id FROM membership')).rows).toEqual([]);
    });
    await withTenantTransaction(runtimePool, randomUUID(), async (client) => {
      expect((await client.query('SELECT id FROM membership')).rows).toEqual([]);
    });
    await expect(
      withCustomerTenantTransaction(runtimePool, customerX, tenantA, (client) =>
        client.query(
          `INSERT INTO membership (
             id, tenant_id, customer_id, status, created_at, updated_at,
             suspended_at, closed_at, reactivated_at
           ) VALUES ($1, $2, $3, 'ACTIVE', now(), now(), NULL, NULL, NULL)`,
          [randomUUID(), tenantA, customerY],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    const customerYMembership = await ownerPool.query<{ id: string }>(
      'SELECT id FROM membership WHERE tenant_id = $1 AND customer_id = $2',
      [tenantA, customerY],
    );
    await expect(
      repository.closeForCustomer(customerX, customerYMembership.rows[0]!.id, now()),
    ).resolves.toBeNull();

    await expect(
      withCustomerTenantTransaction(runtimePool, customerX, tenantA, (client) =>
        client.query('UPDATE membership SET tenant_id = $1 WHERE customer_id = $2', [
          tenantB,
          customerX,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps global Customer access separate and runtime privileges minimal', async () => {
    const globalCustomer = await runtimePool.query<{ id: string }>(
      'SELECT id FROM customer WHERE id = $1',
      [customerX],
    );
    expect(globalCustomer.rows).toEqual([{ id: customerX }]);
    expect((await runtimePool.query('SELECT id FROM tenant')).rows).toEqual([]);
    expect((await runtimePool.query('SELECT id FROM store')).rows).toEqual([]);
    expect((await runtimePool.query('SELECT id FROM staff_membership')).rows).toEqual([]);

    const privileges = await ownerPool.query<{
      canDelete: boolean;
      canTruncate: boolean;
      canUpdateCustomer: boolean;
      canUpdateStatus: boolean;
      relforcerowsecurity: boolean;
      relrowsecurity: boolean;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(`SELECT
      has_table_privilege('fideleo_app', 'membership', 'DELETE') AS "canDelete",
      has_table_privilege('fideleo_app', 'membership', 'TRUNCATE') AS "canTruncate",
      has_column_privilege('fideleo_app', 'membership', 'customer_id', 'UPDATE') AS "canUpdateCustomer",
      has_column_privilege('fideleo_app', 'membership', 'status', 'UPDATE') AS "canUpdateStatus",
      relrowsecurity,
      relforcerowsecurity,
      rolbypassrls,
      rolsuper
    FROM pg_class CROSS JOIN pg_roles
    WHERE pg_class.oid = 'membership'::regclass AND pg_roles.rolname = 'fideleo_app'`);
    expect(privileges.rows[0]).toEqual({
      canDelete: false,
      canTruncate: false,
      canUpdateCustomer: false,
      canUpdateStatus: true,
      relforcerowsecurity: true,
      relrowsecurity: true,
      rolbypassrls: false,
      rolsuper: false,
    });

    const policies = await ownerPool.query<{
      cmd: string;
      policyname: string;
      qual: string | null;
      with_check: string | null;
    }>(`SELECT policyname, cmd, qual, with_check
       FROM pg_policies
       WHERE schemaname = current_schema() AND tablename = 'membership'
       ORDER BY policyname`);
    expect(policies.rows.map(({ policyname, cmd }) => [policyname, cmd])).toEqual([
      ['membership_customer_insert_policy', 'INSERT'],
      ['membership_customer_select_policy', 'SELECT'],
      ['membership_customer_update_policy', 'UPDATE'],
      ['membership_tenant_select_policy', 'SELECT'],
      ['membership_tenant_update_policy', 'UPDATE'],
    ]);
    const existingPolicies = await ownerPool.query<{ expression: string }>(
      `SELECT COALESCE(qual, '') || COALESCE(with_check, '') AS expression
       FROM pg_policies
       WHERE schemaname = current_schema()
         AND tablename IN ('tenant', 'audit_event', 'store', 'staff_membership', 'staff_store_scope')`,
    );
    expect(existingPolicies.rows.every(({ expression }) => !expression.includes('customer'))).toBe(
      true,
    );
  });
});
