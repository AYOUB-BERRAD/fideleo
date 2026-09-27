import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresChallengeGateway } from './challenges';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { PostgresRedemptionGateway } from './redemptions';
import { PostgresRewardGrantGateway } from './reward-grants';
import { PostgresRewardCatalogGateway } from './rewards';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid43-${randomUUID().slice(0, 8)}`;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const periodStart = new Date('2026-01-10T10:00:00.000Z');
const periodEnd = new Date('2026-01-10T11:00:00.000Z');

describe('PostgreSQL dated challenges', () => {
  const runtime = new Pool({ connectionString: runtimeUrl, max: 12 });
  const owner = new Pool({ connectionString: migrationUrl });
  let clock = new Date('2026-01-11T00:00:00.000Z').getTime();
  const now = () => new Date(++clock);
  const activities = new PostgresActivityCommandGateway(runtime, now, randomUUID);
  const adjustments = new PostgresLoyaltyAdjustmentCommandGateway(runtime, now, randomUUID);
  const challenges = new PostgresChallengeGateway(runtime, now);
  const rewards = new PostgresRewardCatalogGateway(runtime, now, randomUUID);
  const redemptions = new PostgresRedemptionGateway(runtime);
  const rewardGrants = new PostgresRewardGrantGateway(runtime);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const customerId = randomUUID();
  const membershipId = randomUUID();
  const storeId = randomUUID();
  const programId = randomUUID();
  const baselineVersionId = randomUUID();
  const versionId = randomUUID();
  const challengeId = randomUUID();
  const consumedChallengeId = randomUUID();
  const staffUserId = randomUUID();
  const staffMembershipId = randomUUID();
  const actorRef = `staff-membership:${randomUUID()}`;
  let rewardId = '';
  let rewardVersionId = '';
  let firstActivityId = '';
  let revokedReservationNonce = '';
  let revokedReservationId = '';

  const record = (suffix: string, occurredAt: Date) =>
    activities.record({
      tenantId,
      membershipId,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:${suffix}`,
      occurredAt,
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID43 tenant',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL),
             ($5,'FID43 other',$6,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [
        tenantId,
        `${prefix}-tenant`,
        { primaryColor: '#123ABC' },
        createdAt,
        otherTenantId,
        `${prefix}-other`,
      ],
    );
    await owner.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
       VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, prefix, `${prefix}@example.test`, createdAt],
    );
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, createdAt],
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,brand_config,version,created_at,updated_at,suspended_at)
       VALUES($1,$2,'Challenge store',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        storeId,
        tenantId,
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
        createdAt,
      ],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Challenge program','ACTIVE',$3,$3)`,
      [programId, tenantId, createdAt],
    );
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'FID43 cashier','ACTIVE',$3,$3)`,
      [staffUserId, `${prefix}-staff`, createdAt],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,
         created_at,updated_at,revoked_at)
       VALUES($1,$2,$3,'CASHIER','ACTIVE',false,$4,$4,NULL)`,
      [staffMembershipId, tenantId, staffUserId, createdAt],
    );
    await owner.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, staffMembershipId, storeId, createdAt],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$5,NULL,$5,$5,NULL,NULL),
             ($4,$2,$3,2,'POINTS','DRAFT','UTC',$5,NULL,$5,$5,NULL,NULL)`,
      [baselineVersionId, tenantId, programId, versionId, createdAt],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$6,$7,$7),
             ($4,$2,$5,1,'QUALIFYING_ACTIVITY',$6,$7,$7)`,
      [
        randomUUID(),
        tenantId,
        baselineVersionId,
        randomUUID(),
        versionId,
        { type: 'FIXED_POINTS', units: 5 },
        createdAt,
      ],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        baselineVersionId,
        createdAt,
      ]),
    );
    const reward = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      programId,
      name: 'Challenge reward',
      unit: 'POINTS',
      description: 'Frozen challenge promise',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
    });
    rewardId = reward.result.reward.id;
    rewardVersionId = reward.result.versions[0]!.id;
    await rewards.publish({
      tenantId,
      rewardId,
      versionId: rewardVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    await rewards.updateStock({
      tenantId,
      rewardId,
      storeId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 5n,
      reason: 'Challenge regression fixture',
    });
    await challenges.replaceDefinitions({
      tenantId,
      programId,
      versionId,
      challenges: [
        {
          id: challengeId,
          tenantId,
          programVersionId: versionId,
          name: 'Two dated visits',
          metric: 'ACTIVITY_COUNT',
          target: 2n,
          startsAt: periodStart,
          endsAt: periodEnd,
          bonusUnits: 10n,
          rewardVersionId,
          rewardExpiresAfterDays: null,
        },
        {
          id: consumedChallengeId,
          tenantId,
          programVersionId: versionId,
          name: 'One visit consumed right',
          metric: 'ACTIVITY_COUNT',
          target: 1n,
          startsAt: periodStart,
          endsAt: new Date(periodStart.getTime() + 1),
          bonusUnits: 0n,
          rewardVersionId,
          rewardExpiresAfterDays: null,
        },
      ],
    });
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        tenantId,
        programId,
        versionId,
        createdAt,
      ]),
    );
  });

  afterAll(async () => {
    await Promise.all([runtime.end(), owner.end()]);
  });

  it('uses [startsAt, endsAt), deduplicates Activity and serializes final completion', async () => {
    await record('before', new Date(periodStart.getTime() - 1));
    const first = await record('first', periodStart);
    firstActivityId = first.result.activityId;
    const consumedGrant = await owner.query<{ id: string }>(
      `SELECT grant_row.id FROM reward_grant grant_row
       JOIN challenge_progress progress
         ON grant_row.source_ref='progress:'||progress.id::text
       WHERE grant_row.tenant_id=$1 AND progress.challenge_id=$2`,
      [tenantId, consumedChallengeId],
    );
    const reservation = await redemptions.reserve({
      customerId,
      membershipId,
      rewardVersionId,
      storeId,
      grantId: consumedGrant.rows[0]!.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customerId}`,
      requestId: randomUUID(),
    });
    await redemptions.fulfill({
      tenantId,
      storeId,
      staffMembershipId,
      nonce: reservation.result.fulfillmentNonce!,
      idempotencyKey: randomUUID(),
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    });
    const concurrentBase = {
      tenantId,
      membershipId,
      storeId,
      kind: 'VISIT' as const,
      source: 'STAFF' as const,
      observedMinor: null,
      currency: null,
      actorRef,
    };
    const finalCommandA = {
      ...concurrentBase,
      sourceRef: `${prefix}:final-a`,
      occurredAt: new Date('2026-01-10T10:30:00.000Z'),
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    };
    const finalCommandB = {
      ...concurrentBase,
      sourceRef: `${prefix}:final-b`,
      occurredAt: new Date('2026-01-10T10:31:00.000Z'),
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    };
    const [inserted] = await Promise.all([
      activities.record(finalCommandA),
      activities.record(finalCommandB),
    ]);
    await record('at-exclusive-end', periodEnd);
    await activities.record(finalCommandA);
    const mainGrant = await owner.query<{ id: string }>(
      `SELECT grant_row.id FROM reward_grant grant_row
       JOIN challenge_progress progress
         ON grant_row.source_ref='progress:'||progress.id::text
       WHERE grant_row.tenant_id=$1 AND progress.challenge_id=$2`,
      [tenantId, challengeId],
    );
    const pendingReservation = await redemptions.reserve({
      customerId,
      membershipId,
      rewardVersionId,
      storeId,
      grantId: mainGrant.rows[0]!.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customerId}`,
      requestId: randomUUID(),
    });
    revokedReservationNonce = pendingReservation.result.fulfillmentNonce!;
    revokedReservationId = pendingReservation.result.id;

    const proof = await owner.query<{
      progress: string;
      contributions: string;
      completions: string;
      bonuses: string;
      grants: string;
      grant_events: string;
      grant_audits: string;
    }>(
      `SELECT
        (SELECT progress::text FROM challenge_progress WHERE tenant_id=$1 AND challenge_id=$2 AND membership_id=$3) progress,
        (SELECT count(*)::text FROM challenge_contribution contribution
          JOIN challenge_progress progress ON progress.tenant_id=contribution.tenant_id AND progress.id=contribution.challenge_progress_id
          WHERE progress.tenant_id=$1 AND progress.challenge_id=$2 AND contribution.kind='ACTIVITY') contributions,
        (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1 AND event_type='challenge.completed'
          AND payload->>'challengeId'=$2::text) completions,
        (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=$1
          AND source_key LIKE 'challenge:%:bonus') bonuses,
        (SELECT count(*)::text FROM reward_grant grant_row
          JOIN challenge_progress progress ON grant_row.source_ref='progress:'||progress.id::text
          WHERE grant_row.tenant_id=$1 AND progress.challenge_id=$2) grants,
        (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1 AND event_type='reward.granted'
          AND payload->>'membershipId'=$3::text
          AND payload->>'grantId' IN (SELECT grant_row.id::text FROM reward_grant grant_row
            JOIN challenge_progress progress ON grant_row.source_ref='progress:'||progress.id::text
            WHERE progress.challenge_id=$2)) grant_events,
        (SELECT count(*)::text FROM audit_event WHERE tenant_id=$1 AND action='reward.granted'
          AND details->>'membershipId'=$3::text AND details->>'sourceType'='CHALLENGE'
          AND resource_id IN (SELECT grant_row.id FROM reward_grant grant_row
            JOIN challenge_progress progress ON grant_row.source_ref='progress:'||progress.id::text
            WHERE progress.challenge_id=$2)) grant_audits`,
      [tenantId, challengeId, membershipId],
    );
    expect(inserted.replayed).toBe(false);
    expect(proof.rows[0]).toEqual({
      progress: '3',
      contributions: '3',
      completions: '1',
      bonuses: '1',
      grants: '1',
      grant_events: '1',
      grant_audits: '1',
    });
  });

  it('compensates partial and total RETURN once and revokes only the unconsumed right', async () => {
    const partial = {
      tenantId,
      activityId: firstActivityId,
      kind: 'RETURN' as const,
      sourceRef: `${prefix}:partial-return`,
      quantity: 2n,
      reason: 'Partial return',
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    };
    await adjustments.record(partial);
    await adjustments.record(partial);
    let view = await challenges.getBusiness(tenantId, membershipId, now());
    expect(view.items.find((item) => item.id === challengeId)).toMatchObject({
      progress: 3n,
      disqualifiedAt: null,
      rewardRevoked: false,
    });

    const total = {
      ...partial,
      sourceRef: `${prefix}:total-return`,
      quantity: 3n,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    };
    await adjustments.record(total);
    await adjustments.record(total);
    view = await challenges.getBusiness(tenantId, membershipId, now());
    expect(view.items.find((item) => item.id === challengeId)).toMatchObject({
      progress: 2n,
      rewardRevoked: false,
    });

    const completedActivity = await owner.query<{ id: string }>(
      `SELECT contribution.activity_id AS id FROM challenge_contribution contribution
       JOIN challenge_progress progress ON progress.tenant_id=contribution.tenant_id
         AND progress.id=contribution.challenge_progress_id
       WHERE progress.challenge_id=$1 AND contribution.kind='ACTIVITY' AND contribution.activity_id<>$2
       ORDER BY contribution.recorded_at LIMIT 1`,
      [challengeId, firstActivityId],
    );
    await adjustments.record({
      ...partial,
      activityId: completedActivity.rows[0]!.id,
      sourceRef: `${prefix}:disqualifying-return`,
      quantity: 5n,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    });
    view = await challenges.getBusiness(tenantId, membershipId, now());
    const main = view.items.find((item) => item.id === challengeId)!;
    const consumed = view.items.find((item) => item.id === consumedChallengeId)!;
    expect(main).toMatchObject({ progress: 1n, rewardRevoked: true });
    expect(main.completedAt).not.toBeNull();
    expect(main.disqualifiedAt).not.toBeNull();
    expect(consumed).toMatchObject({ progress: 0n, rewardRevoked: false });
    expect(consumed.disqualifiedAt).not.toBeNull();
    await expect(
      redemptions.fulfill({
        tenantId,
        storeId,
        staffMembershipId,
        nonce: revokedReservationNonce,
        idempotencyKey: randomUUID(),
        actorRef: `staff-membership:${staffMembershipId}`,
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'REDEMPTION_GRANT_INVALID' });

    const proof = await owner.query<{
      reversals: string;
      revoked: string;
      completions: string;
      reserved: string;
    }>(
      `SELECT
       (SELECT count(*)::text FROM challenge_contribution contribution
        JOIN challenge_progress progress ON progress.tenant_id=contribution.tenant_id AND progress.id=contribution.challenge_progress_id
        WHERE progress.challenge_id=$1 AND contribution.kind='REVERSAL') reversals,
       (SELECT count(*)::text FROM reward_grant_revocation revocation
        JOIN challenge_progress progress ON progress.tenant_id=revocation.tenant_id AND progress.id=revocation.challenge_progress_id
        WHERE progress.challenge_id=$1) revoked,
       (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$2 AND event_type='challenge.completed'
         AND payload->>'challengeId'=$1::text) completions,
       (SELECT count(*)::text FROM redemption WHERE tenant_id=$2
         AND fulfillment_nonce=$3 AND status='RESERVED') reserved`,
      [challengeId, tenantId, revokedReservationNonce],
    );
    expect(proof.rows[0]).toEqual({
      reversals: '3',
      revoked: '1',
      completions: '1',
      reserved: '1',
    });
    const cancelled = await redemptions.cancel({
      customerId,
      membershipId,
      redemptionId: revokedReservationId,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customerId}`,
      requestId: randomUUID(),
    });
    expect(cancelled.result.status).toBe('CANCELLED');
  });

  it('shows revocation to the owning Customer and keeps cross-tenant rows invisible', async () => {
    const customerView = await challenges.getCustomer(customerId, membershipId, now());
    expect(customerView.items.find((item) => item.id === challengeId)?.rewardRevoked).toBe(true);
    const grants = await rewardGrants.listCustomer(customerId, membershipId, {
      limit: 10,
      cursor: null,
      now: now(),
    });
    expect(grants.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ validity: 'VALID', revoked: true, consumed: false }),
        expect.objectContaining({ validity: 'VALID', revoked: false, consumed: true }),
      ]),
    );
    await withTenantTransaction(runtime, otherTenantId, async (client) => {
      expect(
        (await client.query('SELECT * FROM challenge WHERE id=$1', [challengeId])).rowCount,
      ).toBe(0);
      expect(
        (
          await client.query('SELECT * FROM challenge_progress WHERE membership_id=$1', [
            membershipId,
          ])
        ).rowCount,
      ).toBe(0);
    });
  });

  it('freezes published definitions and protects the promised Reward', async () => {
    await expect(
      challenges.replaceDefinitions({ tenantId, programId, versionId, challenges: [] }),
    ).rejects.toMatchObject({ code: 'CHALLENGE_VERSION_IMMUTABLE' });
    const reward = await rewards.getBusiness(tenantId, rewardId);
    await expect(
      rewards.archive({
        tenantId,
        rewardId,
        expectedRevision: reward!.reward.revision,
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'REWARD_VERSION_PROTECTED' });
  });

  it('rejects a cross-program RewardVersion when publishing the challenge version', async () => {
    const otherProgram = randomUUID();
    const otherVersion = randomUUID();
    const nextVersion = randomUUID();
    const otherReward = randomUUID();
    const otherRewardVersion = randomUUID();
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Other challenge program','RETIRED',$3,$3)`,
      [otherProgram, tenantId, createdAt],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL),
             ($5,$2,$6,3,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [otherVersion, tenantId, otherProgram, createdAt, nextVersion, programId],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5),
             ($6,$2,$7,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [
        randomUUID(),
        tenantId,
        otherVersion,
        { type: 'FIXED_POINTS', units: 5 },
        createdAt,
        randomUUID(),
        nextVersion,
      ],
    );
    await owner.query(
      `INSERT INTO reward(id,tenant_id,program_id,name,status,revision,created_at,updated_at,archived_at)
       VALUES($1,$2,$3,'Foreign challenge reward','ACTIVE',1,$4,$4,NULL)`,
      [otherReward, tenantId, otherProgram, createdAt],
    );
    await owner.query(
      `UPDATE program_version SET status='PUBLISHED',published_at=$2,updated_at=$2 WHERE id=$1`,
      [otherVersion, createdAt],
    );
    await owner.query(
      `INSERT INTO reward_version(id,tenant_id,reward_id,version,unit,status,description,cost_units,
        conditions,revision,valid_from,valid_to,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','Must not cross program boundaries',0,
        $4,1,$5,NULL,$5,$5,NULL,NULL)`,
      [otherRewardVersion, tenantId, otherReward, { kind: 'ALWAYS' }, createdAt],
    );
    await owner.query(
      `UPDATE reward_version SET status='PUBLISHED',published_at=$2,updated_at=$2 WHERE id=$1`,
      [otherRewardVersion, createdAt],
    );
    await challenges.replaceDefinitions({
      tenantId,
      programId,
      versionId: nextVersion,
      challenges: [
        {
          id: randomUUID(),
          tenantId,
          programVersionId: nextVersion,
          name: 'Invalid foreign promise',
          metric: 'ACTIVITY_COUNT',
          target: 1n,
          startsAt: periodStart,
          endsAt: periodEnd,
          bonusUnits: 0n,
          rewardVersionId: otherRewardVersion,
          rewardExpiresAfterDays: null,
        },
      ],
    });
    await expect(
      withTenantTransaction(runtime, tenantId, (client) =>
        client.query('SELECT fideleo_publish_program_version($1,$2,$3,2,$4)', [
          tenantId,
          programId,
          nextVersion,
          now(),
        ]),
      ),
    ).rejects.toMatchObject({ code: 'P4301' });
    expect(
      (
        await owner.query<{ status: string }>('SELECT status FROM program_version WHERE id=$1', [
          nextVersion,
        ])
      ).rows[0]?.status,
    ).toBe('DRAFT');
  });

  it('rejects a cross-tenant RewardVersion during DRAFT configuration', async () => {
    const foreignProgram = randomUUID();
    const foreignReward = randomUUID();
    const foreignRewardVersion = randomUUID();
    const nextVersion = randomUUID();
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Foreign tenant challenge program','ACTIVE',$3,$3)`,
      [foreignProgram, otherTenantId, createdAt],
    );
    await owner.query(
      `INSERT INTO reward(id,tenant_id,program_id,name,status,revision,created_at,updated_at,archived_at)
       VALUES($1,$2,$3,'Foreign tenant challenge reward','ACTIVE',1,$4,$4,NULL)`,
      [foreignReward, otherTenantId, foreignProgram, createdAt],
    );
    await owner.query(
      `INSERT INTO reward_version(id,tenant_id,reward_id,version,unit,status,description,cost_units,
        conditions,revision,valid_from,valid_to,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','Cross-tenant promise',0,
        $4,1,$5,NULL,$5,$5,NULL,NULL)`,
      [foreignRewardVersion, otherTenantId, foreignReward, { kind: 'ALWAYS' }, createdAt],
    );
    await owner.query(
      `UPDATE reward_version SET status='PUBLISHED',published_at=$2,updated_at=$2 WHERE id=$1`,
      [foreignRewardVersion, createdAt],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,4,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [nextVersion, tenantId, programId, createdAt],
    );
    await expect(
      challenges.replaceDefinitions({
        tenantId,
        programId,
        versionId: nextVersion,
        challenges: [
          {
            id: randomUUID(),
            tenantId,
            programVersionId: nextVersion,
            name: 'Cross-tenant promise',
            metric: 'ACTIVITY_COUNT',
            target: 1n,
            startsAt: periodStart,
            endsAt: periodEnd,
            bonusUnits: 0n,
            rewardVersionId: foreignRewardVersion,
            rewardExpiresAfterDays: null,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'CHALLENGE_INVALID' });
  });

  it('keeps a Reward protected while a RETIRED challenge version accepts late Activities', async () => {
    const successor = randomUUID();
    const publishedAt = now();
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,5,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [successor, tenantId, programId, createdAt],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, successor, { type: 'FIXED_POINTS', units: 5 }, createdAt],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,2,$4)', [
        tenantId,
        programId,
        successor,
        publishedAt,
      ]),
    );
    expect(
      (
        await owner.query<{ status: string; retired_at: Date }>(
          'SELECT status,retired_at FROM program_version WHERE id=$1',
          [versionId],
        )
      ).rows[0],
    ).toMatchObject({ status: 'RETIRED', retired_at: publishedAt });
    const reward = await rewards.getBusiness(tenantId, rewardId);
    await expect(
      rewards.archive({
        tenantId,
        rewardId,
        expectedRevision: reward!.reward.revision,
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'REWARD_VERSION_PROTECTED' });
  });

  it('serializes a challenge revocation racing with fulfillment', async () => {
    const customer = randomUUID();
    const membership = randomUUID();
    await owner.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
       VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customer, `${prefix}-race`, `${prefix}-race@example.test`, createdAt],
    );
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membership, tenantId, customer, createdAt],
    );
    const activity = (suffix: string, occurredAt: Date) =>
      activities.record({
        tenantId,
        membershipId: membership,
        storeId,
        kind: 'VISIT',
        source: 'STAFF',
        sourceRef: `${prefix}-race:${suffix}`,
        occurredAt,
        observedMinor: null,
        currency: null,
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      });
    const first = await activity('first', new Date('2026-01-10T10:40:00.000Z'));
    await activity('final', new Date('2026-01-10T10:41:00.000Z'));
    const grant = await owner.query<{ id: string }>(
      `SELECT grant_row.id FROM reward_grant grant_row
       JOIN challenge_progress progress ON grant_row.source_ref='progress:'||progress.id::text
       WHERE grant_row.tenant_id=$1 AND progress.challenge_id=$2 AND progress.membership_id=$3`,
      [tenantId, challengeId, membership],
    );
    const reservation = await redemptions.reserve({
      customerId: customer,
      membershipId: membership,
      rewardVersionId,
      storeId,
      grantId: grant.rows[0]!.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customer}`,
      requestId: randomUUID(),
    });
    const [adjustmentResult, fulfillmentResult] = await Promise.allSettled([
      adjustments.record({
        tenantId,
        activityId: first.result.activityId,
        kind: 'RETURN',
        sourceRef: `${prefix}-race:return`,
        quantity: 5n,
        reason: 'Race challenge revocation with fulfillment',
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      }),
      redemptions.fulfill({
        tenantId,
        storeId,
        staffMembershipId,
        nonce: reservation.result.fulfillmentNonce!,
        idempotencyKey: randomUUID(),
        actorRef: `staff-membership:${staffMembershipId}`,
        requestId: randomUUID(),
      }),
    ]);
    expect(adjustmentResult.status).toBe('fulfilled');
    const outcome = await owner.query<{ revoked: string; status: string }>(
      `SELECT
       (SELECT count(*)::text FROM reward_grant_revocation
        WHERE tenant_id=$1 AND reward_grant_id=$2) revoked,
       (SELECT status FROM redemption WHERE tenant_id=$1 AND id=$3) status`,
      [tenantId, grant.rows[0]!.id, reservation.result.id],
    );
    expect([
      { revoked: '0', status: 'FULFILLED' },
      { revoked: '1', status: 'RESERVED' },
    ]).toContainEqual(outcome.rows[0]);
    expect(fulfillmentResult.status).toBe(
      outcome.rows[0]!.status === 'FULFILLED' ? 'fulfilled' : 'rejected',
    );
    if (outcome.rows[0]!.status === 'RESERVED') {
      await redemptions.cancel({
        customerId: customer,
        membershipId: membership,
        redemptionId: reservation.result.id,
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customer}`,
        requestId: randomUUID(),
      });
    }
  });

  it.each(['SUSPENDED', 'CLOSED'] as const)(
    'historizes completion without benefits and defends the primitive for a %s Membership',
    async (status) => {
      const customer = randomUUID();
      const membership = randomUUID();
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
         VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [
          customer,
          `${prefix}-${status.toLowerCase()}`,
          `${prefix}-${status.toLowerCase()}@example.test`,
          createdAt,
        ],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
         VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [membership, tenantId, customer, createdAt],
      );
      const first = {
        tenantId,
        membershipId: membership,
        storeId,
        kind: 'VISIT' as const,
        source: 'STAFF' as const,
        sourceRef: `${prefix}-${status.toLowerCase()}:first`,
        occurredAt: new Date('2026-01-10T10:20:00.000Z'),
        observedMinor: null,
        currency: null,
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      };
      await activities.record(first);
      const transitioningActivities = new PostgresActivityCommandGateway(
        runtime,
        now,
        randomUUID,
        async (point, client) => {
          if (point !== 'after-ledger') return;
          const transitionedAt = now();
          await client.query(
            `UPDATE membership SET status=$3::text,updated_at=$4::timestamptz,
               suspended_at=CASE WHEN $3::text='SUSPENDED' THEN $4::timestamptz ELSE NULL END,
               closed_at=CASE WHEN $3::text='CLOSED' THEN $4::timestamptz ELSE NULL END
             WHERE tenant_id=$1 AND id=$2`,
            [tenantId, membership, status, transitionedAt],
          );
        },
      );
      await expect(
        transitioningActivities.record({
          ...first,
          sourceRef: `${prefix}-${status.toLowerCase()}:final`,
          occurredAt: new Date('2026-01-10T10:21:00.000Z'),
          idempotencyKey: randomUUID(),
          requestId: randomUUID(),
        }),
      ).resolves.toMatchObject({ replayed: false });
      const progress = await owner.query<{ id: string }>(
        `SELECT id FROM challenge_progress
         WHERE tenant_id=$1 AND challenge_id=$2 AND membership_id=$3`,
        [tenantId, challengeId, membership],
      );
      expect(progress.rowCount).toBe(1);
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        await expect(
          client.query('SELECT fideleo_insert_challenge_reward_grant($1,$2,$3,$4,$5,$6,$7,$8)', [
            progress.rows[0]!.id,
            randomUUID(),
            now(),
            actorRef,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            now(),
          ]),
        ).rejects.toMatchObject({ code: 'P4305' });
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      const proof = await owner.query<{
        status: string;
        progress: string;
        completed: boolean;
        bonuses: string;
        grants: string;
        completions: string;
        grant_events: string;
        audits: string;
      }>(
        `SELECT
          (SELECT status FROM membership WHERE tenant_id=$1 AND id=$2) status,
          (SELECT progress::text FROM challenge_progress WHERE id=$3) progress,
          (SELECT completed_at IS NOT NULL FROM challenge_progress WHERE id=$3) completed,
          (SELECT count(*)::text FROM ledger_entry
            WHERE tenant_id=$1 AND source_key='challenge:'||$3::text||':bonus') bonuses,
          (SELECT count(*)::text FROM reward_grant
            WHERE tenant_id=$1 AND source_type='CHALLENGE'
              AND source_ref='progress:'||$3::text) grants,
          (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1
            AND event_type='challenge.completed'
            AND payload->>'challengeProgressId'=$3::text) completions,
          (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1
            AND payload->>'membershipId'=$2::text AND event_type='reward.granted') grant_events,
          (SELECT count(*)::text FROM audit_event WHERE tenant_id=$1
            AND details->>'membershipId'=$2::text AND action='reward.granted') audits`,
        [tenantId, membership, progress.rows[0]!.id],
      );
      expect(proof.rows[0]).toEqual({
        status,
        progress: '2',
        completed: true,
        bonuses: '0',
        grants: '0',
        completions: '1',
        grant_events: '0',
        audits: '0',
      });
    },
  );
});
