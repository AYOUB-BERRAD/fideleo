import { randomUUID } from 'node:crypto';
import { CreateTenant, SuspendTenant } from '@fideleo/application';
import { assertTenantOperational } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresTenantRepository } from '@fideleo/database';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid19-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL tenant onboarding', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresTenantRepository(runtimePool);
  const dependencies = { repository, newId: randomUUID, now: () => new Date() };
  const createTenant = new CreateTenant(dependencies);
  const suspendTenant = new SuspendTenant(dependencies);

  beforeAll(async () => {
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
  });

  afterAll(async () => {
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('creates, reads, and audits a tenant transactionally', async () => {
    const requestId = randomUUID();
    const created = await createTenant.execute(
      {
        name: 'Tenant nominal',
        slug: `${testPrefix}-nominal`,
        locale: 'fr-FR',
        brandConfiguration: {
          primaryColor: '#123ABC',
          secondaryColor: '#654321',
          logoUrl: 'https://cdn.example.test/logo.png',
        },
      },
      { requestId, actorRef: 'system:integration-test' },
    );

    await expect(repository.findTenantById(created.id)).resolves.toEqual(created);
    const audit = await ownerPool.query<{ action: string; request_id: string; actor_ref: string }>(
      'SELECT action, request_id, actor_ref FROM audit_event WHERE tenant_id = $1',
      [created.id],
    );
    expect(audit.rows).toEqual([
      { action: 'tenant.created', request_id: requestId, actor_ref: 'system:integration-test' },
    ]);
  });

  it('lets the PostgreSQL uniqueness constraint admit only one concurrent normalized slug', async () => {
    const create = (slug: string) =>
      createTenant.execute(
        {
          name: 'Concurrent tenant',
          slug,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#ABCDEF' },
        },
        { requestId: randomUUID(), actorRef: 'system:integration-test' },
      );

    const results = await Promise.allSettled([
      create(`${testPrefix} Concurrent`),
      create(`${testPrefix}-concurrent`),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(({ status }) => status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'TENANT_SLUG_CONFLICT' }),
    });

    const tenants = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM tenant WHERE slug = $1',
      [`${testPrefix}-concurrent`],
    );
    const audits = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM audit_event
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug = $1) AND action = 'tenant.created'`,
      [`${testPrefix}-concurrent`],
    );
    expect(tenants.rows[0]?.count).toBe('1');
    expect(audits.rows[0]?.count).toBe('1');
  });

  it('suspends and audits only the selected tenant', async () => {
    const createScopedTenant = (suffix: 'a' | 'b') =>
      createTenant.execute(
        {
          name: `Tenant ${suffix.toUpperCase()}`,
          slug: `${testPrefix}-${suffix}`,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#012345' },
        },
        { requestId: randomUUID(), actorRef: 'system:integration-test' },
      );
    const [tenantA, tenantB] = await Promise.all([
      createScopedTenant('a'),
      createScopedTenant('b'),
    ]);

    const suspended = await suspendTenant.execute(tenantA.id, {
      requestId: randomUUID(),
      actorRef: 'system:integration-test',
    });
    const unchanged = await repository.findTenantById(tenantB.id);

    expect(suspended.status).toBe('SUSPENDED');
    expect(() => assertTenantOperational(suspended)).toThrow('Tenant is not operational');
    expect(unchanged?.status).toBe('ACTIVE');
    expect(() => assertTenantOperational(unchanged!)).not.toThrow();

    const suspensionAudits = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM audit_event WHERE tenant_id = $1 AND action = 'tenant.suspended'`,
      [tenantA.id],
    );
    const tenantBAudits = await ownerPool.query<{ action: string }>(
      `SELECT action FROM audit_event WHERE tenant_id = $1 ORDER BY occurred_at`,
      [tenantB.id],
    );
    expect(suspensionAudits.rows[0]?.count).toBe('1');
    expect(tenantBAudits.rows).toEqual([{ action: 'tenant.created' }]);
  });

  it('prevents the runtime role from mutating audit history', async () => {
    await expect(runtimePool.query(`UPDATE audit_event SET outcome = 'success'`)).rejects.toThrow(
      /permission denied/u,
    );
    await expect(runtimePool.query('DELETE FROM audit_event')).rejects.toThrow(
      /permission denied/u,
    );
  });
});
