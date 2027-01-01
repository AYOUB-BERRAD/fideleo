import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { PostgresStreakGateway } from './streaks';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid44-${randomUUID().slice(0, 8)}`;
const createdAt = new Date('2026-01-01T00:00:00.000Z');

/**
 * node-pg parses PostgreSQL `date` values as a JavaScript Date at local midnight of the
 * process timezone. Reading them with toISOString() shifts the day whenever the process runs
 * east of UTC (e.g. Africa/Casablanca), so compare calendar dates with local getters instead.
 */
function calendarDate(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

describe('PostgreSQL local-calendar streaks', () => {
  const runtime = new Pool({ connectionString: runtimeUrl, max: 16 });
  const owner = new Pool({ connectionString: migrationUrl });
  let currentNow = new Date('2026-03-01T12:00:00.000Z');
  const now = () => currentNow;
  const activities = new PostgresActivityCommandGateway(runtime, now, randomUUID);
  const adjustments = new PostgresLoyaltyAdjustmentCommandGateway(runtime, now, randomUUID);
  const streaks = new PostgresStreakGateway(runtime, now);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const inactiveCustomerId = randomUUID();
  const membershipId = randomUUID();
  const inactiveMembershipId = randomUUID();
  const storeId = randomUUID();
  const programId = randomUUID();
  const versionId = randomUUID();
  const dailyRuleId = randomUUID();
  const weeklyRuleId = randomUUID();
  const actorRef = `staff-membership:${randomUUID()}`;

  const record = async (
    suffix: string,
    occurredAt: Date,
    receivedAt: Date,
    member = membershipId,
  ) => {
    currentNow = receivedAt;
    return activities.record({
      tenantId,
      membershipId: member,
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
  };

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID44 tenant',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL),
             ($5,'FID44 other',$6,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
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
       VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL),
             ($5,'workos',$6,$7,$4,'ACTIVE',$4,$4,NULL),
             ($8,'workos',$9,$10,$4,'ACTIVE',$4,$4,NULL)`,
      [
        customerId,
        `${prefix}-customer`,
        `${prefix}@example.test`,
        createdAt,
        otherCustomerId,
        `${prefix}-other-customer`,
        `${prefix}-other@example.test`,
        inactiveCustomerId,
        `${prefix}-inactive-customer`,
        `${prefix}-inactive@example.test`,
      ],
    );
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
       VALUES($1,$2,$3,'ACTIVE',$5,$5,NULL,NULL,NULL),
             ($4,$2,$6,'ACTIVE',$5,$5,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, inactiveMembershipId, createdAt, inactiveCustomerId],
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,brand_config,version,created_at,updated_at,suspended_at)
       VALUES($1,$2,'Streak store',$3,'America/New_York','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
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
       VALUES($1,$2,'Streak program','ACTIVE',$3,$3)`,
      [programId, tenantId, createdAt],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'VISITS','DRAFT','America/New_York',$4,NULL,$4,$4,NULL,NULL)`,
      [versionId, tenantId, programId, createdAt],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_VISIT' }, createdAt],
    );
    await streaks.replaceDefinitions({
      tenantId,
      programId,
      versionId,
      rules: [
        {
          id: dailyRuleId,
          tenantId,
          programVersionId: versionId,
          name: 'Three local days',
          period: 'DAILY',
          timezone: 'America/New_York',
          targetPeriods: 3,
          bonusUnits: 5n,
        },
        {
          id: weeklyRuleId,
          tenantId,
          programVersionId: versionId,
          name: 'Two local weeks',
          period: 'WEEKLY',
          timezone: 'America/New_York',
          targetPeriods: 2,
          bonusUnits: 2n,
        },
      ],
    });
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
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

  it('uses civil IANA boundaries across spring, fall, repeated hour, Monday, and non-integer offsets', async () => {
    const bounds = await owner.query<{
      label: string;
      period_start_local: string;
      starts_at: Date;
      ends_at: Date;
    }>(
      `SELECT input.label,bounds.* FROM (VALUES
        ('spring','2026-03-08T07:30:00Z'::timestamptz,'America/New_York','DAILY'),
        ('fall-first','2026-11-01T05:30:00Z'::timestamptz,'America/New_York','DAILY'),
        ('fall-second','2026-11-01T06:30:00Z'::timestamptz,'America/New_York','DAILY'),
        ('monday','2026-03-09T04:00:00Z'::timestamptz,'America/New_York','WEEKLY'),
        ('sunday','2026-03-09T03:59:59.999Z'::timestamptz,'America/New_York','WEEKLY'),
        ('kathmandu','2026-03-08T18:20:00Z'::timestamptz,'Asia/Kathmandu','DAILY')
      ) input(label,instant,zone,period)
      CROSS JOIN LATERAL fideleo_streak_period_bounds(input.instant,input.zone,input.period) bounds
      ORDER BY input.label`,
    );
    const byLabel = Object.fromEntries(bounds.rows.map((row) => [row.label, row]));
    expect(calendarDate(byLabel.spring!.period_start_local)).toBe('2026-03-08');
    expect(byLabel.spring!.ends_at.getTime() - byLabel.spring!.starts_at.getTime()).toBe(
      23 * 60 * 60 * 1000,
    );
    expect(calendarDate(byLabel['fall-first']!.period_start_local)).toBe('2026-11-01');
    expect(calendarDate(byLabel['fall-second']!.period_start_local)).toBe('2026-11-01');
    expect(
      byLabel['fall-first']!.ends_at.getTime() - byLabel['fall-first']!.starts_at.getTime(),
    ).toBe(25 * 60 * 60 * 1000);
    expect(calendarDate(byLabel.monday!.period_start_local)).toBe('2026-03-09');
    expect(calendarDate(byLabel.sunday!.period_start_local)).toBe('2026-03-02');
    expect(calendarDate(byLabel.kathmandu!.period_start_local)).toBe('2026-03-09');
  });

  it('counts one success per local day/week and awards one bonus under concurrency', async () => {
    await Promise.all([
      record('day-1-a', new Date('2026-03-02T15:00:00Z'), new Date('2026-03-02T15:01:00Z')),
      record('day-1-b', new Date('2026-03-02T18:00:00Z'), new Date('2026-03-02T18:01:00Z')),
    ]);
    await record('day-2', new Date('2026-03-03T15:00:00Z'), new Date('2026-03-03T15:01:00Z'));
    await Promise.all([
      record('day-3-a', new Date('2026-03-04T15:00:00Z'), new Date('2026-03-04T15:01:00Z')),
      record('day-3-b', new Date('2026-03-04T17:00:00Z'), new Date('2026-03-04T17:01:00Z')),
    ]);
    const facts = await owner.query<{
      daily_periods: string;
      weekly_periods: string;
      daily_completions: string;
      daily_bonus: string;
      daily_events: string;
      day_one_contributions: string;
    }>(
      `SELECT
       (SELECT count(*) FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$1 AND period.success)::text daily_periods,
       (SELECT count(*) FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$2 AND period.success)::text weekly_periods,
       (SELECT count(*) FROM streak_completion completion JOIN streak_progress progress
         ON progress.id=completion.streak_progress_id WHERE progress.streak_rule_id=$1)::text daily_completions,
       (SELECT count(*) FROM ledger_entry entry JOIN streak_completion completion
         ON entry.source_key='streak:' || completion.id::text || ':bonus'
         JOIN streak_progress progress ON progress.id=completion.streak_progress_id
         WHERE progress.streak_rule_id=$1 AND progress.membership_id=$3)::text daily_bonus,
       (SELECT count(*) FROM outbox_event event JOIN streak_progress progress
         ON progress.id=event.aggregate_id WHERE progress.streak_rule_id=$1
         AND event.event_type='streak.changed')::text daily_events,
       (SELECT count(*) FROM streak_contribution contribution JOIN streak_period period
         ON period.id=contribution.streak_period_id JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$1
         AND period.period_start_local='2026-03-02' AND contribution.kind='ACTIVITY')::text day_one_contributions`,
      [dailyRuleId, weeklyRuleId, membershipId],
    );
    expect(facts.rows[0]).toEqual({
      daily_periods: '3',
      weekly_periods: '1',
      daily_completions: '1',
      daily_bonus: '1',
      daily_events: '3',
      day_one_contributions: '2',
    });
  });

  it('uses received_at only for the inclusive 48-hour policy and persists later review', async () => {
    const occurredAt = new Date('2026-03-10T16:00:00Z');
    const exactBoundary = new Date('2026-03-13T04:00:00Z');
    await record('late-exact', occurredAt, exactBoundary);
    await record(
      'late-after',
      new Date('2026-03-11T16:00:00Z'),
      new Date('2026-03-14T04:00:00.001Z'),
    );
    const facts = await owner.query<{ exact_period: string; late_period: string; reviews: string }>(
      `SELECT
       (SELECT count(*) FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$1
         AND period.period_start_local='2026-03-10')::text exact_period,
       (SELECT count(*) FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$1
         AND period.period_start_local='2026-03-11')::text late_period,
       (SELECT count(*) FROM streak_late_review WHERE streak_rule_id=$1
         AND activity_id=(SELECT id FROM activity WHERE source_ref=$2))::text reviews`,
      [dailyRuleId, `${prefix}:late-after`],
    );
    expect(facts.rows[0]).toEqual({ exact_period: '1', late_period: '0', reviews: '1' });
    const beforeDelayedReceipt = await streaks.getBusiness(
      tenantId,
      membershipId,
      new Date('2026-03-11T20:00:00Z'),
    );
    const historicalDaily = beforeDelayedReceipt.items.find((item) => item.id === dailyRuleId);
    expect(
      historicalDaily?.history.some((period) => period.periodStartLocal === '2026-03-10'),
    ).toBe(false);
    expect(historicalDaily?.currentPeriodSuccess).toBe(false);
    const replay = await record(
      'late-after',
      new Date('2026-03-11T16:00:00Z'),
      new Date('2026-03-14T04:00:00.001Z'),
    );
    expect(replay.replayed).toBe(true);
    expect(
      (await owner.query('SELECT 1 FROM streak_late_review WHERE streak_rule_id=$1', [dailyRuleId]))
        .rowCount,
    ).toBe(1);
  });

  it('applies RETURN idempotently and preserves success while another contribution remains', async () => {
    const first = await record(
      'return-a',
      new Date('2026-03-20T15:00:00Z'),
      new Date('2026-03-20T15:01:00Z'),
    );
    await record('return-b', new Date('2026-03-20T16:00:00Z'), new Date('2026-03-20T16:01:00Z'));
    currentNow = new Date('2026-03-21T12:00:00Z');
    const command = {
      tenantId,
      activityId: first.result.activityId,
      kind: 'RETURN' as const,
      sourceRef: `${prefix}:return-a-full`,
      quantity: 1n,
      reason: 'Full return with another visit remaining',
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    };
    await adjustments.record(command);
    await adjustments.record(command);
    const beforeLast = await owner.query<{ success: boolean; reversals: string }>(
      `SELECT period.success,
        (SELECT count(*) FROM streak_contribution contribution
          WHERE contribution.streak_period_id=period.id AND contribution.kind='REVERSAL')::text reversals
       FROM streak_period period JOIN streak_progress progress ON progress.id=period.streak_progress_id
       WHERE progress.streak_rule_id=$1 AND period.period_start_local='2026-03-20'`,
      [dailyRuleId],
    );
    expect(beforeLast.rows[0]).toEqual({ success: true, reversals: '1' });

    const secondActivity = await owner.query<{ id: string }>(
      'SELECT id FROM activity WHERE tenant_id=$1 AND source_ref=$2',
      [tenantId, `${prefix}:return-b`],
    );
    currentNow = new Date('2026-03-21T12:01:00Z');
    await adjustments.record({
      ...command,
      activityId: secondActivity.rows[0]!.id,
      sourceRef: `${prefix}:return-b-full`,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    });
    const afterLast = await owner.query<{ success: boolean; invalidated_at: Date | null }>(
      `SELECT period.success,period.invalidated_at FROM streak_period period
       JOIN streak_progress progress ON progress.id=period.streak_progress_id
       WHERE progress.streak_rule_id=$1 AND period.period_start_local='2026-03-20'`,
      [dailyRuleId],
    );
    expect(afterLast.rows[0]!.success).toBe(false);
    expect(afterLast.rows[0]!.invalidated_at).not.toBeNull();

    const beforeReversal = await streaks.getBusiness(
      tenantId,
      membershipId,
      new Date('2026-03-20T17:00:00Z'),
    );
    const historicalPeriod = beforeReversal.items
      .find((item) => item.id === dailyRuleId)
      ?.history.find((period) => period.periodStartLocal === '2026-03-20');
    expect(historicalPeriod).toMatchObject({
      success: true,
      consecutiveSuccesses: 1,
      seriesStartedOn: '2026-03-20',
      invalidatedAt: null,
    });
  });

  it('lets an in-tolerance out-of-order Activity complete one new series without duplicate bonus', async () => {
    const first = await record(
      'unordered-first',
      new Date('2026-05-01T15:00:00Z'),
      new Date('2026-05-01T15:01:00Z'),
    );
    await record(
      'unordered-third',
      new Date('2026-05-03T15:00:00Z'),
      new Date('2026-05-03T15:01:00Z'),
    );
    const middle = await record(
      'unordered-middle',
      new Date('2026-05-02T15:00:00Z'),
      new Date('2026-05-04T12:00:00Z'),
    );
    const replay = await record(
      'unordered-middle',
      new Date('2026-05-02T15:00:00Z'),
      new Date('2026-05-04T12:00:00Z'),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.result.activityId).toBe(middle.result.activityId);
    const projection = await owner.query<{
      period_start_local: Date;
      consecutive_successes: number;
      series_started_on: Date;
    }>(
      `SELECT period.period_start_local,period.consecutive_successes,period.series_started_on
       FROM streak_period period JOIN streak_progress progress ON progress.id=period.streak_progress_id
       WHERE progress.streak_rule_id=$1 AND progress.membership_id=$2
         AND period.period_start_local BETWEEN '2026-05-01' AND '2026-05-03'
       ORDER BY period.period_start_local`,
      [dailyRuleId, membershipId],
    );
    expect(projection.rows.map((row) => row.consecutive_successes)).toEqual([1, 2, 3]);
    expect(projection.rows.map((row) => calendarDate(row.series_started_on))).toEqual([
      '2026-05-01',
      '2026-05-01',
      '2026-05-01',
    ]);
    const effectsQuery = `SELECT
       (SELECT count(*) FROM streak_completion completion JOIN streak_progress progress
         ON progress.id=completion.streak_progress_id WHERE progress.streak_rule_id=$1
         AND progress.membership_id=$2)::text completions,
       (SELECT count(*) FROM ledger_entry entry JOIN streak_completion completion
         ON entry.source_key='streak:'||completion.id::text||':bonus'
         JOIN streak_progress progress ON progress.id=completion.streak_progress_id
         WHERE progress.streak_rule_id=$1 AND progress.membership_id=$2)::text bonuses`;
    const beforeCorrection = await owner.query<{ completions: string; bonuses: string }>(
      effectsQuery,
      [dailyRuleId, membershipId],
    );
    expect(beforeCorrection.rows[0]).toEqual({ completions: '2', bonuses: '2' });

    currentNow = new Date('2026-05-04T12:01:00Z');
    await adjustments.record({
      tenantId,
      activityId: first.result.activityId,
      kind: 'RETURN',
      sourceRef: `${prefix}:unordered-first-return`,
      quantity: 1n,
      reason: 'Break the completed historical series',
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    await record(
      'unordered-fourth',
      new Date('2026-05-04T15:00:00Z'),
      new Date('2026-05-04T15:01:00Z'),
    );
    const effects = await owner.query<{ completions: string; bonuses: string }>(effectsQuery, [
      dailyRuleId,
      membershipId,
    ]);
    expect(effects.rows[0]).toEqual({ completions: '3', bonuses: '3' });
    const newSeries = await owner.query<{ series_started_on: Date }>(
      `SELECT completion.series_started_on
       FROM streak_completion completion JOIN streak_progress progress
         ON progress.id=completion.streak_progress_id
       WHERE progress.streak_rule_id=$1 AND progress.membership_id=$2
       ORDER BY completion.series_started_on`,
      [dailyRuleId, membershipId],
    );
    expect(newSeries.rows.map((row) => calendarDate(row.series_started_on))).toEqual([
      '2026-03-02',
      '2026-05-01',
      '2026-05-02',
    ]);
  });

  it('recalculates RETURN for SUSPENDED and CLOSED Memberships without a new bonus or rollback', async () => {
    const inactiveActivities = [];
    for (const [index, day] of ['2026-04-01', '2026-04-02'].entries()) {
      inactiveActivities.push(
        await record(
          `inactive-${index}`,
          new Date(`${day}T15:00:00Z`),
          new Date(`${day}T15:01:00Z`),
          inactiveMembershipId,
        ),
      );
    }
    await owner.query(
      `UPDATE membership SET status='SUSPENDED',suspended_at=$2,updated_at=$2
       WHERE id=$1`,
      [inactiveMembershipId, new Date('2026-04-03T12:00:00Z')],
    );
    currentNow = new Date('2026-04-03T12:01:00Z');
    await expect(
      adjustments.record({
        tenantId,
        activityId: inactiveActivities[0]!.result.activityId,
        kind: 'RETURN',
        sourceRef: `${prefix}:inactive-suspended-return`,
        quantity: 1n,
        reason: 'Historical correction while suspended',
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      }),
    ).resolves.toBeDefined();
    let facts = await owner.query<{ completions: string; bonuses: string; success: boolean }>(
      `SELECT
       (SELECT count(*) FROM streak_completion completion JOIN streak_progress progress
         ON progress.id=completion.streak_progress_id WHERE progress.streak_rule_id=$1
         AND progress.membership_id=$2)::text completions,
       (SELECT count(*) FROM ledger_entry entry JOIN loyalty_account account ON account.id=entry.account_id
         WHERE account.membership_id=$2 AND entry.source_key LIKE 'streak:%:bonus')::text bonuses,
       period.success FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$1
         AND progress.membership_id=$2 AND period.period_start_local='2026-04-01'`,
      [dailyRuleId, inactiveMembershipId],
    );
    expect(facts.rows[0]).toEqual({ completions: '0', bonuses: '0', success: false });

    await owner.query(
      `UPDATE membership SET status='CLOSED',closed_at=$2,updated_at=$2 WHERE id=$1`,
      [inactiveMembershipId, new Date('2026-04-04T12:00:00Z')],
    );
    currentNow = new Date('2026-04-04T12:01:00Z');
    await expect(
      adjustments.record({
        tenantId,
        activityId: inactiveActivities[1]!.result.activityId,
        kind: 'RETURN',
        sourceRef: `${prefix}:inactive-closed-return`,
        quantity: 1n,
        reason: 'Historical correction while closed',
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      }),
    ).resolves.toBeDefined();
    facts = await owner.query(
      `SELECT
       (SELECT count(*) FROM streak_completion completion JOIN streak_progress progress
         ON progress.id=completion.streak_progress_id WHERE progress.streak_rule_id=$1
         AND progress.membership_id=$2)::text completions,
       (SELECT count(*) FROM ledger_entry entry JOIN loyalty_account account ON account.id=entry.account_id
         WHERE account.membership_id=$2 AND entry.source_key LIKE 'streak:%:bonus')::text bonuses,
       period.success FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id WHERE progress.streak_rule_id=$1
         AND progress.membership_id=$2 AND period.period_start_local='2026-04-02'`,
      [dailyRuleId, inactiveMembershipId],
    );
    expect(facts.rows[0]).toEqual({ completions: '0', bonuses: '0', success: false });
  });

  it('enforces immutable configuration, tenant RLS, and Customer ownership', async () => {
    await expect(
      streaks.replaceDefinitions({ tenantId, programId, versionId, rules: [] }),
    ).rejects.toMatchObject({ code: 'STREAK_VERSION_IMMUTABLE' });
    await withTenantTransaction(runtime, otherTenantId, async (client) => {
      expect((await client.query('SELECT * FROM streak_rule')).rowCount).toBe(0);
      expect((await client.query('SELECT * FROM streak_progress')).rowCount).toBe(0);
    });
    await expect(
      streaks.getCustomer(otherCustomerId, membershipId, new Date('2026-03-04T18:00:00Z')),
    ).rejects.toMatchObject({ code: 'STREAK_MEMBERSHIP_NOT_FOUND' });
    const own = await streaks.getCustomer(
      customerId,
      membershipId,
      new Date('2026-03-04T18:00:00Z'),
    );
    expect(own.items).toHaveLength(2);
    const daily = own.items.find((item) => item.id === dailyRuleId);
    expect(daily?.consecutiveSuccesses).toBe(3);
    expect(daily?.lastBreakPeriodStartLocal).toBeNull();
    expect(daily?.history.map((period) => period.periodStartLocal)).toEqual([
      '2026-03-04',
      '2026-03-03',
      '2026-03-02',
    ]);
  });

  it('rejects int4 and bigint overflow inside PostgreSQL before any rule is written', async () => {
    const draftVersionId = randomUUID();
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,44,'VISITS','DRAFT','America/New_York',$4,NULL,$4,$4,NULL,NULL)`,
      [draftVersionId, tenantId, programId, createdAt],
    );
    const invalidRule = {
      id: randomUUID(),
      name: 'PostgreSQL bounds',
      period: 'DAILY',
      timezone: 'America/New_York',
      targetPeriods: 1,
      bonusUnits: '0',
    };
    const replace = (rule: typeof invalidRule) =>
      withTenantTransaction(runtime, tenantId, (client) =>
        client.query('SELECT fideleo_replace_streak_rules($1,$2,$3,$4,$5)', [
          tenantId,
          programId,
          draftVersionId,
          JSON.stringify([rule]),
          currentNow,
        ]),
      );
    await expect(replace({ ...invalidRule, targetPeriods: 2_147_483_648 })).rejects.toMatchObject({
      code: 'P4401',
    });
    await expect(
      replace({ ...invalidRule, id: randomUUID(), bonusUnits: '9223372036854775808' }),
    ).rejects.toMatchObject({ code: 'P4401' });
    expect(
      (
        await owner.query(
          'SELECT count(*)::integer AS count FROM streak_rule WHERE program_version_id=$1',
          [draftVersionId],
        )
      ).rows[0],
    ).toEqual({ count: 0 });
  });

  it('keeps historical Activities on their immutable ProgramVersion timezone', async () => {
    const nextVersionId = randomUUID();
    const tokyoRuleId = randomUUID();
    const publication = new Date('2026-07-01T00:00:00Z');
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,2,'VISITS','DRAFT','Asia/Tokyo',$4,NULL,$4,$4,NULL,NULL)`,
      [nextVersionId, tenantId, programId, publication],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, nextVersionId, { type: 'FIXED_VISIT' }, publication],
    );
    await streaks.replaceDefinitions({
      tenantId,
      programId,
      versionId: nextVersionId,
      rules: [
        {
          id: tokyoRuleId,
          tenantId,
          programVersionId: nextVersionId,
          name: 'Tokyo daily',
          period: 'DAILY',
          timezone: 'Asia/Tokyo',
          targetPeriods: 1,
          bonusUnits: 0n,
        },
      ],
    });
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        tenantId,
        programId,
        nextVersionId,
        publication,
      ]),
    );
    const historical = await record(
      'historical-old-timezone',
      new Date('2026-06-30T15:00:00Z'),
      new Date('2026-07-01T12:00:00Z'),
    );
    const current = await record(
      'current-new-timezone',
      new Date('2026-07-01T15:00:00Z'),
      new Date('2026-07-01T15:01:00Z'),
    );
    const historicalLate = await record(
      'historical-retired-review',
      new Date('2026-06-25T15:00:00Z'),
      new Date('2026-07-01T15:02:00Z'),
    );
    const facts = await owner.query<{
      source_ref: string;
      program_version_id: string;
      timezone: string;
      period_start_local: Date;
    }>(
      `SELECT activity.source_ref,activity.program_version_id,rule.timezone,period.period_start_local
       FROM activity JOIN streak_contribution contribution ON contribution.activity_id=activity.id
         AND contribution.kind='ACTIVITY'
       JOIN streak_period period ON period.id=contribution.streak_period_id
       JOIN streak_progress progress ON progress.id=period.streak_progress_id
       JOIN streak_rule rule ON rule.id=progress.streak_rule_id
       WHERE activity.id IN ($1,$2) AND rule.period='DAILY'
       ORDER BY activity.source_ref`,
      [historical.result.activityId, current.result.activityId],
    );
    const old = facts.rows.find((row) => row.source_ref.endsWith('historical-old-timezone'))!;
    const next = facts.rows.find((row) => row.source_ref.endsWith('current-new-timezone'))!;
    expect(old.program_version_id).toBe(versionId);
    expect(old.timezone).toBe('America/New_York');
    expect(calendarDate(old.period_start_local)).toBe('2026-06-30');
    expect(next.program_version_id).toBe(nextVersionId);
    expect(next.timezone).toBe('Asia/Tokyo');
    expect(calendarDate(next.period_start_local)).toBe('2026-07-02');
    const visibleReview = await streaks.getCustomer(
      customerId,
      membershipId,
      new Date('2026-07-01T16:00:00Z'),
    );
    expect(visibleReview.programVersionId).toBe(nextVersionId);
    expect(visibleReview.historicalPendingReviewCount).toBe(3);
    expect(visibleReview.historicalLateReviews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          streakRuleId: dailyRuleId,
          programVersionId: versionId,
          activityId: historicalLate.result.activityId,
          status: 'PENDING',
        }),
      ]),
    );
  });

  it('does not award a completed series again when a timely Activity prepends it', async () => {
    const prependVersionId = randomUUID();
    const prependRuleId = randomUUID();
    const publication = new Date('2026-08-01T00:00:00Z');
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,3,'VISITS','DRAFT','America/New_York',$4,NULL,$4,$4,NULL,NULL)`,
      [prependVersionId, tenantId, programId, publication],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, prependVersionId, { type: 'FIXED_VISIT' }, publication],
    );
    await streaks.replaceDefinitions({
      tenantId,
      programId,
      versionId: prependVersionId,
      rules: [
        {
          id: prependRuleId,
          tenantId,
          programVersionId: prependVersionId,
          name: 'Two days with prepend',
          period: 'DAILY',
          timezone: 'America/New_York',
          targetPeriods: 2,
          bonusUnits: 7n,
        },
      ],
    });
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,2,$4)', [
        tenantId,
        programId,
        prependVersionId,
        publication,
      ]),
    );
    await record(
      'prepend-second',
      new Date('2026-08-02T15:00:00Z'),
      new Date('2026-08-02T15:01:00Z'),
    );
    await record(
      'prepend-third',
      new Date('2026-08-03T15:00:00Z'),
      new Date('2026-08-03T15:01:00Z'),
    );
    await record(
      'prepend-first-late',
      new Date('2026-08-01T15:00:00Z'),
      new Date('2026-08-03T16:00:00Z'),
    );
    const facts = await owner.query<{
      completions: string;
      bonuses: string;
      events: string;
      consecutive_successes: number;
      series_started_on: Date;
    }>(
      `SELECT
       (SELECT count(*) FROM streak_completion completion JOIN streak_progress progress
         ON progress.id=completion.streak_progress_id WHERE progress.streak_rule_id=$1)::text completions,
       (SELECT count(*) FROM ledger_entry entry JOIN streak_completion completion
         ON entry.source_key='streak:'||completion.id::text||':bonus'
         JOIN streak_progress progress ON progress.id=completion.streak_progress_id
         WHERE progress.streak_rule_id=$1)::text bonuses,
       (SELECT count(*) FROM outbox_event event JOIN streak_progress progress
         ON progress.id=event.aggregate_id WHERE progress.streak_rule_id=$1
         AND event.event_type='streak.changed')::text events,
       period.consecutive_successes,period.series_started_on
       FROM streak_period period JOIN streak_progress progress
         ON progress.id=period.streak_progress_id
       WHERE progress.streak_rule_id=$1 AND period.period_start_local='2026-08-03'`,
      [prependRuleId],
    );
    expect(facts.rows[0]).toMatchObject({
      completions: '1',
      bonuses: '1',
      events: '3',
      consecutive_successes: 3,
    });
    expect(calendarDate(facts.rows[0]!.series_started_on)).toBe('2026-08-01');
  });
});
