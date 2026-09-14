import { randomUUID } from 'node:crypto';
import {
  CreateStore,
  CreateTenant,
  GetStore,
  SuspendTenant,
  UpdateStore,
} from '@fideleo/application';
import {
  PostgresStoreRepository,
  PostgresTenantRepository,
  withTenantTransaction,
} from '@fideleo/database';
import { assertStoreOperational, type WeeklyHours } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid20-db-${randomUUID().slice(0, 8)}`;
const hours: WeeklyHours = {
  monday: [{ opensAt: '08:30', closesAt: '17:30' }],
  tuesday: [{ opensAt: '08:30', closesAt: '17:30' }],
  wednesday: [{ opensAt: '08:30', closesAt: '17:30' }],
  thursday: [{ opensAt: '08:30', closesAt: '17:30' }],
  friday: [{ opensAt: '08:30', closesAt: '12:30' }],
  saturday: [],
  sunday: [],
};

describe('PostgreSQL store management', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const tenantRepository = new PostgresTenantRepository(runtimePool);
  const storeRepository = new PostgresStoreRepository(runtimePool);
  const dependencies = { repository: storeRepository, newId: randomUUID, now: () => new Date() };
  const createStore = new CreateStore(dependencies);
  const getStore = new GetStore(dependencies);
  const updateStore = new UpdateStore(dependencies);
  const createTenant = new CreateTenant({
    repository: tenantRepository,
    newId: randomUUID,
    now: () => new Date(),
  });
  const suspendTenant = new SuspendTenant({
    repository: tenantRepository,
    newId: randomUUID,
    now: () => new Date(),
  });

  const context = () => ({ requestId: randomUUID(), actorRef: 'system:integration-test' });
  const tenant = (suffix: string, color = '#123ABC') =>
    createTenant.execute(
      {
        name: `Tenant ${suffix}`,
        slug: `${testPrefix}-${suffix}`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: color },
      },
      context(),
    );
  const create = (
    tenantId: string,
    code: string,
    brandConfiguration: { primaryColor: string } | null = null,
  ) =>
    createStore.execute(
      {
        tenantId,
        name: `Store ${code}`,
        code,
        timezone: 'Africa/Nouakchott',
        hours,
        brandConfiguration,
      },
      context(),
    );

  beforeAll(async () => {
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM store WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
  });

  afterAll(async () => {
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM store WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('creates, reads, inherits tenant brand, and audits a store', async () => {
    const owner = await tenant('nominal');
    const created = await create(owner.id, ' Centre Ville ');
    const read = await getStore.execute(owner.id, created.store.id);

    expect(read).toMatchObject({
      store: { tenantId: owner.id, code: 'centre-ville', status: 'ACTIVE', version: 1n },
      brandConfiguration: { primaryColor: '#123ABC' },
      brandSource: 'TENANT',
    });
    const audit = await ownerPool.query<{ action: string; resource_id: string }>(
      `SELECT action, resource_id FROM audit_event
       WHERE tenant_id = $1 AND resource_type = 'store' ORDER BY occurred_at, id`,
      [owner.id],
    );
    expect(audit.rows).toEqual([{ action: 'store.created', resource_id: created.store.id }]);

    await expect(
      withTenantTransaction(runtimePool, owner.id, (client) =>
        client.query('UPDATE store SET hours = $2 WHERE tenant_id = $1 AND id = $3', [
          owner.id,
          { ...hours, monday: [{ opensAt: '18:00', closesAt: '09:00' }] },
          created.store.id,
        ]),
      ),
    ).rejects.toMatchObject({ constraint: 'store_hours_check' });
    await expect(
      withTenantTransaction(runtimePool, owner.id, (client) =>
        client.query('UPDATE store SET code = $2 WHERE tenant_id = $1 AND id = $3', [
          owner.id,
          'forbidden-change',
          created.store.id,
        ]),
      ),
    ).rejects.toThrow(/permission denied/u);
  });

  it('lets the database admit one concurrent code per tenant but the same code in another tenant', async () => {
    const [tenantA, tenantB] = await Promise.all([tenant('unique-a'), tenant('unique-b')]);
    const results = await Promise.allSettled([
      create(tenantA.id, 'Main Store'),
      create(tenantA.id, 'main-store'),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'STORE_CODE_CONFLICT' }),
    });
    await expect(create(tenantB.id, 'main-store')).resolves.toMatchObject({
      store: { tenantId: tenantB.id, code: 'main-store' },
    });

    const count = await ownerPool.query<{ tenant_id: string; count: string }>(
      `SELECT tenant_id, count(*) FROM store
       WHERE tenant_id IN ($1, $2) AND code = 'main-store' GROUP BY tenant_id ORDER BY tenant_id`,
      [tenantA.id, tenantB.id],
    );
    expect(count.rows).toHaveLength(2);
    expect(count.rows.every((row) => row.count === '1')).toBe(true);
  });

  it('rejects cross-tenant references and isolates status changes', async () => {
    const [tenantA, tenantB] = await Promise.all([tenant('scope-a'), tenant('scope-b')]);
    const [storeA, storeB] = await Promise.all([
      create(tenantA.id, 'scope-a'),
      create(tenantB.id, 'scope-b'),
    ]);

    await expect(getStore.execute(tenantB.id, storeA.store.id)).rejects.toMatchObject({
      code: 'STORE_NOT_FOUND',
    });
    await expect(
      updateStore.execute(
        {
          tenantId: tenantB.id,
          storeId: storeA.store.id,
          expectedVersion: 1n,
          name: 'Cross-tenant write',
        },
        context(),
      ),
    ).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });

    const suspended = await updateStore.execute(
      {
        tenantId: tenantA.id,
        storeId: storeA.store.id,
        expectedVersion: 1n,
        status: 'SUSPENDED',
      },
      context(),
    );
    expect(() => assertStoreOperational(suspended.store)).toThrow('Store is not operational');
    await expect(getStore.execute(tenantB.id, storeB.store.id)).resolves.toMatchObject({
      store: { status: 'ACTIVE', version: 1n },
    });

    const audit = await ownerPool.query<{ action: string; details: { status: string } }>(
      `SELECT action, details FROM audit_event
       WHERE tenant_id = $1 AND resource_id = $2 ORDER BY occurred_at, id`,
      [tenantA.id, storeA.store.id],
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows[1]).toMatchObject({
      action: 'store.updated',
      details: { status: 'SUSPENDED' },
    });
  });

  it('refuses mutations for a suspended tenant without affecting another tenant', async () => {
    const [tenantA, tenantB] = await Promise.all([tenant('suspended-a'), tenant('suspended-b')]);
    await suspendTenant.execute(tenantA.id, context());

    await expect(create(tenantA.id, 'blocked')).rejects.toMatchObject({
      code: 'TENANT_NOT_OPERATIONAL',
    });
    await expect(create(tenantB.id, 'allowed')).resolves.toMatchObject({
      store: { tenantId: tenantB.id, status: 'ACTIVE' },
    });
  });
});
