import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { PostgresRewardCatalogGateway } from './rewards';
import { PostgresTierGateway, PostgresTierReevaluationProcessor } from './tiers';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const prefix = `fid42-${randomUUID().slice(0, 8)}`;
const base = new Date('2025-09-25T10:00:00.000Z');

describe('PostgreSQL historized loyalty tiers', () => {
  const runtime = new Pool({ connectionString: runtimeUrl, max: 12 });
  const owner = new Pool({ connectionString: migrationUrl });
  const worker = new Pool({ connectionString: workerUrl, max: 4 });
  let tick = base.getTime();
  const now = () => new Date(++tick);
  const tiers = new PostgresTierGateway(runtime, now);
  const activities = new PostgresActivityCommandGateway(runtime, now, randomUUID);
  const adjustments = new PostgresLoyaltyAdjustmentCommandGateway(runtime, now, randomUUID);
  const rewards = new PostgresRewardCatalogGateway(runtime, now, randomUUID);
  const tierReevaluations = new PostgresTierReevaluationProcessor(worker);
  const tenantA = randomUUID(),
    tenantB = randomUUID(),
    customerA = randomUUID(),
    customerB = randomUUID();
  const membershipA = randomUUID(),
    membershipB = randomUUID(),
    programA = randomUUID(),
    baselineVersionA = randomUUID(),
    versionA = randomUUID();
  const storeA = randomUUID(),
    actor = `staff-membership:${randomUUID()}`;
  let silverId = '',
    goldId = '',
    rewardId = '',
    rewardVersionId = '',
    activityId = '';

  const createMembership = async (suffix: string) => {
    const customerId = randomUUID();
    const membershipId = randomUUID();
    await owner.query(
      `INSERT INTO customer(
         id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
       ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, `${prefix}-${suffix}`, `${prefix}-${suffix}@example.test`, base],
    );
    await owner.query(
      `INSERT INTO membership(
         id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at
       ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantA, customerId, base],
    );
    return membershipId;
  };

  beforeAll(async () => {
    for (const [tenant, customer, membership, suffix] of [
      [tenantA, customerA, membershipA, 'a'],
      [tenantB, customerB, membershipB, 'b'],
    ] as const) {
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
        VALUES($1,$2,$3,'ACTIVE','fr-FR',$4,$5,$5,NULL)`,
        [tenant, `FID42 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, base],
      );
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
        VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [customer, `${prefix}-${suffix}`, `${prefix}-${suffix}@example.test`, base],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
        VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [membership, tenant, customer, base],
      );
    }
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,brand_config,version,created_at,updated_at,suspended_at)
      VALUES($1,$2,'Tier store',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        storeA,
        tenantA,
        `${prefix}-store`,
        {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
        base,
      ],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'Tier program','ACTIVE',$3,$3)`,
      [programA, tenantA, base],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,expires_after_days,created_at,updated_at,published_at,retired_at)
      VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$5,NULL,$5,$5,NULL,NULL),
            ($4,$2,$3,2,'POINTS','DRAFT','UTC',$5,NULL,$5,$5,NULL,NULL)`,
      [baselineVersionA, tenantA, programA, versionA, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
      VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$5,$6,$6),
            ($4,$2,$7,1,'QUALIFYING_ACTIVITY',$5,$6,$6)`,
      [
        randomUUID(),
        tenantA,
        baselineVersionA,
        randomUUID(),
        { type: 'FIXED_POINTS', units: 500 },
        base,
        versionA,
      ],
    );
    await withTenantTransaction(runtime, tenantA, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantA,
        programA,
        baselineVersionA,
        base,
      ]),
    );
    const reward = await rewards.create({
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
      programId: programA,
      name: 'Tier welcome',
      unit: 'POINTS',
      description: 'Gold welcome',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
    });
    rewardId = reward.result.reward.id;
    rewardVersionId = reward.result.versions[0]!.id;
    await rewards.publish({
      tenantId: tenantA,
      rewardId: reward.result.reward.id,
      versionId: rewardVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    silverId = randomUUID();
    goldId = randomUUID();
    await tiers.replaceDefinitions({
      tenantId: tenantA,
      programId: programA,
      versionId: versionA,
      definitions: [
        {
          id: silverId,
          tenantId: tenantA,
          programVersionId: versionA,
          rank: 1,
          name: 'Silver',
          threshold: 100n,
          windowDays: 365,
          benefits: [],
        },
        {
          id: goldId,
          tenantId: tenantA,
          programVersionId: versionA,
          rank: 2,
          name: 'Gold',
          threshold: 500n,
          windowDays: 365,
          benefits: [{ type: 'REWARD_GRANT', rewardVersionId, expiresAfterDays: null }],
        },
      ],
    });
    await withTenantTransaction(runtime, tenantA, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        tenantA,
        programA,
        versionA,
        base,
      ]),
    );
  });
  afterAll(async () => {
    await Promise.all([runtime.end(), owner.end(), worker.end()]);
  });

  it('assigns Gold from Activity units, emits one event and grants one benefit', async () => {
    const result = await activities.record({
      tenantId: tenantA,
      membershipId: membershipA,
      storeId: storeA,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:activity`,
      occurredAt: new Date('2025-09-25T10:00:00.000Z'),
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    activityId = result.result.activityId;
    const view = await tiers.getBusiness(tenantA, membershipA, now());
    expect(view.qualifyingUnits).toBe(500n);
    expect(view.current?.id).toBe(goldId);
    const proof = await owner.query<{ assignments: string; events: string; grants: string }>(
      `SELECT
      (SELECT count(*) FROM tier_assignment WHERE tenant_id=$1 AND membership_id=$2)::text assignments,
      (SELECT count(*) FROM outbox_event
       WHERE tenant_id=$1 AND event_type='tier.changed' AND aggregate_id=$2)::text events,
      (SELECT count(*) FROM reward_grant WHERE tenant_id=$1 AND membership_id=$2 AND source_type='TIER')::text grants`,
      [tenantA, membershipA],
    );
    expect(proof.rows[0]).toEqual({ assignments: '1', events: '1', grants: '1' });
  });

  it('grants the frozen RewardVersion after it is retired and remains replay-safe', async () => {
    const draft = await rewards.createDraft({
      tenantId: tenantA,
      rewardId,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
      unit: 'POINTS',
      description: 'Gold welcome V2',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
    });
    const rewardV2 = draft.result.versions.find((version) => version.status === 'DRAFT')!;
    await rewards.publish({
      tenantId: tenantA,
      rewardId,
      versionId: rewardV2.id,
      expectedPublishedVersion: 1,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    const frozen = await owner.query<{ status: string }>(
      'SELECT status FROM reward_version WHERE tenant_id=$1 AND id=$2',
      [tenantA, rewardVersionId],
    );
    expect(frozen.rows[0]?.status).toBe('RETIRED');

    const membershipId = await createMembership('frozen-benefit');
    const command = {
      tenantId: tenantA,
      membershipId,
      storeId: storeA,
      kind: 'VISIT' as const,
      source: 'STAFF' as const,
      sourceRef: `${prefix}:frozen-benefit`,
      occurredAt: base,
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    };
    const recorded = await activities.record(command);
    await activities.record(command);

    const proof = await owner.query<{
      activities: string;
      assignments: string;
      grants: string;
      grant_audits: string;
      grant_events: string;
      tier_events: string;
      reward_version_id: string;
    }>(
      `SELECT
         (SELECT count(*) FROM activity
          WHERE tenant_id=$1 AND id=$3)::text AS activities,
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND tier_definition_id=$4)::text AS assignments,
         (SELECT count(*) FROM reward_grant
          WHERE tenant_id=$1 AND membership_id=$2 AND source_type='TIER')::text AS grants,
         (SELECT count(*) FROM audit_event
          WHERE tenant_id=$1 AND action='reward.granted'
            AND details->>'membershipId'=$2::text)::text AS grant_audits,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND event_type='reward.granted'
            AND payload->>'membershipId'=$2::text)::text AS grant_events,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND event_type='tier.changed'
            AND payload->>'membershipId'=$2::text)::text AS tier_events,
         (SELECT reward_version_id::text FROM reward_grant
          WHERE tenant_id=$1 AND membership_id=$2 AND source_type='TIER') AS reward_version_id`,
      [tenantA, membershipId, recorded.result.activityId, goldId],
    );
    expect(proof.rows[0]).toEqual({
      activities: '1',
      assignments: '1',
      grants: '1',
      grant_audits: '1',
      grant_events: '1',
      tier_events: '1',
      reward_version_id: rewardVersionId,
    });
  });

  it('blocks archiving a Reward promised by an applicable published tier', async () => {
    const snapshot = await rewards.getBusiness(tenantA, rewardId);
    await expect(
      rewards.archive({
        tenantId: tenantA,
        rewardId,
        expectedRevision: snapshot!.reward.revision,
        idempotencyKey: randomUUID(),
        actorRef: actor,
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'REWARD_VERSION_PROTECTED' });
    expect((await rewards.getBusiness(tenantA, rewardId))?.reward.status).toBe('ACTIVE');
  });

  it('downgrades after RETURN, preserves history, and replay creates no duplicate', async () => {
    const command = {
      tenantId: tenantA,
      activityId,
      kind: 'RETURN' as const,
      sourceRef: `${prefix}:return`,
      quantity: 200n,
      reason: 'retour partiel',
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    };
    await adjustments.record(command);
    await adjustments.record(command);
    const view = await tiers.getBusiness(tenantA, membershipA, now());
    expect(view.qualifyingUnits).toBe(300n);
    expect(view.current?.id).toBe(silverId);
    expect(view.history).toHaveLength(2);
    expect(view.history.filter((item) => item.endsAt === null)).toHaveLength(1);
    const customerView = await tiers.getCustomer(customerA, membershipA, now());
    expect(customerView.history.map((item) => item.tierName)).toEqual(
      expect.arrayContaining(['Silver', 'Gold']),
    );
    const proof = await owner.query<{ events: string; grants: string }>(
      `SELECT
      (SELECT count(*) FROM outbox_event
       WHERE tenant_id=$1 AND event_type='tier.changed' AND aggregate_id=$2)::text events,
      (SELECT count(*) FROM reward_grant WHERE tenant_id=$1 AND membership_id=$2 AND source_type='TIER')::text grants`,
      [tenantA, membershipA],
    );
    expect(proof.rows[0]).toEqual({ events: '2', grants: '1' });
  });

  it('serializes concurrent reevaluations and keeps one active assignment', async () => {
    const closedAt = new Date('2025-09-25T10:00:00.500Z');
    const reevaluatedAt = new Date('2025-09-25T10:00:00.501Z');
    await owner.query(
      `UPDATE tier_assignment SET ends_at=$3
       WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL`,
      [tenantA, membershipA, closedAt],
    );
    await Promise.all(
      Array.from({ length: 10 }, () =>
        tiers.reevaluate({
          tenantId: tenantA,
          membershipId: membershipA,
          asOf: reevaluatedAt,
          actorRef: actor,
          requestId: randomUUID(),
        }),
      ),
    );
    const proof = await owner.query<{ active: string; events: string }>(
      `SELECT
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL)::text active,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND event_type='tier.changed' AND aggregate_id=$2)::text events`,
      [tenantA, membershipA],
    );
    expect(proof.rows[0]).toEqual({ active: '1', events: '3' });
  });

  it('is tenant isolated and published definitions are immutable', async () => {
    await expect(tiers.listDefinitions(tenantB, programA, versionA)).rejects.toMatchObject({
      code: 'TIER_PROGRAM_UNAVAILABLE',
    });
    await expect(
      tiers.replaceDefinitions({
        tenantId: tenantA,
        programId: programA,
        versionId: versionA,
        definitions: [],
      }),
    ).rejects.toMatchObject({ code: 'TIER_VERSION_IMMUTABLE' });
  });

  it('rejects invalid threshold ordering, duplicate ranks, and a second active assignment in PostgreSQL', async () => {
    const draftVersionId = randomUUID();
    await owner.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,3,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [draftVersionId, tenantA, programA, base],
    );
    const replace = (definitions: unknown[]) =>
      withTenantTransaction(runtime, tenantA, (client) =>
        client.query('SELECT fideleo_replace_tier_definitions($1,$2,$3,$4,$5)', [
          tenantA,
          programA,
          draftVersionId,
          JSON.stringify(definitions),
          base,
        ]),
      );
    const definition = (rank: number, threshold: string) => ({
      id: randomUUID(),
      rank,
      name: `Tier ${rank}`,
      threshold,
      windowDays: 365,
      benefits: { rewardGrants: [] },
    });
    await expect(replace([definition(1, '500'), definition(2, '300')])).rejects.toMatchObject({
      code: 'P4201',
    });
    await expect(replace([definition(1, '100'), definition(1, '200')])).rejects.toMatchObject({
      code: 'P4201',
    });
    await expect(
      replace([definition(2_147_483_647, '9223372036854775807')]),
    ).resolves.toBeDefined();
    await expect(replace([definition(2_147_483_648, '1')])).rejects.toMatchObject({
      code: 'P4201',
    });
    await expect(replace([definition(1, '9223372036854775808')])).rejects.toMatchObject({
      code: 'P4201',
    });
    await expect(
      owner.query(
        `INSERT INTO tier_assignment(
           id,tenant_id,membership_id,program_id,program_version_id,tier_definition_id,
           starts_at,ends_at,qualifying_units,created_at
         ) VALUES($1,$2,$3,$4,$5,$6,$7,NULL,300,$7)`,
        [randomUUID(), tenantA, membershipA, programA, versionA, silverId, base],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a published RewardVersion from another LoyaltyProgram', async () => {
    const programB = randomUUID();
    const versionB = randomUUID();
    const otherRewardId = randomUUID();
    const otherRewardVersionId = randomUUID();
    const crossVersionA = randomUUID();
    const programBDate = new Date(base.getTime() - 1_000);
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Other program','RETIRED',$3,$3)`,
      [programB, tenantA, programBDate],
    );
    await owner.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL),
               ($5,$2,$6,4,'POINTS','DRAFT','UTC',$7,NULL,$7,$7,NULL,NULL)`,
      [versionB, tenantA, programB, programBDate, crossVersionA, programA, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(
         id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at
       ) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5),
               ($6,$2,$7,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [
        randomUUID(),
        tenantA,
        versionB,
        { type: 'FIXED_POINTS', units: 500 },
        programBDate,
        randomUUID(),
        crossVersionA,
      ],
    );
    await owner.query(
      `UPDATE program_version
       SET status='PUBLISHED',published_at=$3,updated_at=$3
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, versionB, programBDate],
    );
    await owner.query(
      `INSERT INTO reward(
         id,tenant_id,program_id,name,status,revision,created_at,updated_at,archived_at
       ) VALUES($1,$2,$3,'Other program reward','ACTIVE',1,$4,$4,NULL)`,
      [otherRewardId, tenantA, programB, programBDate],
    );
    await owner.query(
      `INSERT INTO reward_version(
         id,tenant_id,reward_id,version,unit,status,description,cost_units,conditions,
         revision,valid_from,valid_to,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,1,'POINTS','DRAFT','Other program benefit',0,$4,1,$5,NULL,$5,$5,NULL,NULL)`,
      [otherRewardVersionId, tenantA, otherRewardId, { kind: 'ALWAYS' }, programBDate],
    );
    await owner.query(
      `UPDATE reward_version
       SET status='PUBLISHED',published_at=$3,updated_at=$3
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, otherRewardVersionId, programBDate],
    );
    await tiers.replaceDefinitions({
      tenantId: tenantA,
      programId: programA,
      versionId: crossVersionA,
      definitions: [
        {
          id: randomUUID(),
          tenantId: tenantA,
          programVersionId: crossVersionA,
          rank: 1,
          name: 'Invalid cross-program tier',
          threshold: 0n,
          windowDays: 365,
          benefits: [
            { type: 'REWARD_GRANT', rewardVersionId: otherRewardVersionId, expiresAfterDays: null },
          ],
        },
      ],
    });
    await expect(
      withTenantTransaction(runtime, tenantA, (client) =>
        client.query('SELECT fideleo_publish_program_version($1,$2,$3,2,$4)', [
          tenantA,
          programA,
          crossVersionA,
          now(),
        ]),
      ),
    ).rejects.toMatchObject({ code: 'P4201' });
  });

  it('materializes historical memberships through the bounded backfill cursor', async () => {
    const tenantId = randomUUID();
    const customerId = randomUUID();
    const membershipId = randomUUID();
    const programId = randomUUID();
    const versionId = randomUUID();
    const tierId = randomUUID();
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'Backfill tenant',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, `${prefix}-backfill`, { primaryColor: '#123ABC' }, base],
    );
    await owner.query(
      `INSERT INTO customer(
         id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
       ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, `${prefix}-backfill`, `${prefix}-backfill@example.test`, base],
    );
    await owner.query(
      `INSERT INTO membership(
         id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at
       ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, base],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Backfill program','ACTIVE',$3,$3)`,
      [programId, tenantId, base],
    );
    await owner.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [versionId, tenantId, programId, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(
         id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at
       ) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_POINTS', units: 1 }, base],
    );
    await owner.query(
      `INSERT INTO tier_definition(
         id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,
         created_at,updated_at
       ) VALUES($1,$2,$3,1,'Bronze',0,365,$4,$5,$5)`,
      [tierId, tenantId, versionId, { rewardGrants: [] }, base],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        versionId,
        base,
      ]),
    );

    await tierReevaluations.processDue(new Date(base.getTime() + 1_000), 100);
    const proof = await owner.query<{ active: string; events: string }>(
      `SELECT
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL)::text AS active,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type='tier.changed')::text AS events`,
      [tenantId, membershipId],
    );
    expect(proof.rows[0]).toEqual({ active: '1', events: '1' });
  });

  it('processes time-only window exits once across concurrent workers', async () => {
    const membershipId = await createMembership('worker-window');
    await activities.record({
      tenantId: tenantA,
      membershipId,
      storeId: storeA,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:worker-window`,
      occurredAt: base,
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    const dueAt = new Date(base.getTime() + 365 * 24 * 60 * 60 * 1000 + 1);
    await owner.query(
      'UPDATE tier_reevaluation_backfill SET completed=true,updated_at=$1 WHERE singleton',
      [dueAt],
    );
    await owner.query(
      `UPDATE tier_reevaluation_state
       SET next_reevaluation_at='2099-01-01T00:00:00Z'
       WHERE NOT (tenant_id=$1 AND membership_id=$2)`,
      [tenantA, membershipId],
    );

    const results = await Promise.all([
      tierReevaluations.processDue(dueAt, 25),
      tierReevaluations.processDue(dueAt, 25),
    ]);
    expect(results.reduce((sum, result) => sum + result.claimed, 0)).toBe(1);
    expect(results.reduce((sum, result) => sum + result.changed, 0)).toBe(1);

    const proof = await owner.query<{ active: string; history: string; events: string }>(
      `SELECT
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL)::text AS active,
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2)::text AS history,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND event_type='tier.changed' AND aggregate_id=$2)::text AS events`,
      [tenantA, membershipId],
    );
    expect(proof.rows[0]).toEqual({ active: '0', history: '1', events: '2' });
    expect((await tiers.getBusiness(tenantA, membershipId, dueAt)).current).toBeNull();
    await expect(tierReevaluations.processDue(dueAt, 25)).resolves.toEqual({
      claimed: 0,
      changed: 0,
    });
    await expect(worker.query('SELECT * FROM tier_reevaluation_state')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('downgrades when the source Activity exits the inclusive 365-day window and rebuild converges', async () => {
    const asOf = new Date('2026-09-25T10:00:00.001Z');
    const first = await tiers.reevaluate({
      tenantId: tenantA,
      membershipId: membershipA,
      asOf,
      actorRef: actor,
      requestId: randomUUID(),
    });
    const replay = await tiers.reevaluate({
      tenantId: tenantA,
      membershipId: membershipA,
      asOf,
      actorRef: actor,
      requestId: randomUUID(),
    });
    expect(first).toMatchObject({ changed: true, tierDefinitionId: null, qualifyingUnits: 0n });
    expect(replay).toMatchObject({ changed: false, tierDefinitionId: null, qualifyingUnits: 0n });
  });

  it('closes the previous assignment when a published version has no tiers', async () => {
    const tenantId = randomUUID();
    const customerId = randomUUID();
    const membershipId = randomUUID();
    const programId = randomUUID();
    const versionV1 = randomUUID();
    const versionV2 = randomUUID();
    const bronzeId = randomUUID();
    const publishedV1At = new Date(base.getTime() + 10_000);
    const publishedV2At = new Date(base.getTime() + 20_000);
    const processedV2At = new Date(base.getTime() + 20_001);

    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'No-tier tenant',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, `${prefix}-no-tier`, { primaryColor: '#123ABC' }, base],
    );
    await owner.query(
      `INSERT INTO customer(
         id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
       ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, `${prefix}-no-tier`, `${prefix}-no-tier@example.test`, base],
    );
    await owner.query(
      `INSERT INTO membership(
         id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at
       ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, base],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'No-tier program','ACTIVE',$3,$3)`,
      [programId, tenantId, base],
    );
    await owner.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL),
               ($5,$2,$3,2,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [versionV1, tenantId, programId, base, versionV2],
    );
    await owner.query(
      `INSERT INTO earning_rule(
         id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at
       ) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5),
               ($6,$2,$7,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [
        randomUUID(),
        tenantId,
        versionV1,
        { type: 'FIXED_POINTS', units: 1 },
        base,
        randomUUID(),
        versionV2,
      ],
    );
    await owner.query(
      `INSERT INTO tier_definition(
         id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,
         created_at,updated_at
       ) VALUES($1,$2,$3,1,'Bronze',0,365,$4,$5,$5)`,
      [bronzeId, tenantId, versionV1, { rewardGrants: [] }, base],
    );

    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        versionV1,
        publishedV1At,
      ]),
    );
    await tierReevaluations.processDue(new Date(publishedV1At.getTime() + 1), 100);

    const before = await owner.query<{ active: string; events: string; next_at: Date | null }>(
      `SELECT
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL)::text AS active,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type='tier.changed')::text AS events,
         (SELECT next_reevaluation_at FROM tier_reevaluation_state
          WHERE tenant_id=$1 AND membership_id=$2) AS next_at`,
      [tenantId, membershipId],
    );
    expect(before.rows[0]).toEqual({ active: '1', events: '1', next_at: null });

    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        tenantId,
        programId,
        versionV2,
        publishedV2At,
      ]),
    );
    await Promise.all([
      tierReevaluations.processDue(processedV2At, 100),
      tierReevaluations.processDue(processedV2At, 100),
    ]);

    const after = await owner.query<{
      active: string;
      history: string;
      events: string;
      next_at: Date | null;
    }>(
      `SELECT
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL)::text AS active,
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2)::text AS history,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type='tier.changed')::text AS events,
         (SELECT next_reevaluation_at FROM tier_reevaluation_state
          WHERE tenant_id=$1 AND membership_id=$2) AS next_at`,
      [tenantId, membershipId],
    );
    expect(after.rows[0]).toEqual({ active: '0', history: '1', events: '2', next_at: null });
    expect((await tiers.getBusiness(tenantId, membershipId, processedV2At)).current).toBeNull();

    await tierReevaluations.processDue(processedV2At, 100);
    const replay = await owner.query<{ active: string; history: string; events: string }>(
      `SELECT
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL)::text AS active,
         (SELECT count(*) FROM tier_assignment
          WHERE tenant_id=$1 AND membership_id=$2)::text AS history,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type='tier.changed')::text AS events`,
      [tenantId, membershipId],
    );
    expect(replay.rows[0]).toEqual({ active: '0', history: '1', events: '2' });
  });

  it('materializes inactive Membership tiers without granting benefits or rolling back RETURN', async () => {
    const tenantId = randomUUID();
    const programId = randomUUID();
    const baselineVersionId = randomUUID();
    const versionId = randomUUID();
    const storeId = randomUUID();
    const bronzeId = randomUUID();
    const goldTierId = randomUUID();
    const customerWorker = randomUUID();
    const membershipWorker = randomUUID();
    const customerReturn = randomUUID();
    const membershipReturn = randomUUID();

    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'Inactive tier tenant',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, `${prefix}-inactive-tier`, { primaryColor: '#123ABC' }, base],
    );
    for (const [customerId, membershipId, suffix] of [
      [customerWorker, membershipWorker, 'worker'],
      [customerReturn, membershipReturn, 'return'],
    ] as const) {
      await owner.query(
        `INSERT INTO customer(
           id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
         ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [
          customerId,
          `${prefix}-inactive-${suffix}`,
          `${prefix}-inactive-${suffix}@example.test`,
          base,
        ],
      );
      await owner.query(
        `INSERT INTO membership(
           id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at
         ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [membershipId, tenantId, customerId, base],
      );
    }
    await owner.query(
      `INSERT INTO store(
         id,tenant_id,name,code,timezone,status,google_review_url,hours,brand_config,
         version,created_at,updated_at,suspended_at
       ) VALUES($1,$2,'Inactive tier store',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        storeId,
        tenantId,
        `${prefix}-inactive-store`,
        {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
        base,
      ],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Inactive tier program','ACTIVE',$3,$3)`,
      [programId, tenantId, base],
    );
    await owner.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL),
               ($5,$2,$3,2,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [baselineVersionId, tenantId, programId, base, versionId],
    );
    await owner.query(
      `INSERT INTO earning_rule(
         id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at
       ) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5),
               ($6,$2,$7,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [
        randomUUID(),
        tenantId,
        baselineVersionId,
        { type: 'FIXED_POINTS', units: 500 },
        base,
        randomUUID(),
        versionId,
      ],
    );

    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        baselineVersionId,
        base,
      ]),
    );

    const reward = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
      programId,
      name: 'Inactive Bronze benefit',
      unit: 'POINTS',
      description: 'Only active members receive this benefit',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
    });
    const rewardVersionId = reward.result.versions[0]!.id;
    await rewards.publish({
      tenantId,
      rewardId: reward.result.reward.id,
      versionId: rewardVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    await tiers.replaceDefinitions({
      tenantId,
      programId,
      versionId,
      definitions: [
        {
          id: bronzeId,
          tenantId,
          programVersionId: versionId,
          rank: 1,
          name: 'Bronze',
          threshold: 0n,
          windowDays: 365,
          benefits: [{ type: 'REWARD_GRANT', rewardVersionId, expiresAfterDays: null }],
        },
        {
          id: goldTierId,
          tenantId,
          programVersionId: versionId,
          rank: 2,
          name: 'Gold',
          threshold: 500n,
          windowDays: 365,
          benefits: [],
        },
      ],
    });
    const activityAt = now();
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        tenantId,
        programId,
        versionId,
        activityAt,
      ]),
    );

    const workerActivity = await activities.record({
      tenantId,
      membershipId: membershipWorker,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:inactive-worker`,
      occurredAt: activityAt,
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    const returnActivity = await activities.record({
      tenantId,
      membershipId: membershipReturn,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:inactive-return`,
      occurredAt: activityAt,
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: actor,
      requestId: randomUUID(),
    });
    const suspendedAt = now();
    await owner.query(
      `UPDATE membership
       SET status='SUSPENDED',suspended_at=$3,updated_at=$3
       WHERE tenant_id=$1 AND id = ANY($2::uuid[])`,
      [tenantId, [membershipWorker, membershipReturn], suspendedAt],
    );

    await expect(
      adjustments.record({
        tenantId,
        activityId: returnActivity.result.activityId,
        kind: 'RETURN',
        sourceRef: `${prefix}:inactive-return-adjustment`,
        quantity: 500n,
        reason: 'return after membership suspension',
        idempotencyKey: randomUUID(),
        actorRef: actor,
        requestId: randomUUID(),
      }),
    ).resolves.toBeDefined();

    const dueAt = new Date(activityAt.getTime() + 365 * 24 * 60 * 60 * 1000 + 2);
    await expect(
      Promise.all([
        tierReevaluations.processDue(dueAt, 100),
        tierReevaluations.processDue(dueAt, 100),
      ]),
    ).resolves.toBeDefined();

    const proof = await owner.query<{
      membership_id: string;
      active_tier: string | null;
      assignments: string;
      reversals: string;
      grants: string;
      grant_audits: string;
      grant_events: string;
      tier_events: string;
    }>(
      `SELECT membership.id::text AS membership_id,
         (SELECT definition.name
          FROM tier_assignment assignment
          JOIN tier_definition definition
            ON definition.tenant_id=assignment.tenant_id
           AND definition.id=assignment.tier_definition_id
          WHERE assignment.tenant_id=membership.tenant_id
            AND assignment.membership_id=membership.id
            AND assignment.ends_at IS NULL) AS active_tier,
         (SELECT count(*) FROM tier_assignment assignment
          WHERE assignment.tenant_id=membership.tenant_id
            AND assignment.membership_id=membership.id)::text AS assignments,
         (SELECT count(*) FROM activity_reversal reversal
          JOIN activity ON activity.tenant_id=reversal.tenant_id
            AND activity.id=reversal.activity_id
          WHERE reversal.tenant_id=membership.tenant_id
            AND activity.membership_id=membership.id)::text AS reversals,
         (SELECT count(*) FROM reward_grant grant_row
          WHERE grant_row.tenant_id=membership.tenant_id
            AND grant_row.membership_id=membership.id)::text AS grants,
         (SELECT count(*) FROM audit_event event
          WHERE event.tenant_id=membership.tenant_id
            AND event.action='reward.granted'
            AND event.details->>'membershipId'=membership.id::text)::text AS grant_audits,
         (SELECT count(*) FROM outbox_event event
          WHERE event.tenant_id=membership.tenant_id
            AND event.event_type='reward.granted'
            AND event.payload->>'membershipId'=membership.id::text)::text AS grant_events,
         (SELECT count(*) FROM outbox_event event
          WHERE event.tenant_id=membership.tenant_id
            AND event.event_type='tier.changed'
            AND event.aggregate_id=membership.id)::text AS tier_events
       FROM membership
       WHERE tenant_id=$1 AND id = ANY($2::uuid[])
       ORDER BY id`,
      [tenantId, [membershipWorker, membershipReturn]],
    );
    expect(proof.rows).toHaveLength(2);
    expect(proof.rows).toEqual(
      expect.arrayContaining([
        {
          membership_id: membershipWorker,
          active_tier: 'Bronze',
          assignments: '2',
          reversals: '0',
          grants: '0',
          grant_audits: '0',
          grant_events: '0',
          tier_events: '2',
        },
        {
          membership_id: membershipReturn,
          active_tier: 'Bronze',
          assignments: '2',
          reversals: '1',
          grants: '0',
          grant_audits: '0',
          grant_events: '0',
          tier_events: '2',
        },
      ]),
    );

    const assignment = await owner.query<{ id: string }>(
      `SELECT id FROM tier_assignment
       WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL`,
      [tenantId, membershipWorker],
    );
    const callTierGrantDirectly = async () => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        await client.query("SELECT set_config('app.customer_id','',true)");
        await client.query(`SELECT fideleo_insert_tier_reward_grant($1,1,$2,$3,$4,$5,$6,$7,$3)`, [
          assignment.rows[0]!.id,
          randomUUID(),
          dueAt,
          actor,
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    await expect(callTierGrantDirectly()).rejects.toMatchObject({ code: 'P3502' });

    const closedAt = new Date(dueAt.getTime() + 1);
    await owner.query(
      `UPDATE membership
       SET status='CLOSED',closed_at=$3,updated_at=$3
       WHERE tenant_id=$1 AND id=$2`,
      [tenantId, membershipWorker, closedAt],
    );
    await expect(callTierGrantDirectly()).rejects.toMatchObject({ code: 'P3502' });

    await tierReevaluations.processDue(dueAt, 100);
    const replay = await owner.query<{
      grants: string;
      grant_audits: string;
      grant_events: string;
      tier_events: string;
    }>(
      `SELECT
         (SELECT count(*) FROM reward_grant
          WHERE tenant_id=$1 AND membership_id=$2)::text AS grants,
         (SELECT count(*) FROM audit_event
          WHERE tenant_id=$1 AND action='reward.granted'
            AND details->>'membershipId'=$2::text)::text AS grant_audits,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND event_type='reward.granted'
            AND payload->>'membershipId'=$2::text)::text AS grant_events,
         (SELECT count(*) FROM outbox_event
          WHERE tenant_id=$1 AND event_type='tier.changed'
            AND aggregate_id=$2)::text AS tier_events`,
      [tenantId, membershipWorker],
    );
    expect(replay.rows[0]).toEqual({
      grants: '0',
      grant_audits: '0',
      grant_events: '0',
      tier_events: '2',
    });
    expect(workerActivity.result.activityId).toBeDefined();
  });
});
