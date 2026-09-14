import { randomUUID } from 'node:crypto';
import { AuthorizeStaffAccess, CreateTenantForStaff } from '@fideleo/application';
import {
  PostgresStaffAccessRepository,
  PostgresStaffTenantOnboardingRepository,
} from '@fideleo/database';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid21-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL staff access', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const onboard = new CreateTenantForStaff({
    repository: new PostgresStaffTenantOnboardingRepository(runtimePool),
    newId: randomUUID,
    now: () => new Date(),
  });
  const authorize = new AuthorizeStaffAccess(new PostgresStaffAccessRepository(runtimePool));

  beforeAll(async () => {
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
  });

  afterAll(async () => {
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
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('atomically creates a tenant, its WorkOS staff identity, owner membership, and audit', async () => {
    const identity = {
      provider: 'workos',
      subject: `${testPrefix}-owner`,
      displayName: 'Owner integration',
    };
    const requestId = randomUUID();
    const result = await onboard.execute(
      {
        name: 'Staff tenant',
        slug: `${testPrefix}-onboarding`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#123ABC' },
        identity,
      },
      requestId,
    );

    await expect(
      authorize.execute(identity, result.tenant.id, 'staff.manage'),
    ).resolves.toMatchObject({
      actorRef: `staff-membership:${result.ownerMembershipId}`,
      access: { membership: { role: 'OWNER', allStores: true, status: 'ACTIVE' } },
    });
    const audit = await ownerPool.query<{ actor_ref: string; request_id: string }>(
      'SELECT actor_ref, request_id FROM audit_event WHERE tenant_id = $1',
      [result.tenant.id],
    );
    expect(audit.rows).toEqual([
      { actor_ref: `staff-membership:${result.ownerMembershipId}`, request_id: requestId },
    ]);
  });

  it('rolls back the global identity when tenant bootstrap fails', async () => {
    const existingIdentity = {
      provider: 'workos',
      subject: `${testPrefix}-atomic-existing`,
      displayName: 'Existing owner',
    };
    const existing = await onboard.execute(
      {
        name: 'Existing atomic tenant',
        slug: `${testPrefix}-atomic`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#123ABC' },
        identity: existingIdentity,
      },
      randomUUID(),
    );
    const rejectedSubject = `${testPrefix}-atomic-rollback`;
    await expect(
      onboard.execute(
        {
          name: 'Rejected atomic tenant',
          slug: existing.tenant.slug,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#654321' },
          identity: {
            provider: 'workos',
            subject: rejectedSubject,
            displayName: 'Rejected owner',
          },
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'TENANT_SLUG_CONFLICT' });

    const identities = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM staff_user WHERE subject = $1',
      [rejectedSubject],
    );
    expect(identities.rows[0]?.count).toBe('0');
  });

  it('keeps tenant memberships and store scopes authoritative in PostgreSQL', async () => {
    const ownerIdentity = {
      provider: 'workos',
      subject: `${testPrefix}-scope-owner`,
      displayName: 'Scope owner',
    };
    const otherIdentity = {
      provider: 'workos',
      subject: `${testPrefix}-other-owner`,
      displayName: 'Other owner',
    };
    const [tenant, otherTenant] = await Promise.all([
      onboard.execute(
        {
          name: 'Scope tenant',
          slug: `${testPrefix}-scope`,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#123ABC' },
          identity: ownerIdentity,
        },
        randomUUID(),
      ),
      onboard.execute(
        {
          name: 'Other tenant',
          slug: `${testPrefix}-other`,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#123ABC' },
          identity: otherIdentity,
        },
        randomUUID(),
      ),
    ]);
    const storeId = randomUUID();
    const otherStoreId = randomUUID();
    const now = new Date();
    const hours = {
      monday: [],
      tuesday: [],
      wednesday: [],
      thursday: [],
      friday: [],
      saturday: [],
      sunday: [],
    };
    await ownerPool.query(
      `INSERT INTO store (
         id, tenant_id, name, code, timezone, status, hours, brand_config,
         version, created_at, updated_at, suspended_at
       ) VALUES
         ($1, $2, 'Scoped store', 'scoped', 'Africa/Nouakchott', 'ACTIVE', $5, NULL, 1, $6, $6, NULL),
         ($3, $4, 'Other store', 'other', 'Africa/Nouakchott', 'ACTIVE', $5, NULL, 1, $6, $6, NULL)`,
      [storeId, tenant.tenant.id, otherStoreId, otherTenant.tenant.id, hours, now],
    );
    const managerUserId = randomUUID();
    const managerMembershipId = randomUUID();
    const managerIdentity = {
      provider: 'workos',
      subject: `${testPrefix}-manager`,
      displayName: 'Scoped manager',
    };
    await ownerPool.query(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [managerUserId, managerIdentity.subject, managerIdentity.displayName, now],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, 'MANAGER', 'ACTIVE', false, $4, $4, NULL)`,
      [managerMembershipId, tenant.tenant.id, managerUserId, now],
    );
    await ownerPool.query(
      `INSERT INTO staff_store_scope (
         id, tenant_id, staff_membership_id, store_id, created_at
       ) VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), tenant.tenant.id, managerMembershipId, storeId, now],
    );

    await expect(
      authorize.execute(managerIdentity, tenant.tenant.id, 'stores.manage', storeId),
    ).resolves.toMatchObject({ actorRef: `staff-membership:${managerMembershipId}` });
    await expect(
      authorize.execute(managerIdentity, tenant.tenant.id, 'stores.manage', otherStoreId),
    ).rejects.toMatchObject({ code: 'STAFF_STORE_FORBIDDEN' });
    await expect(
      authorize.execute(managerIdentity, otherTenant.tenant.id, 'stores.read', otherStoreId),
    ).rejects.toMatchObject({ code: 'STAFF_ACCESS_DENIED' });

    await ownerPool.query(
      `UPDATE staff_membership
       SET status = 'REVOKED', revoked_at = $2, updated_at = $2 WHERE id = $1`,
      [managerMembershipId, new Date()],
    );
    await expect(
      authorize.execute(managerIdentity, tenant.tenant.id, 'stores.manage', storeId),
    ).rejects.toMatchObject({ code: 'STAFF_MEMBERSHIP_REVOKED' });
  });

  it('rejects cross-tenant scope rows and unsafe role scope shapes at the database boundary', async () => {
    const ownerMembership = await ownerPool.query<{ id: string; tenant_id: string }>(
      `SELECT staff_membership.id, staff_membership.tenant_id
       FROM staff_membership
       JOIN tenant ON tenant.id = staff_membership.tenant_id
       WHERE tenant.slug LIKE $1 AND staff_membership.role = 'OWNER'
       ORDER BY tenant.slug LIMIT 1`,
      [`${testPrefix}%`],
    );
    const foreignStore = await ownerPool.query<{ id: string }>(
      `SELECT store.id FROM store
       JOIN tenant ON tenant.id = store.tenant_id
       WHERE tenant.slug LIKE $1 AND store.tenant_id <> $2 LIMIT 1`,
      [`${testPrefix}%`, ownerMembership.rows[0]!.tenant_id],
    );
    expect(foreignStore.rows).toHaveLength(1);
    await expect(
      ownerPool.query(
        `INSERT INTO staff_store_scope (
           id, tenant_id, staff_membership_id, store_id, created_at
         ) VALUES ($1, $2, $3, $4, now())`,
        [
          randomUUID(),
          ownerMembership.rows[0]!.tenant_id,
          ownerMembership.rows[0]!.id,
          foreignStore.rows[0]!.id,
        ],
      ),
    ).rejects.toMatchObject({ constraint: 'staff_store_scope_store_fkey' });

    await expect(
      ownerPool.query(
        `INSERT INTO staff_membership (
           id, tenant_id, staff_user_id, role, status, all_stores,
           created_at, updated_at, revoked_at
         )
         SELECT $1, $2, id, 'CASHIER', 'ACTIVE', true, now(), now(), NULL
         FROM staff_user WHERE subject LIKE $3 LIMIT 1`,
        [randomUUID(), ownerMembership.rows[0]!.tenant_id, `${testPrefix}%`],
      ),
    ).rejects.toMatchObject({ constraint: 'staff_membership_role_scope_check' });
  });
});
