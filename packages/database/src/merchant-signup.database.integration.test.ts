import { randomUUID } from 'node:crypto';
import {
  createStaffMembership,
  createStaffUser,
  createTenant,
  createTenantBusinessProfile,
} from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresMerchantSignupRepository } from './merchant-signup';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid81-db-${randomUUID().slice(0, 8)}`;
const now = new Date('2026-12-15T12:00:00.000Z');

describe('PostgreSQL merchant signup (FID-81)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresMerchantSignupRepository(runtimePool);
  const subjects: string[] = [];

  async function cleanup(): Promise<void> {
    const tenants = `SELECT id FROM tenant WHERE slug LIKE $1`;
    for (const table of ['tenant_business_profile', 'audit_event', 'staff_membership', 'store'])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query(
      `DELETE FROM staff_user WHERE provider = 'workos' AND subject = ANY($1)`,
      [subjects],
    );
  }

  async function signUp(name: string, phone = '0612345678') {
    const tenantId = randomUUID();
    const subject = `${testPrefix}-${randomUUID()}`;
    subjects.push(subject);
    const { businessName, ...profile } = createTenantBusinessProfile({
      tenantId,
      businessName: name,
      activity: 'CAFE',
      city: 'Casablanca',
      district: 'Maârif',
      whatsappPhone: phone,
      now,
    });
    const tenant = createTenant({
      id: tenantId,
      name: businessName,
      slug: `${testPrefix}-${randomUUID().slice(0, 6)}`,
      locale: 'fr-MA',
      brandConfiguration: { primaryColor: '#00838F' },
      now,
    });
    await repository.transaction(tenantId, async (transaction) => {
      const user = await transaction.ensureStaffUser(
        createStaffUser({
          id: randomUUID(),
          provider: 'workos',
          subject,
          displayName: 'Youssef',
          now,
        }),
      );
      const membership = createStaffMembership({
        id: randomUUID(),
        tenantId,
        staffUserId: user.id,
        role: 'OWNER',
        allStores: true,
        now,
      });
      await transaction.insertTenant(tenant);
      await transaction.insertStaffMembership(membership);
      await transaction.insertBusinessProfile(profile);
      await transaction.appendAuditEvent({
        id: randomUUID(),
        tenantId,
        actorRef: `staff-membership:${membership.id}`,
        action: 'tenant.created',
        resourceType: 'tenant',
        resourceId: tenantId,
        outcome: 'success',
        requestId: randomUUID(),
        occurredAt: now,
        details: { source: 'merchant-signup' },
      });
    });
    return { tenantId, profile, subject };
  }

  beforeAll(cleanup);
  afterAll(async () => {
    await cleanup();
    await runtimePool.end();
    await ownerPool.end();
  });

  it('stores the profile with the tenant and keeps it tenant-scoped', async () => {
    const a = await signUp('Café Atlas');
    const b = await signUp('Barbier Riad');
    const own = await withTenantTransaction(runtimePool, a.tenantId, (client) =>
      client.query<{ tenant_id: string; whatsapp_phone: string; district: string }>(
        'SELECT tenant_id, whatsapp_phone, district FROM tenant_business_profile',
      ),
    );
    expect(own.rows).toEqual([
      { tenant_id: a.tenantId, whatsapp_phone: '+212612345678', district: 'Maârif' },
    ]);
    const crossWrite = withTenantTransaction(runtimePool, a.tenantId, (client) =>
      client.query(`UPDATE tenant_business_profile SET city = 'Rabat' WHERE tenant_id = $1`, [
        b.tenantId,
      ]),
    );
    await expect(crossWrite).resolves.toMatchObject({ rowCount: 0 });
  });

  it('lists a signup as pending for its Owner only, until a store exists', async () => {
    const a = await signUp('Boulangerie Atlas');
    const identity = { provider: 'workos', subject: a.subject, displayName: 'Youssef' };
    expect(await repository.listPending(identity)).toEqual([
      { tenantId: a.tenantId, tenantName: 'Boulangerie Atlas', createdAt: now },
    ]);
    expect(
      await repository.listPending({ ...identity, subject: `${testPrefix}-stranger` }),
    ).toEqual([]);
    await ownerPool.query(
      `INSERT INTO store (id, tenant_id, name, code, timezone, hours, status, created_at, updated_at)
       VALUES ($1, $2, 'Principal', 'principal', 'Africa/Casablanca', $4::jsonb, 'ACTIVE', $3, $3)`,
      [
        randomUUID(),
        a.tenantId,
        now,
        JSON.stringify(
          Object.fromEntries(
            ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(
              (day) => [day, []],
            ),
          ),
        ),
      ],
    );
    expect(await repository.listPending(identity)).toEqual([]);
  });

  it('rolls everything back when the profile violates the schema', async () => {
    const tenantId = randomUUID();
    const tenant = createTenant({
      id: tenantId,
      name: 'Rollback',
      slug: `${testPrefix}-rollback`,
      locale: 'fr-MA',
      brandConfiguration: { primaryColor: '#00838F' },
      now,
    });
    await expect(
      repository.transaction(tenantId, async (transaction) => {
        await transaction.insertTenant(tenant);
        await transaction.insertBusinessProfile({
          tenantId,
          activity: 'CAFE',
          city: 'Rabat',
          district: null,
          whatsappPhone: '+33612345678',
          createdAt: now,
          updatedAt: now,
        });
      }),
    ).rejects.toThrow();
    const left = await ownerPool.query('SELECT 1 FROM tenant WHERE id = $1', [tenantId]);
    expect(left.rowCount).toBe(0);
  });

  it('never lets the runtime role delete a profile', async () => {
    const a = await signUp('Pressing Atlas');
    await expect(
      withTenantTransaction(runtimePool, a.tenantId, (client) =>
        client.query('DELETE FROM tenant_business_profile WHERE tenant_id = $1', [a.tenantId]),
      ),
    ).rejects.toThrow(/permission denied/u);
  });
});
