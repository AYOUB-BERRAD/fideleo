import { randomUUID } from 'node:crypto';
import { counterVisitPolicy, type RecordActivityCommand } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway, type ActivityFailurePoint } from './activities';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid29-db-${randomUUID().slice(0, 8)}`;
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('PostgreSQL Activity earnings', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const gateway = new PostgresActivityCommandGateway(concurrencyPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantLate = randomUUID();
  const storeA = randomUUID();
  const storeSuspended = randomUUID();
  const storeB = randomUUID();
  const storeLate = randomUUID();
  const memberA = randomUUID();
  const memberSameSource = randomUUID();
  const memberConflicts = randomUUID();
  const memberIdempotency = randomUUID();
  const memberSuspended = randomUUID();
  const memberClosed = randomUUID();
  const memberB = randomUUID();
  const memberLate = randomUUID();
  const firstVisitMembers = Array.from({ length: 3 }, randomUUID);
  const rollbackMembers = Array.from({ length: 4 }, randomUUID);
  const programA = randomUUID();
  const versionA1 = randomUUID();
  const programB = randomUUID();
  const versionB1 = randomUUID();
  const programLate = randomUUID();
  const versionLate1 = randomUUID();
  const actorRef = `staff-membership:${randomUUID()}`;
  let historicalActivityId = '';

  function command(overrides: Partial<RecordActivityCommand> = {}): RecordActivityCommand {
    return {
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef,
      membershipId: memberA,
      storeId: storeA,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:${randomUUID()}`,
      occurredAt: new Date('2026-09-16T10:00:00.000Z'),
      observedMinor: null,
      currency: null,
      ...overrides,
    };
  }

  async function seedVersion(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    version: number;
    mode: 'POINTS' | 'VISITS';
    units: number;
    expected: number;
    publishedAt?: Date;
    effectiveFrom?: Date;
  }) {
    const publishedAt =
      input.publishedAt ?? new Date(`2026-09-16T0${input.version + 1}:00:00.000Z`);
    const effectiveFrom = input.effectiveFrom ?? publishedAt;
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, $4, $5, 'DRAFT', 'UTC', $6, NULL, $7, $7, NULL, NULL)`,
      [
        input.versionId,
        input.tenantId,
        input.programId,
        input.version,
        input.mode,
        effectiveFrom,
        publishedAt,
      ],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [
        randomUUID(),
        input.tenantId,
        input.versionId,
        input.mode === 'POINTS'
          ? { type: 'FIXED_POINTS', units: input.units }
          : { type: 'FIXED_VISIT' },
        publishedAt,
      ],
    );
    await withTenantTransaction(runtimePool, input.tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, $4, $5)', [
        input.tenantId,
        input.programId,
        input.versionId,
        input.expected,
        publishedAt,
      ]),
    );
  }

  beforeAll(async () => {
    const now = new Date('2026-09-16T00:00:00.000Z');
    for (const [tenantId, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
      [tenantLate, 'late'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [tenantId, `FID-29 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, now],
      );
    }
    for (const [id, tenantId, code, status] of [
      [storeA, tenantA, 'active-a', 'ACTIVE'],
      [storeSuspended, tenantA, 'suspended-a', 'SUSPENDED'],
      [storeB, tenantB, 'active-b', 'ACTIVE'],
      [storeLate, tenantLate, 'active-late', 'ACTIVE'],
    ]) {
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, google_review_url, hours,
           brand_config, version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, $4, 'UTC', $5, NULL, $6, NULL, 1, $7, $7, $8)`,
        [id, tenantId, code, code, status, hours, now, status === 'SUSPENDED' ? now : null],
      );
    }

    const memberships: Array<readonly [string, string, 'ACTIVE' | 'SUSPENDED' | 'CLOSED']> = [
      [memberA, tenantA, 'ACTIVE'],
      [memberSameSource, tenantA, 'ACTIVE'],
      [memberConflicts, tenantA, 'ACTIVE'],
      [memberIdempotency, tenantA, 'ACTIVE'],
      [memberSuspended, tenantA, 'SUSPENDED'],
      [memberClosed, tenantA, 'CLOSED'],
      [memberB, tenantB, 'ACTIVE'],
      [memberLate, tenantLate, 'ACTIVE'],
      ...firstVisitMembers.map((id) => [id, tenantA, 'ACTIVE'] as const),
      ...rollbackMembers.map((id) => [id, tenantA, 'ACTIVE'] as const),
    ];
    for (const [membershipId, tenantId, status] of memberships) {
      const customerId = randomUUID();
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at, status,
           created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${prefix}-${customerId}`, `${customerId}@example.test`, now],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, NULL)`,
        [
          membershipId,
          tenantId,
          customerId,
          status,
          now,
          status === 'SUSPENDED' ? now : null,
          status === 'CLOSED' ? now : null,
        ],
      );
    }

    for (const [tenantId, programId, name] of [
      [tenantA, programA, 'Points'],
      [tenantB, programB, 'Visits'],
      [tenantLate, programLate, 'Late points'],
    ]) {
      await ownerPool.query(
        `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
        [programId, tenantId, `${prefix}-${name}`, now],
      );
    }
    await seedVersion({
      tenantId: tenantA,
      programId: programA,
      versionId: versionA1,
      version: 1,
      mode: 'POINTS',
      units: 7,
      expected: 0,
    });
    await seedVersion({
      tenantId: tenantB,
      programId: programB,
      versionId: versionB1,
      version: 1,
      mode: 'VISITS',
      units: 1,
      expected: 0,
    });
    await seedVersion({
      tenantId: tenantLate,
      programId: programLate,
      versionId: versionLate1,
      version: 1,
      mode: 'POINTS',
      units: 7,
      expected: 0,
      publishedAt: new Date('2026-09-16T10:00:00.000Z'),
      effectiveFrom: new Date('2026-09-16T10:00:00.000Z'),
    });
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('records Staff POINTS and POS observations without using the amount in the fixed gain', async () => {
    const staff = await gateway.record(command({ sourceRef: `${prefix}:historical` }));
    historicalActivityId = staff.result.activityId;
    expect(staff).toMatchObject({
      replayed: false,
      result: { status: 'ACCEPTED', unit: 'POINTS', earnedQuantity: '7', balance: '7' },
    });
    const pos = await gateway.record(
      command({
        source: 'POS',
        kind: 'PURCHASE',
        sourceRef: `${prefix}:pos-large`,
        observedMinor: 9_007_199_254_740_993n,
        currency: 'MRU',
      }),
    );
    expect(pos.result).toMatchObject({ unit: 'POINTS', earnedQuantity: '7', balance: '14' });
    const persisted = await ownerPool.query<{ observed_minor: string }>(
      'SELECT observed_minor FROM activity WHERE id = $1',
      [pos.result.activityId],
    );
    expect(persisted.rows[0]?.observed_minor).toBe('9007199254740993');

    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `SELECT fideleo_insert_accepted_activity(
             $1, $2, $3, $4, $5, 'VISIT', 'STAFF', $6, $7, $8, NULL, NULL, 'POINTS', 8
           )`,
          [
            randomUUID(),
            tenantA,
            memberA,
            storeA,
            versionA1,
            `${prefix}:forged-gain`,
            new Date('2026-09-16T10:00:00.000Z'),
            new Date('2026-09-16T10:00:01.000Z'),
          ],
        ),
      ),
    ).rejects.toMatchObject({ code: 'P2901' });

    const visit = await gateway.record(
      command({
        tenantId: tenantB,
        membershipId: memberB,
        storeId: storeB,
        sourceRef: `${prefix}:visit-b`,
      }),
    );
    expect(visit.result).toMatchObject({ unit: 'VISITS', earnedQuantity: '1', balance: '1' });
  });

  it('uses the historical publication interval for a late-arriving POS Activity', async () => {
    const versionLate2 = randomUUID();
    const versionLate3 = randomUUID();
    const sourceRef = `${prefix}:late-pos`;
    const lateCommand = command({
      tenantId: tenantLate,
      membershipId: memberLate,
      storeId: storeLate,
      source: 'POS',
      kind: 'PURCHASE',
      sourceRef,
      occurredAt: new Date('2026-09-16T10:30:00.000Z'),
      observedMinor: 12_345n,
      currency: 'EUR',
    });

    await seedVersion({
      tenantId: tenantLate,
      programId: programLate,
      versionId: versionLate2,
      version: 2,
      mode: 'POINTS',
      units: 11,
      expected: 1,
      publishedAt: new Date('2026-09-16T11:00:00.000Z'),
      effectiveFrom: new Date('2026-09-16T11:15:00.000Z'),
    });
    expect(
      (
        await ownerPool.query<{ status: string; retired_at: Date }>(
          'SELECT status, retired_at FROM program_version WHERE id = $1',
          [versionLate1],
        )
      ).rows,
    ).toEqual([{ status: 'RETIRED', retired_at: new Date('2026-09-16T11:00:00.000Z') }]);

    const late = await gateway.record(lateCommand);
    expect(late).toMatchObject({
      replayed: false,
      result: {
        status: 'ACCEPTED',
        programVersionId: versionLate1,
        earnedQuantity: '7',
        balance: '7',
      },
    });
    const lateArtifacts = await ownerPool.query<{
      activities: string;
      credits: string;
      events: string;
      program_version_id: string;
      earned_quantity: string;
      balance: string;
    }>(
      `SELECT count(DISTINCT activity.id)::text AS activities,
              count(DISTINCT entry.id)::text AS credits,
              count(DISTINCT event.id)::text AS events,
              activity.program_version_id::text AS program_version_id,
              activity.earned_quantity::text AS earned_quantity,
              account.balance::text AS balance
       FROM activity
       JOIN program_version version ON version.id = activity.program_version_id
       JOIN loyalty_account account
         ON account.tenant_id = activity.tenant_id
        AND account.membership_id = activity.membership_id
        AND account.program_id = version.program_id
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id = activity.tenant_id
        AND entry.account_id = account.id
        AND entry.entry_kind = 'CREDIT'
        AND entry.quantity = 7
        AND entry.source_key = 'activity:' || activity.id::text
       LEFT JOIN outbox_event event
         ON event.tenant_id = activity.tenant_id
        AND event.aggregate_type = 'activity'
        AND event.aggregate_id = activity.id
        AND event.event_type = 'activity.accepted'
       WHERE activity.tenant_id = $1 AND activity.source = 'POS' AND activity.source_ref = $2
       GROUP BY activity.program_version_id, activity.earned_quantity, account.balance`,
      [tenantLate, sourceRef],
    );
    expect(lateArtifacts.rows).toEqual([
      {
        activities: '1',
        credits: '1',
        events: '1',
        program_version_id: versionLate1,
        earned_quantity: '7',
        balance: '7',
      },
    ]);

    await expect(
      gateway.record(
        command({
          tenantId: tenantLate,
          membershipId: memberLate,
          storeId: storeLate,
          sourceRef: `${prefix}:before-published-at`,
          occurredAt: new Date('2026-09-16T09:59:59.999Z'),
        }),
      ),
    ).rejects.toMatchObject({ code: 'PROGRAM_VERSION_NOT_AVAILABLE' });

    const justBeforeRetirement = await gateway.record(
      command({
        tenantId: tenantLate,
        membershipId: memberLate,
        storeId: storeLate,
        sourceRef: `${prefix}:before-retired-at`,
        occurredAt: new Date('2026-09-16T10:59:59.999Z'),
      }),
    );
    expect(justBeforeRetirement.result).toMatchObject({
      programVersionId: versionLate1,
      earnedQuantity: '7',
    });

    await expect(
      gateway.record(
        command({
          tenantId: tenantLate,
          membershipId: memberLate,
          storeId: storeLate,
          sourceRef: `${prefix}:at-retired-at`,
          occurredAt: new Date('2026-09-16T11:00:00.000Z'),
        }),
      ),
    ).rejects.toMatchObject({ code: 'PROGRAM_VERSION_NOT_AVAILABLE' });
    await expect(
      gateway.record(
        command({
          tenantId: tenantLate,
          membershipId: memberLate,
          storeId: storeLate,
          sourceRef: `${prefix}:before-next-effective-from`,
          occurredAt: new Date('2026-09-16T11:14:59.999Z'),
        }),
      ),
    ).rejects.toMatchObject({ code: 'PROGRAM_VERSION_NOT_AVAILABLE' });

    await expect(
      withTenantTransaction(runtimePool, tenantLate, (client) =>
        client.query(
          `SELECT fideleo_insert_accepted_activity(
             $1, $2, $3, $4, $5, 'VISIT', 'STAFF', $6, $7, $8, NULL, NULL, 'POINTS', 7
           )`,
          [
            randomUUID(),
            tenantLate,
            memberLate,
            storeLate,
            versionLate1,
            `${prefix}:sql-at-retired-at`,
            new Date('2026-09-16T11:00:00.000Z'),
            new Date('2026-09-16T11:00:01.000Z'),
          ],
        ),
      ),
    ).rejects.toMatchObject({ code: 'P2904' });

    const nextEffective = await gateway.record(
      command({
        tenantId: tenantLate,
        membershipId: memberLate,
        storeId: storeLate,
        sourceRef: `${prefix}:next-effective-from`,
        occurredAt: new Date('2026-09-16T11:15:00.000Z'),
      }),
    );
    expect(nextEffective.result).toMatchObject({
      programVersionId: versionLate2,
      earnedQuantity: '11',
    });

    await seedVersion({
      tenantId: tenantLate,
      programId: programLate,
      versionId: versionLate3,
      version: 3,
      mode: 'POINTS',
      units: 13,
      expected: 2,
      publishedAt: new Date('2026-09-16T12:00:00.000Z'),
      effectiveFrom: new Date('2026-09-16T12:00:00.000Z'),
    });
    const replay = await gateway.record({
      ...lateCommand,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    });
    expect(replay).toEqual({ replayed: true, result: late.result });
    expect(
      (
        await ownerPool.query(
          `SELECT
             count(DISTINCT activity.id)::text AS activities,
             count(DISTINCT entry.id)::text AS credits,
             count(DISTINCT event.id)::text AS events
           FROM activity
           LEFT JOIN ledger_entry entry ON entry.source_key = 'activity:' || activity.id::text
           LEFT JOIN outbox_event event
             ON event.aggregate_type = 'activity'
            AND event.aggregate_id = activity.id
            AND event.event_type = 'activity.accepted'
           WHERE activity.tenant_id = $1 AND activity.source = 'POS' AND activity.source_ref = $2`,
          [tenantLate, sourceRef],
        )
      ).rows,
    ).toEqual([{ activities: '1', credits: '1', events: '1' }]);
  });

  it('serializes 12 calls for one durable source into one Activity, credit and logical event', async () => {
    const sourceRef = `${prefix}:same-source-12`;
    const tenantBBefore = await ownerPool.query(
      `SELECT activity.id, account.balance::text AS balance
       FROM activity
       JOIN program_version version ON version.id = activity.program_version_id
       JOIN loyalty_account account
         ON account.membership_id = activity.membership_id AND account.program_id = version.program_id
       WHERE activity.tenant_id = $1 ORDER BY activity.id`,
      [tenantB],
    );
    const calls = await Promise.all(
      Array.from({ length: 12 }, () =>
        gateway.record(command({ membershipId: memberSameSource, sourceRef })),
      ),
    );
    expect(new Set(calls.map(({ result }) => result.activityId)).size).toBe(1);
    expect(new Set(calls.map(({ result }) => result.ledgerEntryId)).size).toBe(1);
    const aggregate = await ownerPool.query<{
      activities: string;
      entries: string;
      events: string;
      deliveries: string;
      balance: string;
    }>(
      `SELECT count(DISTINCT activity.id)::text AS activities,
              count(DISTINCT entry.id)::text AS entries,
              count(DISTINCT event.id)::text AS events,
              count(DISTINCT delivery.id)::text AS deliveries,
              account.balance::text AS balance
       FROM activity
       JOIN program_version version ON version.id = activity.program_version_id
       JOIN loyalty_account account
         ON account.tenant_id = activity.tenant_id
        AND account.membership_id = activity.membership_id
        AND account.program_id = version.program_id
       JOIN ledger_entry entry
         ON entry.account_id = account.id AND entry.source_key = 'activity:' || activity.id::text
       JOIN outbox_event event ON event.aggregate_id = activity.id
       LEFT JOIN outbox_delivery delivery ON delivery.event_id = event.id
       WHERE activity.tenant_id = $1 AND activity.source = 'STAFF' AND activity.source_ref = $2
       GROUP BY account.balance`,
      [tenantA, sourceRef],
    );
    expect(aggregate.rows).toEqual([
      { activities: '1', entries: '1', events: '1', deliveries: '0', balance: '7' },
    ]);
    const tenantBAfter = await ownerPool.query(
      `SELECT activity.id, account.balance::text AS balance
       FROM activity
       JOIN program_version version ON version.id = activity.program_version_id
       JOIN loyalty_account account
         ON account.membership_id = activity.membership_id AND account.program_id = version.program_id
       WHERE activity.tenant_id = $1 ORDER BY activity.id`,
      [tenantB],
    );
    expect(tenantBAfter.rows).toEqual(tenantBBefore.rows);
  });

  it('allows one winner among 12 different contents for one source and leaves no corruption', async () => {
    const sourceRef = `${prefix}:conflicting-source-12`;
    const settled = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        gateway.record(
          command({
            membershipId: memberConflicts,
            source: 'POS',
            kind: 'PURCHASE',
            sourceRef,
            observedMinor: BigInt(index + 1),
            currency: 'EUR',
          }),
        ),
      ),
    );
    expect(settled.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = settled.filter(({ status }) => status === 'rejected');
    expect(rejected).toHaveLength(11);
    expect(
      rejected.every(
        (item) => item.status === 'rejected' && item.reason.code === 'ACTIVITY_SOURCE_CONFLICT',
      ),
    ).toBe(true);
    const counts = await ownerPool.query<{
      activities: string;
      entries: string;
      events: string;
      balance: string;
    }>(
      `SELECT count(DISTINCT activity.id)::text AS activities,
              count(DISTINCT entry.id)::text AS entries,
              count(DISTINCT event.id)::text AS events,
              max(account.balance)::text AS balance
       FROM activity
       JOIN program_version version ON version.id = activity.program_version_id
       JOIN loyalty_account account ON account.membership_id = activity.membership_id AND account.program_id = version.program_id
       JOIN ledger_entry entry ON entry.source_key = 'activity:' || activity.id::text
       JOIN outbox_event event ON event.aggregate_id = activity.id
       WHERE activity.tenant_id = $1 AND activity.source_ref = $2`,
      [tenantA, sourceRef],
    );
    expect(counts.rows).toEqual([{ activities: '1', entries: '1', events: '1', balance: '7' }]);
  }, 20_000);

  it('keeps HTTP idempotency distinct from durable source uniqueness under 12 calls', async () => {
    const same = command({ membershipId: memberIdempotency, sourceRef: `${prefix}:idem-same` });
    const sameResults = await Promise.all(Array.from({ length: 12 }, () => gateway.record(same)));
    expect(new Set(sameResults.map(({ result }) => result.activityId)).size).toBe(1);

    const sharedKey = randomUUID();
    const different = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        gateway.record(
          command({
            idempotencyKey: sharedKey,
            membershipId: memberIdempotency,
            sourceRef: `${prefix}:idem-different-${index}`,
          }),
        ),
      ),
    );
    expect(different.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(
      different.filter(
        (item) => item.status === 'rejected' && item.reason.code === 'IDEMPOTENCY_KEY_REUSED',
      ),
    ).toHaveLength(11);
  }, 20_000);

  it('replays retired version N purely after publishing N+1 with a different gain', async () => {
    const versionA2 = randomUUID();
    await seedVersion({
      tenantId: tenantA,
      programId: programA,
      versionId: versionA2,
      version: 2,
      mode: 'POINTS',
      units: 11,
      expected: 1,
    });
    const before = await ownerPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM ledger_entry WHERE source_key = $1',
      [`activity:${historicalActivityId}`],
    );
    await expect(gateway.explainHistorical(tenantA, historicalActivityId)).resolves.toEqual({
      unit: 'POINTS',
      earnedQuantity: '7',
    });
    const after = await ownerPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM ledger_entry WHERE source_key = $1',
      [`activity:${historicalActivityId}`],
    );
    expect(after.rows).toEqual(before.rows);
    expect(
      (await ownerPool.query('SELECT status FROM program_version WHERE id = $1', [versionA1])).rows,
    ).toEqual([{ status: 'RETIRED' }]);
  });

  it('rolls back every command artifact at four transaction failure points', async () => {
    const points: ActivityFailurePoint[] = [
      'after-activity',
      'after-account',
      'after-ledger',
      'after-outbox',
    ];
    for (const [index, point] of points.entries()) {
      const sourceRef = `${prefix}:rollback-${point}`;
      const key = `rollback-${point}`;
      const failing = new PostgresActivityCommandGateway(
        concurrencyPool,
        () => new Date(),
        randomUUID,
        async (reached) => {
          if (reached === point) throw new Error(`forced ${point}`);
        },
      );
      await expect(
        failing.record(
          command({
            membershipId: rollbackMembers[index],
            sourceRef,
            idempotencyKey: key,
            occurredAt: new Date('2026-09-16T10:00:00.000Z'),
          }),
        ),
      ).rejects.toThrow(`forced ${point}`);
      const artifacts = await ownerPool.query<{
        activities: string;
        accounts: string;
        entries: string;
        idempotency: string;
        events: string;
        deliveries: string;
      }>(
        `SELECT
          (SELECT count(*) FROM activity WHERE source_ref = $1)::text AS activities,
          (SELECT count(*) FROM loyalty_account WHERE membership_id = $2)::text AS accounts,
          (SELECT count(*) FROM ledger_entry entry
             JOIN loyalty_account account ON account.id = entry.account_id
             WHERE account.membership_id = $2)::text AS entries,
          (SELECT count(*) FROM idempotency_record WHERE idempotency_key LIKE '%' || $3)::text AS idempotency,
          (SELECT count(*) FROM outbox_event
             WHERE event_type = 'activity.accepted'
               AND payload ->> 'membershipId' = $2::text)::text AS events,
          (SELECT count(*) FROM outbox_delivery delivery
             JOIN outbox_event event ON event.id = delivery.event_id
             WHERE event.event_type = 'activity.accepted'
               AND event.payload ->> 'membershipId' = $2::text)::text AS deliveries`,
        [sourceRef, rollbackMembers[index], key],
      );
      expect(artifacts.rows[0]).toMatchObject({
        activities: '0',
        accounts: '0',
        entries: '0',
        idempotency: '0',
        events: '0',
        deliveries: '0',
      });
    }
  });

  it('rejects inactive Memberships, suspended stores and unavailable program dates', async () => {
    await expect(gateway.record(command({ membershipId: memberSuspended }))).rejects.toMatchObject({
      code: 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE',
    });
    await expect(gateway.record(command({ membershipId: memberClosed }))).rejects.toMatchObject({
      code: 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE',
    });
    await expect(gateway.record(command({ storeId: storeSuspended }))).rejects.toMatchObject({
      code: 'STORE_NOT_OPERATIONAL',
    });
    await expect(
      gateway.record(command({ occurredAt: new Date('2026-09-15T00:00:00.000Z') })),
    ).rejects.toMatchObject({ code: 'PROGRAM_VERSION_NOT_AVAILABLE' });
  });

  it('records simultaneous first visits of different Customers without a deadlock (FID-103)', async () => {
    const waiting: Array<() => void> = [];
    // Les deux transactions tiennent le programme avant de créer chacune leur compte.
    const together = () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === firstVisitMembers.length) waiting.forEach((release) => release());
      });
    let attempts = 0;
    const counter = new PostgresActivityCommandGateway(
      concurrencyPool,
      undefined,
      undefined,
      async (point) => {
        if (point !== 'after-activity') return;
        attempts += 1;
        if (attempts <= firstVisitMembers.length) await together();
      },
    );
    const results = await Promise.all(
      firstVisitMembers.map((membershipId) =>
        counter.record(command({ membershipId, occurredAt: new Date() })),
      ),
    );
    expect(results.map(({ replayed }) => replayed)).toEqual([false, false, false]);
    expect(attempts).toBe(firstVisitMembers.length);
  });

  it('counts one counter visit per 10 minutes and survives a wrong device clock (FID-103)', async () => {
    // Après les autres passages de ce fichier, enregistrés à l'heure réelle.
    const start = Date.now() + 24 * 60 * 60_000;
    const minute = 60_000;
    let clock = start;
    const counter = new PostgresActivityCommandGateway(
      concurrencyPool,
      () => new Date(clock),
      undefined,
      undefined,
      counterVisitPolicy,
    );
    const visit = (occurredAt: number, overrides: Partial<RecordActivityCommand> = {}) =>
      command({
        membershipId: memberIdempotency,
        occurredAt: new Date(occurredAt),
        ...overrides,
      });

    // Deux caisses appuient en même temps : un seul gain.
    const pair = await Promise.allSettled([
      counter.record(visit(start)),
      counter.record(visit(start)),
    ]);
    const accepted = pair.flatMap((entry) => (entry.status === 'fulfilled' ? [entry.value] : []));
    expect(accepted, JSON.stringify(pair)).toHaveLength(1);
    expect(pair.find((entry) => entry.status === 'rejected')).toMatchObject({
      reason: { code: 'ACTIVITY_VISIT_TOO_SOON' },
    });
    clock = start + 9 * minute;
    await expect(counter.record(visit(clock))).rejects.toMatchObject({
      code: 'ACTIVITY_VISIT_TOO_SOON',
    });
    // Un passage annulé par un Manager ne bloque pas le bon passage.
    await new PostgresLoyaltyAdjustmentCommandGateway(
      concurrencyPool,
      () => new Date(clock),
    ).record({
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef,
      activityId: accepted[0]!.result.activityId,
      kind: 'CORRECTION',
      sourceRef: `${prefix}:correction`,
      quantity: BigInt(accepted[0]!.result.earnedQuantity),
      reason: 'Erreur de saisie',
    });
    await expect(counter.record(visit(clock))).resolves.toMatchObject({ replayed: false });

    // Tablette en avance d'une heure : passage accepté à l'heure du serveur, et rejouable.
    clock = start + 30 * minute;
    const ahead = visit(clock + 60 * minute);
    const recorded = await counter.record(ahead);
    expect(recorded.result.occurredAt).toBe(new Date(clock).toISOString());
    await expect(counter.record(ahead)).resolves.toEqual({ ...recorded, replayed: true });
    await expect(counter.record({ ...ahead, idempotencyKey: randomUUID() })).resolves.toEqual({
      ...recorded,
      replayed: true,
    });

    // Passage gardé hors ligne : accepté le lendemain, refusé au-delà.
    clock = start + 24 * 60 * minute;
    await expect(counter.record(visit(start - 30 * minute))).resolves.toMatchObject({
      replayed: false,
    });
    for (const occurredAt of [clock - 26 * 60 * minute, clock + 25 * 60 * minute])
      await expect(counter.record(visit(occurredAt))).rejects.toMatchObject({
        code: 'ACTIVITY_INVALID',
      });
  });

  it('enforces Activity RLS, composite FKs, immutability and pool cleanup after rollback', async () => {
    expect((await runtimePool.query('SELECT id FROM activity')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      expect(
        (await client.query('SELECT id FROM activity WHERE tenant_id = $1', [tenantA])).rows,
      ).toEqual([]);
    });
    const customer = await ownerPool.query<{ customer_id: string }>(
      'SELECT customer_id FROM membership WHERE id = $1',
      [memberA],
    );
    await withCustomerTenantTransaction(
      runtimePool,
      customer.rows[0]!.customer_id,
      tenantA,
      async (client) => expect((await client.query('SELECT id FROM activity')).rows).toEqual([]),
    );
    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        expect((await client.query('SELECT id FROM activity')).rowCount).toBeGreaterThan(0);
        throw new Error('rollback context');
      }),
    ).rejects.toThrow('rollback context');
    expect((await runtimePool.query('SELECT id FROM activity')).rows).toEqual([]);

    await expect(
      ownerPool.query(
        `INSERT INTO activity (
           id, tenant_id, membership_id, store_id, program_version_id, kind, source, source_ref,
           occurred_at, received_at, status, observed_minor, currency, unit, earned_quantity
         ) VALUES ($1, $2, $3, $4, $5, 'VISIT', 'STAFF', $6, now(), now(), 'ACCEPTED', NULL, NULL, 'POINTS', 1)`,
        [randomUUID(), tenantA, memberB, storeA, versionA1, `${prefix}:cross-tenant`],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'activity_membership_fkey' });
    await expect(
      ownerPool.query(
        `INSERT INTO activity (
           id, tenant_id, membership_id, store_id, program_version_id, kind, source, source_ref,
           occurred_at, received_at, status, observed_minor, currency, unit, earned_quantity
         ) VALUES ($1, $2, $3, $4, $5, 'VISIT', 'STAFF', $6, now(), now(), 'ACCEPTED', NULL, NULL, 'POINTS', 1)`,
        [randomUUID(), tenantA, memberA, storeB, versionA1, `${prefix}:cross-tenant-store`],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'activity_store_fkey' });
    await expect(
      ownerPool.query(
        `INSERT INTO activity (
           id, tenant_id, membership_id, store_id, program_version_id, kind, source, source_ref,
           occurred_at, received_at, status, observed_minor, currency, unit, earned_quantity
         ) VALUES ($1, $2, $3, $4, $5, 'VISIT', 'STAFF', $6, now(), now(), 'ACCEPTED', NULL, NULL, 'VISITS', 1)`,
        [randomUUID(), tenantA, memberA, storeA, versionB1, `${prefix}:cross-tenant-version`],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'activity_program_version_fkey' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE activity SET source_ref = source_ref || $1 WHERE id = $2', [
          'x',
          historicalActivityId,
        ]),
      ),
    ).rejects.toBeTruthy();
    await expect(runtimePool.query('TRUNCATE activity')).rejects.toMatchObject({ code: '42501' });

    const relation = await ownerPool.query<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'activity'`);
    expect(relation.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const privileges = await ownerPool.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'fideleo_app' AND table_name = 'activity' ORDER BY privilege_type`,
    );
    expect(privileges.rows).toEqual([{ privilege_type: 'SELECT' }]);
  });
});
