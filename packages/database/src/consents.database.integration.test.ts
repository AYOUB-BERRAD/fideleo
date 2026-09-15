import { randomUUID } from 'node:crypto';
import type { ConsentDecisionValue } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresConsentRepository } from './consents';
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
const testPrefix = `fid25-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL append-only marketing consents', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresConsentRepository(runtimePool);
  const concurrentRepository = new PostgresConsentRepository(concurrencyPool);
  const memberships = new PostgresMembershipRepository(runtimePool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const customerX = randomUUID();
  const customerY = randomUUID();
  const membershipXA = randomUUID();
  const membershipXB = randomUUID();
  const membershipYA = randomUUID();
  let tick = Date.parse('2026-09-15T10:00:00.000Z');

  async function cleanup(): Promise<void> {
    await ownerPool.query(
      `DELETE FROM consent_decision
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)
          OR customer_id IN (SELECT id FROM customer WHERE subject LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  async function record(
    customerId: string,
    membershipId: string,
    decision: ConsentDecisionValue,
    policyVersion = 'email-marketing-v1',
    policyText = 'Texte marketing présenté v1.',
  ) {
    return repository.recordForCustomer({
      id: randomUUID(),
      customerId,
      membershipId,
      channel: 'EMAIL',
      decision,
      policyVersion,
      policyText,
      source: 'CUSTOMER_APP',
    });
  }

  async function createScenarioTenant(suffix: string): Promise<string> {
    const id = randomUUID();
    await ownerPool.query(
      `INSERT INTO tenant (
         id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, now(), now(), NULL)`,
      [
        id,
        `FID-25 ${suffix}`,
        `${testPrefix}-${suffix}-${id.slice(0, 8)}`,
        { primaryColor: '#123ABC' },
      ],
    );
    return id;
  }

  beforeAll(async () => {
    await cleanup();
    const createdAt = new Date('2026-09-15T09:00:00.000Z');
    for (const [id, suffix] of [
      [tenantA, 'tenant-a'],
      [tenantB, 'tenant-b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-25 ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, createdAt],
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
    for (const [id, tenantId, customerId] of [
      [membershipXA, tenantA, customerX],
      [membershipXB, tenantB, customerX],
      [membershipYA, tenantA, customerY],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [id, tenantId, customerId, createdAt],
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('keeps current EMAIL decisions independent for two tenants and two Customers', async () => {
    await record(customerX, membershipXA, 'GRANTED');
    await record(customerX, membershipXB, 'DENIED');
    await record(customerY, membershipYA, 'DENIED');

    await expect(repository.listCurrentForCustomer(customerX, membershipXA)).resolves.toEqual([
      expect.objectContaining({ tenantId: tenantA, decision: 'GRANTED' }),
    ]);
    await expect(repository.listCurrentForCustomer(customerX, membershipXB)).resolves.toEqual([
      expect.objectContaining({ tenantId: tenantB, decision: 'DENIED' }),
    ]);
    await expect(repository.listCurrentForCustomer(customerY, membershipXA)).resolves.toBeNull();
    await expect(repository.findCurrentForTenant(tenantA, membershipXA, 'EMAIL')).resolves.toEqual(
      expect.objectContaining({ tenantId: tenantA, decision: 'GRANTED' }),
    );
    await expect(repository.findCurrentForTenant(tenantB, membershipXB, 'EMAIL')).resolves.toEqual(
      expect.objectContaining({ tenantId: tenantB, decision: 'DENIED' }),
    );
    await expect(
      repository.findCurrentForTenant(tenantB, membershipXA, 'EMAIL'),
    ).resolves.toBeNull();
  });

  it('makes GRANTED then DENIED immediately current without rewriting prior text/version', async () => {
    const tenantId = await createScenarioTenant('policy-history');
    const membershipId = randomUUID();
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', now(), now(), NULL, NULL, NULL)`,
      [membershipId, tenantId, customerX],
    );
    await record(customerX, membershipId, 'GRANTED', 'policy-v1', 'Texte exact v1.');
    await record(customerX, membershipId, 'DENIED', 'policy-v2', 'Texte exact v2.');

    await expect(repository.listCurrentForCustomer(customerX, membershipId)).resolves.toEqual([
      expect.objectContaining({ decision: 'DENIED', policyVersion: 'policy-v2' }),
    ]);
    const history = await ownerPool.query<{
      decision: string;
      decision_sequence: string;
      policy_text: string;
      policy_version: string;
    }>(
      `SELECT decision, decision_sequence, policy_version, policy_text
       FROM consent_decision WHERE membership_id = $1 ORDER BY decision_sequence`,
      [membershipId],
    );
    expect(history.rows).toEqual([
      {
        decision: 'GRANTED',
        decision_sequence: '1',
        policy_version: 'policy-v1',
        policy_text: 'Texte exact v1.',
      },
      {
        decision: 'DENIED',
        decision_sequence: '2',
        policy_version: 'policy-v2',
        policy_text: 'Texte exact v2.',
      },
    ]);
  });

  it('serializes concurrent decisions into a unique total order and reads sequence 2', async () => {
    const tenantId = await createScenarioTenant('concurrency');
    const membershipId = randomUUID();
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', now(), now(), NULL, NULL, NULL)`,
      [membershipId, tenantId, customerX],
    );
    const responses = await Promise.all(
      (['GRANTED', 'DENIED'] as const).map((decision) =>
        concurrentRepository.recordForCustomer({
          id: randomUUID(),
          customerId: customerX,
          membershipId,
          channel: 'EMAIL',
          decision,
          policyVersion: 'email-marketing-v1',
          policyText: 'Texte concurrent exact.',
          source: 'CUSTOMER_APP',
        }),
      ),
    );
    const recorded = responses.flatMap((result) =>
      result.kind === 'RECORDED' ? [result.decision] : [],
    );
    expect(recorded.map(({ decisionSequence }) => decisionSequence).sort()).toEqual(['1', '2']);
    const expectedCurrent = recorded.find(({ decisionSequence }) => decisionSequence === '2');
    await expect(repository.listCurrentForCustomer(customerX, membershipId)).resolves.toEqual([
      expect.objectContaining({
        id: expectedCurrent?.id,
        decision: expectedCurrent?.decision,
        decisionSequence: '2',
      }),
    ]);
  });

  it('enforces adversarial RLS for no context, Customer, tenant, and combined context', async () => {
    expect((await runtimePool.query('SELECT id FROM consent_decision')).rows).toEqual([]);
    await withCustomerTransaction(runtimePool, customerX, async (client) => {
      const rows = await client.query<{ membership_id: string }>(
        'SELECT membership_id FROM consent_decision',
      );
      expect(rows.rows.every(({ membership_id }) => membership_id !== membershipYA)).toBe(true);
      expect(rows.rowCount).toBeGreaterThan(0);
    });
    await withCustomerTransaction(runtimePool, customerY, async (client) => {
      const rows = await client.query<{ membership_id: string }>(
        'SELECT membership_id FROM consent_decision',
      );
      expect(new Set(rows.rows.map(({ membership_id }) => membership_id))).toEqual(
        new Set([membershipYA]),
      );
    });
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const rows = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM consent_decision',
      );
      expect(rows.rows.every(({ tenant_id }) => tenant_id === tenantA)).toBe(true);
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      const rows = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM consent_decision',
      );
      expect(rows.rows.every(({ tenant_id }) => tenant_id === tenantB)).toBe(true);
    });
    await withCustomerTenantTransaction(runtimePool, customerX, tenantA, async (client) => {
      const rows = await client.query<{ membership_id: string }>(
        'SELECT membership_id FROM consent_decision',
      );
      expect(rows.rows.every(({ membership_id }) => membership_id !== membershipYA)).toBe(true);
    });
  });

  it('refuses Customer X writes for Membership Y and cross-tenant foreign keys', async () => {
    await expect(record(customerX, membershipYA, 'GRANTED')).resolves.toEqual({
      kind: 'MEMBERSHIP_NOT_FOUND',
    });
    await expect(
      withCustomerTransaction(runtimePool, customerX, (client) =>
        client.query(
          `INSERT INTO consent_decision (
             id, tenant_id, membership_id, channel, decision, policy_version,
             policy_text, collection_source, decision_sequence
           ) VALUES ($1, $2, $3, 'EMAIL', 'GRANTED', 'v1', 'Texte.', 'CUSTOMER_APP', 1)`,
          [randomUUID(), tenantA, membershipYA],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      ownerPool.query(
        `INSERT INTO consent_decision (
           id, tenant_id, membership_id, channel, decision, policy_version,
           policy_text, collection_source, decision_sequence
         ) VALUES ($1, $2, $3, 'EMAIL', 'GRANTED', 'v1', 'Texte.', 'CUSTOMER_APP', 99)`,
        [randomUUID(), tenantB, membershipXA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('does not leak Customer or tenant contexts on max-one pool reuse or rollback', async () => {
    await withCustomerTransaction(runtimePool, customerX, (client) =>
      client.query('SELECT id FROM consent_decision'),
    );
    expect((await runtimePool.query('SELECT id FROM consent_decision')).rows).toEqual([]);
    await withCustomerTransaction(runtimePool, customerY, (client) =>
      client.query('SELECT id FROM consent_decision'),
    );
    expect((await runtimePool.query('SELECT id FROM consent_decision')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantA, (client) =>
      client.query('SELECT id FROM consent_decision'),
    );
    await withTenantTransaction(runtimePool, tenantB, (client) =>
      client.query('SELECT id FROM consent_decision'),
    );
    expect((await runtimePool.query('SELECT id FROM consent_decision')).rows).toEqual([]);

    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.customer_id', $1, true)", [customerX]);
      expect((await client.query('SELECT id FROM consent_decision')).rowCount).toBeGreaterThan(0);
      await client.query('ROLLBACK');
      expect((await client.query('SELECT id FROM consent_decision')).rows).toEqual([]);
    } finally {
      client.release();
    }
  });

  it('keeps history through CLOSED, rejects new decisions, and resumes on the same rejoined id', async () => {
    const tenantId = await createScenarioTenant('closed');
    const membershipId = randomUUID();
    const joined = await memberships.join({
      id: membershipId,
      tenantId,
      customerId: customerX,
      now: new Date(++tick),
    });
    expect(joined?.status).toBe('ACTIVE');
    await record(customerX, membershipId, 'DENIED');
    const closed = await memberships.closeForCustomer(customerX, membershipId, new Date(++tick));
    expect(closed?.status).toBe('CLOSED');
    await expect(
      repository.findCurrentForTenant(tenantId, membershipId, 'EMAIL'),
    ).resolves.toBeNull();
    await expect(record(customerX, membershipId, 'GRANTED')).resolves.toEqual({
      kind: 'MEMBERSHIP_CLOSED',
    });
    await expect(repository.listCurrentForCustomer(customerX, membershipId)).resolves.toEqual([
      expect.objectContaining({ decision: 'DENIED' }),
    ]);
    const listedClosed = await memberships.listForCustomer(customerX, { limit: 100, cursor: null });
    expect(listedClosed.items).toContainEqual(
      expect.objectContaining({ id: membershipId, status: 'CLOSED' }),
    );

    const rejoined = await memberships.join({
      id: randomUUID(),
      tenantId,
      customerId: customerX,
      now: new Date(++tick),
    });
    expect(rejoined).toMatchObject({ id: membershipId, status: 'ACTIVE' });
    await expect(record(customerX, membershipId, 'GRANTED')).resolves.toMatchObject({
      kind: 'RECORDED',
      decision: { decision: 'GRANTED', decisionSequence: '2' },
    });
  });

  it('grants only SELECT/INSERT to runtime and leaves FID-24 policies intact', async () => {
    const privileges = await ownerPool.query<{
      canDelete: boolean;
      canInsert: boolean;
      canSelect: boolean;
      canTruncate: boolean;
      canUpdate: boolean;
      relforcerowsecurity: boolean;
      relrowsecurity: boolean;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(`SELECT
      has_table_privilege('fideleo_app', 'consent_decision', 'SELECT') AS "canSelect",
      has_table_privilege('fideleo_app', 'consent_decision', 'INSERT') AS "canInsert",
      has_table_privilege('fideleo_app', 'consent_decision', 'UPDATE') AS "canUpdate",
      has_table_privilege('fideleo_app', 'consent_decision', 'DELETE') AS "canDelete",
      has_table_privilege('fideleo_app', 'consent_decision', 'TRUNCATE') AS "canTruncate",
      relrowsecurity, relforcerowsecurity, rolbypassrls, rolsuper
    FROM pg_class CROSS JOIN pg_roles
    WHERE pg_class.oid = 'consent_decision'::regclass AND pg_roles.rolname = 'fideleo_app'`);
    expect(privileges.rows[0]).toEqual({
      canDelete: false,
      canInsert: true,
      canSelect: true,
      canTruncate: false,
      canUpdate: false,
      relforcerowsecurity: true,
      relrowsecurity: true,
      rolbypassrls: false,
      rolsuper: false,
    });
    await expect(
      withCustomerTransaction(runtimePool, customerX, (client) =>
        client.query("UPDATE consent_decision SET decision = 'DENIED'"),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withCustomerTransaction(runtimePool, customerX, (client) =>
        client.query('DELETE FROM consent_decision'),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(runtimePool.query('TRUNCATE consent_decision')).rejects.toMatchObject({
      code: '42501',
    });

    const membershipPolicies = await ownerPool.query<{ policyname: string }>(
      `SELECT policyname FROM pg_policies
       WHERE schemaname = current_schema() AND tablename = 'membership'
       ORDER BY policyname`,
    );
    expect(membershipPolicies.rows.map(({ policyname }) => policyname)).toEqual([
      'membership_customer_insert_policy',
      'membership_customer_select_policy',
      'membership_customer_update_policy',
      'membership_tenant_select_policy',
      'membership_tenant_update_policy',
    ]);
  });
});
