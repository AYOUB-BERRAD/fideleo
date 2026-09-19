import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RewardError, type CreateRewardCommand } from '@fideleo/domain';
import { PostgresRewardCatalogGateway } from './rewards';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid34-db-${randomUUID().slice(0, 8)}`;
const base = new Date('2035-01-01T00:00:00.000Z');
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('PostgreSQL reward catalogue, versions and store stock', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  let tick = base.getTime();
  const now = () => new Date(++tick);
  const gateway = new PostgresRewardCatalogGateway(runtimePool, now, randomUUID);
  const concurrentGateway = new PostgresRewardCatalogGateway(concurrencyPool, now, randomUUID);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();
  const versionA = randomUUID();
  const versionB = randomUUID();
  const storeA = randomUUID();
  const storeA2 = randomUUID();
  const storeB = randomUUID();
  const customerA = randomUUID();
  const membershipA = randomUUID();
  const accountA = randomUUID();
  const actorRef = `staff-membership:${randomUUID()}`;

  async function seedPublishedProgram(
    tenantId: string,
    programId: string,
    versionId: string,
    mode: 'POINTS' | 'VISITS',
  ) {
    await ownerPool.query(
      `INSERT INTO loyalty_program(id, tenant_id, name, status, created_at, updated_at)
       VALUES($1, $2, $3, 'ACTIVE', $4, $4)`,
      [programId, tenantId, `${prefix}-${mode}`, base],
    );
    await ownerPool.query(
      `INSERT INTO program_version(
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES($1, $2, $3, 1, $4, 'DRAFT', 'UTC', $5, NULL, $5, $5, NULL, NULL)`,
      [versionId, tenantId, programId, mode, base],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule(
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [
        randomUUID(),
        tenantId,
        versionId,
        mode === 'POINTS' ? { type: 'FIXED_POINTS', units: 1 } : { type: 'FIXED_VISIT' },
        base,
      ],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        versionId,
        base,
      ]),
    );
  }

  beforeAll(async () => {
    for (const [tenantId, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant(
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES($1,$2,$3,'ACTIVE','fr-FR',$4,$5,$5,NULL)`,
        [tenantId, `FID-34 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, base],
      );
    }
    await seedPublishedProgram(tenantA, programA, versionA, 'POINTS');
    await seedPublishedProgram(tenantB, programB, versionB, 'VISITS');
    for (const [id, tenantId, suffix] of [
      [storeA, tenantA, 'a1'],
      [storeA2, tenantA, 'a2'],
      [storeB, tenantB, 'b1'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO store(
           id, tenant_id, name, code, timezone, status, google_review_url, hours,
           brand_config, version, created_at, updated_at, suspended_at
         ) VALUES($1,$2,$3,$4,'UTC','ACTIVE',NULL,$5,NULL,1,$6,$6,NULL)`,
        [id, tenantId, `Store ${suffix}`, `${prefix}-${suffix}`, hours, base],
      );
    }
    await ownerPool.query(
      `INSERT INTO customer(
         id, provider, subject, verified_email, email_verified_at, status,
         created_at, updated_at, closed_at
       ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerA, `${prefix}-customer`, `${prefix}@example.test`, base],
    );
    await ownerPool.query(
      `INSERT INTO membership(
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipA, tenantA, customerA, base],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_account(
         id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
       ) VALUES($1,$2,$3,$4,'POINTS',100,1,$5,$5)`,
      [accountA, tenantA, membershipA, programA, base],
    );
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  function createCommand(overrides: Partial<CreateRewardCommand> = {}): CreateRewardCommand {
    return {
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      programId: programA,
      name: 'Café offert',
      unit: 'POINTS',
      description: 'Un café de la carte.',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
      ...overrides,
    };
  }

  it('accepts zero and lossless bigint costs, replays one idempotent creation and rejects other content', async () => {
    const command = createCommand({ costUnits: 9_223_372_036_854_775_807n });
    const first = await gateway.create(command);
    const replay = await gateway.create(command);
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.result).toEqual(first.result);
    expect(first.result.versions[0]?.costUnits).toBe(9_223_372_036_854_775_807n);
    await expect(gateway.create({ ...command, name: 'Autre nom' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    await expect(gateway.create(createCommand({ unit: 'VISITS' }))).rejects.toMatchObject({
      code: 'REWARD_PROGRAM_UNIT_MISMATCH',
    });
    const visits = await gateway.create(
      createCommand({
        tenantId: tenantB,
        programId: programB,
        name: 'Visite récompensée',
        unit: 'VISITS',
        costUnits: 3n,
      }),
    );
    expect(visits.result.versions[0]).toMatchObject({ unit: 'VISITS', costUnits: 3n });
  });

  it('publishes versions transactionally, preserves history and keeps physical stock stable', async () => {
    const created = await gateway.create(createCommand({ costUnits: 10n }));
    const rewardId = created.result.reward.id;
    const v1 = created.result.versions[0]!;
    const publishedV1 = await gateway.publish({
      tenantId: tenantA,
      rewardId,
      versionId: v1.id,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    expect(publishedV1.result.versions[0]?.status).toBe('PUBLISHED');
    await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 7n,
      reason: 'initial stock',
    });
    const draft = await gateway.createDraft({
      tenantId: tenantA,
      rewardId,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      unit: 'POINTS',
      description: 'Nouvelle formule',
      costUnits: 12n,
      conditions: { kind: 'TERMS', summary: 'Selon disponibilité.' },
    });
    const v2 = draft.result.versions.find(({ status }) => status === 'DRAFT')!;
    const final = await gateway.publish({
      tenantId: tenantA,
      rewardId,
      versionId: v2.id,
      expectedPublishedVersion: 1,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    expect(final.result.versions.map(({ status }) => status).sort()).toEqual([
      'PUBLISHED',
      'RETIRED',
    ]);
    expect(final.result.stocks).toHaveLength(1);
    expect(final.result.stocks[0]).toMatchObject({ storeId: storeA, remainingQuantity: 7n });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE reward_version SET cost_units = 1 WHERE id = $1', [v1.id]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      ownerPool.query('UPDATE reward_version SET cost_units = 1 WHERE id = $1', [v1.id]),
    ).rejects.toMatchObject({ code: 'P3408' });
    await expect(
      ownerPool.query('DELETE FROM reward_version WHERE id = $1', [v1.id]),
    ).rejects.toMatchObject({ code: 'P3408' });
  });

  it('distinguishes absent, bounded zero and unlimited stock', async () => {
    const created = await gateway.create(createCommand());
    const rewardId = created.result.reward.id;
    expect(created.result.stocks).toEqual([]);
    const zero = await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 0n,
      reason: null,
    });
    expect(zero.result.stocks[0]).toMatchObject({
      mode: 'BOUNDED',
      remainingQuantity: 0n,
      reservedQuantity: 0n,
    });
    const unlimited = await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 1n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'UNLIMITED',
      remainingQuantity: null,
      reason: 'not tracked',
    });
    expect(unlimited.result.stocks[0]).toMatchObject({
      mode: 'UNLIMITED',
      remainingQuantity: null,
    });
  });

  it('refuses a decrease below reserved stock and accepts its exact bound', async () => {
    const created = await gateway.create(createCommand());
    const rewardId = created.result.reward.id;
    const initial = await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 10n,
      reason: null,
    });
    const stockId = initial.result.stocks[0]!.id;
    await ownerPool.query('UPDATE reward_store_stock SET reserved_quantity = 4 WHERE id = $1', [
      stockId,
    ]);
    await expect(
      gateway.updateStock({
        tenantId: tenantA,
        rewardId,
        storeId: storeA,
        expectedRevision: 1n,
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
        mode: 'BOUNDED',
        remainingQuantity: 3n,
        reason: 'invalid shrink',
      }),
    ).rejects.toMatchObject({ code: 'REWARD_STOCK_BELOW_RESERVED' });
    const exact = await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 1n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 4n,
      reason: 'exact reserved bound',
    });
    expect(exact.result.stocks[0]).toMatchObject({ remainingQuantity: 4n, reservedQuantity: 4n });
    const unlimited = await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 2n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'UNLIMITED',
      remainingQuantity: null,
      reason: 'temporarily untracked',
    });
    expect(unlimited.result.stocks[0]?.reservedQuantity).toBe(4n);
    await expect(
      gateway.updateStock({
        tenantId: tenantA,
        rewardId,
        storeId: storeA,
        expectedRevision: 3n,
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
        mode: 'BOUNDED',
        remainingQuantity: 3n,
        reason: 'invalid transition below commitments',
      }),
    ).rejects.toMatchObject({ code: 'REWARD_STOCK_BELOW_RESERVED' });
  });

  it('serializes 12 stock updates without lost updates or an incoherent bound', async () => {
    const created = await concurrentGateway.create(createCommand());
    const rewardId = created.result.reward.id;
    await concurrentGateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA2,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 20n,
      reason: null,
    });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        concurrentGateway.updateStock({
          tenantId: tenantA,
          rewardId,
          storeId: storeA2,
          expectedRevision: 1n,
          idempotencyKey: randomUUID(),
          actorRef,
          requestId: randomUUID(),
          mode: 'BOUNDED',
          remainingQuantity: BigInt(index + 1),
          reason: 'race',
        }),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(11);
    expect(
      results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .every(
          ({ reason }) =>
            reason instanceof RewardError && reason.code === 'REWARD_STOCK_VERSION_CONFLICT',
        ),
    ).toBe(true);
    const final = await gateway.getBusiness(tenantA, rewardId);
    expect(final?.stocks[0]?.revision).toBe(2n);
    expect(final?.stocks[0]?.remainingQuantity).toBeGreaterThanOrEqual(1n);
  });

  it('enforces tenant/customer RLS and exposes only PUBLISHED versions to C08', async () => {
    const created = await gateway.create(createCommand({ costUnits: 20n }));
    const rewardId = created.result.reward.id;
    const draftId = created.result.versions[0]!.id;
    await gateway.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'UNLIMITED',
      remainingQuantity: null,
      reason: null,
    });
    const beforePublication = await gateway.listCustomer(customerA, membershipA, {
      limit: 25,
      cursor: null,
      now: now(),
    });
    expect(beforePublication.items.some((item) => item.rewardId === rewardId)).toBe(false);
    await gateway.publish({
      tenantId: tenantA,
      rewardId,
      versionId: draftId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    const catalogue = await gateway.listCustomer(customerA, membershipA, {
      limit: 25,
      cursor: null,
      now: now(),
    });
    expect(catalogue.items.find((item) => item.rewardId === rewardId)).toMatchObject({
      costUnits: 20n,
      insufficientUnits: false,
      stores: [{ storeId: storeA, mode: 'UNLIMITED', exhausted: false }],
    });
    const crossTenant = await withTenantTransaction(runtimePool, tenantB, (client) =>
      client.query('SELECT id FROM reward WHERE id = $1', [rewardId]),
    );
    expect(crossTenant.rows).toEqual([]);
    const hiddenDraft = await withCustomerTenantTransaction(
      runtimePool,
      customerA,
      tenantA,
      (client) =>
        client.query(
          "SELECT status FROM reward_version WHERE reward_id = $1 AND status = 'DRAFT'",
          [rewardId],
        ),
    );
    expect(hiddenDraft.rows).toEqual([]);
    await expect(
      withCustomerTenantTransaction(runtimePool, customerA, tenantA, (client) =>
        client.query(
          `SELECT fideleo_update_reward_stock($1,$2,$3,$4,1,'BOUNDED',1,'x',$5,NULL,$6)`,
          [tenantA, randomUUID(), rewardId, storeA, randomUUID(), now()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('rolls back idempotence, audit and outbox when a mutation fails', async () => {
    const created = await gateway.create(createCommand());
    const rewardId = created.result.reward.id;
    const key = randomUUID();
    const before = await ownerPool.query<{ commands: string; events: string; audits: string }>(
      `SELECT
        (SELECT count(*) FROM idempotency_record WHERE tenant_id = $1)::text AS commands,
        (SELECT count(*) FROM outbox_event WHERE tenant_id = $1)::text AS events,
        (SELECT count(*) FROM audit_event WHERE tenant_id = $1)::text AS audits`,
      [tenantA],
    );
    await expect(
      gateway.updateStock({
        tenantId: tenantA,
        rewardId,
        storeId: storeB,
        expectedRevision: 0n,
        idempotencyKey: key,
        actorRef,
        requestId: randomUUID(),
        mode: 'BOUNDED',
        remainingQuantity: 5n,
        reason: null,
      }),
    ).rejects.toBeDefined();
    const after = await ownerPool.query<{ commands: string; events: string; audits: string }>(
      `SELECT
        (SELECT count(*) FROM idempotency_record WHERE tenant_id = $1)::text AS commands,
        (SELECT count(*) FROM outbox_event WHERE tenant_id = $1)::text AS events,
        (SELECT count(*) FROM audit_event WHERE tenant_id = $1)::text AS audits`,
      [tenantA],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('denies raw runtime mutation and cross-tenant foreign keys', async () => {
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `INSERT INTO reward(id, tenant_id, program_id, name, status, created_at, updated_at)
       VALUES($1,$2,$3,'raw','ACTIVE',$4,$4)`,
          [randomUUID(), tenantA, programA, now()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      ownerPool.query(
        `INSERT INTO reward_store_stock(
         id, tenant_id, reward_id, store_id, mode, remaining_quantity,
         reserved_quantity, revision, created_at, updated_at
       ) VALUES($1,$2,$3,$4,'BOUNDED',1,0,1,$5,$5)`,
        [randomUUID(), tenantA, randomUUID(), storeB, now()],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});
