import { resultsPeriod } from '@fideleo/domain';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresBusinessResultsReader } from './business-results';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid87-${randomUUID().slice(0, 8)}`;
const setupTime = new Date('2026-12-01T00:00:00.000Z');
const hours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

describe('PostgreSQL business results (FID-87)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const reader = new PostgresBusinessResultsReader(runtimePool);
  const tenantId = randomUUID();
  const programId = randomUUID();
  const versionId = randomUUID();
  // Magasin principal en UTC, second magasin à Tokyo (UTC+9) pour vérifier les jours locaux.
  const utcStore = randomUUID();
  const tokyoStore = randomUUID();
  const [memberA, memberB, memberC] = [randomUUID(), randomUUID(), randomUUID()];
  const period = resultsPeriod('2026-12-10', '2026-12-12', '2026-12-17');

  async function visit(membershipId: string, storeId: string, at: string) {
    await new PostgresActivityCommandGateway(runtimePool, () => new Date()).record({
      tenantId,
      idempotencyKey: `${testPrefix}:${randomUUID()}`,
      requestId: randomUUID(),
      actorRef: `${testPrefix}:staff`,
      membershipId,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${testPrefix}:${randomUUID()}`,
      occurredAt: new Date(at),
      observedMinor: null,
      currency: null,
    });
  }

  beforeAll(async () => {
    await ownerPool.query(
      `INSERT INTO tenant (
         id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       ) VALUES ($1, 'Café Résultats', $2, 'ACTIVE', 'fr-FR', $3, $4, $4, NULL)`,
      [tenantId, `${testPrefix}-tenant`, { primaryColor: '#00838F' }, setupTime],
    );
    for (const [id, code, timezone, offset] of [
      [utcStore, 'results-utc', 'UTC', 0],
      [tokyoStore, 'results-tokyo', 'Asia/Tokyo', 1000],
    ] as const)
      await ownerPool.query(
        `INSERT INTO store (id, tenant_id, name, code, timezone, status, hours, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $7)`,
        [id, tenantId, code, code, timezone, hours, new Date(setupTime.getTime() + offset)],
      );
    for (const membershipId of [memberA, memberB, memberC]) {
      const customerId = randomUUID();
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${testPrefix}-${customerId}`, `${customerId}@example.test`, setupTime],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [membershipId, tenantId, customerId, setupTime],
      );
    }
    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, 'Points café', 'ACTIVE', $3, $3)`,
      [programId, tenantId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, 'POINTS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
      [versionId, tenantId, programId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_POINTS', units: 1 }, setupTime],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        tenantId,
        programId,
        versionId,
        setupTime,
      ]),
    );
    // A : nouveau, revenu (deux jours, trois passages). B : ancien client, un passage.
    // C : un passage à Tokyo le 12 en UTC, mais le 13 à l'heure de Tokyo.
    await visit(memberA, utcStore, '2026-12-10T10:00:00.000Z');
    await visit(memberA, utcStore, '2026-12-11T10:00:00.000Z');
    await visit(memberA, utcStore, '2026-12-11T15:00:00.000Z');
    await visit(memberB, utcStore, '2026-12-05T10:00:00.000Z');
    await visit(memberB, utcStore, '2026-12-12T23:30:00.000Z');
    await visit(memberC, tokyoStore, '2026-12-12T16:00:00.000Z');
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('counts every store in the oldest store time zone', async () => {
    await expect(reader.timezone(tenantId, null)).resolves.toBe('UTC');
    await expect(
      reader.counts({ tenantId, storeId: null, period, timezone: 'UTC' }),
    ).resolves.toEqual({
      visits: 5,
      activeMembers: 3,
      returningMembers: 1,
      newMembers: 2,
      rewardsFulfilled: 0,
      daily: [
        { day: '2026-12-10', visits: 1, activeMembers: 1 },
        { day: '2026-12-11', visits: 2, activeMembers: 1 },
        { day: '2026-12-12', visits: 2, activeMembers: 2 },
      ],
    });
  });

  it('limits a store to its own visits and local days', async () => {
    await expect(
      reader.counts({ tenantId, storeId: utcStore, period, timezone: 'UTC' }),
    ).resolves.toMatchObject({ visits: 4, activeMembers: 2, returningMembers: 1, newMembers: 1 });
    await expect(reader.timezone(tenantId, tokyoStore)).resolves.toBe('Asia/Tokyo');
    await expect(
      reader.counts({ tenantId, storeId: tokyoStore, period, timezone: 'Asia/Tokyo' }),
    ).resolves.toEqual({
      visits: 0,
      activeMembers: 0,
      returningMembers: 0,
      newMembers: 0,
      rewardsFulfilled: 0,
      daily: [],
    });
  });

  it('measures the 30-day return of first visits, by store or for all stores (FID-61)', async () => {
    const cohort = resultsPeriod('2026-12-01', '2026-12-12', '2026-12-17');
    // A et B sont revenus un autre jour ; C est venu une seule fois.
    await expect(
      reader.returnCohort({ tenantId, storeId: null, period: cohort, timezone: 'UTC' }),
    ).resolves.toEqual({ members: 3, returned: 2 });
    // B est arrivé le 5 : hors d'une cohorte qui commence le 10.
    await expect(
      reader.returnCohort({ tenantId, storeId: utcStore, period, timezone: 'UTC' }),
    ).resolves.toEqual({ members: 1, returned: 1 });
  });

  it('compares authorized stores, each in its own time zone (FID-61)', async () => {
    const centre = {
      storeId: utcStore,
      name: 'results-utc',
      visits: 4,
      activeMembers: 2,
      returningMembers: 1,
      newMembers: 1,
      rewardsFulfilled: 0,
    };
    await expect(reader.storeCounts({ tenantId, storeIds: null, period })).resolves.toEqual([
      centre,
      expect.objectContaining({ storeId: tokyoStore, visits: 0, activeMembers: 0, newMembers: 0 }),
    ]);
    await expect(reader.storeCounts({ tenantId, storeIds: [utcStore], period })).resolves.toEqual([
      centre,
    ]);
    await expect(reader.storeCounts({ tenantId, storeIds: [], period })).resolves.toEqual([]);
    await expect(
      reader.storeCounts({ tenantId: randomUUID(), storeIds: null, period }),
    ).resolves.toEqual([]);
  });

  it('no longer counts a cancelled visit (FID-61)', async () => {
    const source = await ownerPool.query<{ id: string }>(
      `SELECT id FROM activity WHERE tenant_id = $1 AND membership_id = $2
       ORDER BY occurred_at DESC LIMIT 1`,
      [tenantId, memberB],
    );
    await new PostgresLoyaltyAdjustmentCommandGateway(runtimePool).record({
      tenantId,
      idempotencyKey: `${testPrefix}:${randomUUID()}`,
      requestId: randomUUID(),
      actorRef: `${testPrefix}:staff`,
      activityId: source.rows[0]!.id,
      kind: 'CORRECTION',
      sourceRef: `${testPrefix}:${randomUUID()}`,
      quantity: 1n,
      reason: 'Passage scanné par erreur',
    });
    await expect(
      reader.counts({ tenantId, storeId: null, period, timezone: 'UTC' }),
    ).resolves.toMatchObject({ visits: 4, activeMembers: 2, newMembers: 2 });
    await expect(reader.storeCounts({ tenantId, storeIds: [utcStore], period })).resolves.toEqual([
      expect.objectContaining({ visits: 3, activeMembers: 1 }),
    ]);
    await expect(
      reader.returnCohort({
        tenantId,
        storeId: null,
        period: resultsPeriod('2026-12-01', '2026-12-12', '2026-12-17'),
        timezone: 'UTC',
      }),
    ).resolves.toEqual({ members: 3, returned: 1 });
  });

  it('sees nothing from another tenant', async () => {
    const other = randomUUID();
    await expect(reader.timezone(other, utcStore)).resolves.toBeNull();
    await expect(
      reader.counts({ tenantId: other, storeId: null, period, timezone: 'UTC' }),
    ).resolves.toMatchObject({ visits: 0, activeMembers: 0, newMembers: 0 });
    // La fonction de comptage des remises refuse un Tenant autre que le contexte courant.
    await withTenantTransaction(runtimePool, other, async (client) => {
      const count = await client.query<{ fulfilled: string }>(
        `SELECT fideleo_business_results_fulfilled_count($1, NULL, $2, $3)::text AS fulfilled`,
        [tenantId, setupTime, new Date('2027-01-01T00:00:00.000Z')],
      );
      expect(count.rows[0]?.fulfilled).toBe('0');
    });
    await expect(
      runtimePool.query('SELECT count(*) FROM redemption WHERE tenant_id = $1', [tenantId]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
