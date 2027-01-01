import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresCustomer360Repository } from './customer-360';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { PostgresTierGateway } from './tiers';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';

const owner = new Pool({
  connectionString:
    process.env.DATABASE_MIGRATION_URL ??
    'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo',
});
const runtime = new Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo',
});
const repository = new PostgresCustomer360Repository(runtime);
const programs: string[] = [];
const day = 86_400_000;
async function fixture(ageDays = 1) {
  const tenant = randomUUID(),
    customer = randomUUID(),
    member = randomUUID(),
    store = randomUUID(),
    program = randomUUID(),
    version = randomUUID(),
    tier = randomUUID();
  const at = new Date(Date.now() - ageDays * day);
  await owner.query(
    `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Freshness',$1::uuid::text,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',$2,$2)`,
    [tenant, at],
  );
  await owner.query(
    `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,'freshness@example.test',$2,'ACTIVE',$2,$2)`,
    [customer, at],
  );
  await owner.query(
    `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
    [member, tenant, customer, at],
  );
  await owner.query(
    `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,brand_config,version,created_at,updated_at) VALUES($1,$2,'Freshness','freshness','UTC','ACTIVE','{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',NULL,1,$3,$3)`,
    [store, tenant, at],
  );
  await owner.query(
    `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'Freshness','ACTIVE',$3,$3)`,
    [program, tenant, at],
  );
  programs.push(program);
  await owner.query(
    `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,$4,$4)`,
    [version, tenant, program, at],
  );
  await owner.query(
    `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
    [randomUUID(), tenant, version, at],
  );
  await owner.query(
    `INSERT INTO tier_definition(id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,created_at,updated_at) VALUES($1,$2,$3,1,'Gold',10,365,'{"rewardGrants":[]}',$4,$4)`,
    [tier, tenant, version, at],
  );
  await withTenantTransaction(runtime, tenant, (c) =>
    c.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
      tenant,
      program,
      version,
      at,
    ]),
  );
  const earn = (occurredAt = at) =>
    new PostgresActivityCommandGateway(runtime, () => occurredAt, randomUUID).record({
      tenantId: tenant,
      membershipId: member,
      storeId: store,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: randomUUID(),
      occurredAt,
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: 'system:freshness-test',
      requestId: randomUUID(),
    });
  const settle = () =>
    new PostgresTierGateway(runtime).reevaluate({
      tenantId: tenant,
      membershipId: member,
      asOf: new Date(),
      actorRef: 'system:tier-reevaluation-worker',
      requestId: randomUUID(),
    });
  return { tenant, customer, member, program, version, tier, at, earn, settle };
}
async function materialized(member: string) {
  return (
    await owner.query(
      `SELECT (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM tier_assignment a WHERE a.membership_id=$1) assignments,(SELECT to_jsonb(s) FROM tier_reevaluation_state s WHERE s.membership_id=$1) state,(SELECT count(*) FROM outbox_event WHERE aggregate_id=$1) events,(SELECT count(*) FROM reward_grant WHERE membership_id=$1) grants`,
      [member],
    )
  ).rows[0];
}
afterEach(async () => {
  await owner.query(
    'UPDATE tier_reevaluation_state SET next_reevaluation_at=NULL WHERE program_id=ANY($1::uuid[])',
    [programs],
  );
  await owner.query(
    "UPDATE loyalty_program SET status='RETIRED',updated_at=clock_timestamp() WHERE id=ANY($1::uuid[])",
    [programs],
  );
});
afterAll(async () => {
  await Promise.all([owner.end(), runtime.end()]);
});

describe('Customer 360 tier history projection freshness', () => {
  it('keeps the synchronization reader tenant-scoped and denies Customer, unscoped and worker access', async () => {
    const f = await fixture();
    await f.earn();
    const sql =
      'SELECT fideleo_customer_360_tier_current($1,$2,$3,$4,$5,clock_timestamp()) AS current';
    const values = [f.tenant, f.member, f.program, f.version, f.tier];
    await expect(runtime.query(sql, values)).rejects.toMatchObject({ code: '42501' });
    await expect(
      withCustomerTransaction(runtime, f.customer, (c) => c.query(sql, values)),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtime, randomUUID(), (c) => c.query(sql, values)),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtime, f.tenant, (c) =>
        c.query(sql, [f.tenant, randomUUID(), f.program, f.version, f.tier]),
      ),
    ).rejects.toMatchObject({ code: 'P4601' });
    await expect(runtime.query('SELECT * FROM tier_reevaluation_state')).rejects.toMatchObject({
      code: '42501',
    });
    const rights = await owner.query(
      "SELECT has_function_privilege('fideleo_worker','fideleo_customer_360_tier_current(uuid,uuid,uuid,uuid,uuid,timestamptz)','EXECUTE') AS worker",
    );
    expect(rights.rows[0].worker).toBe(false);
    expect(
      (await withTenantTransaction(runtime, f.tenant, (c) => c.query(sql, values))).rows[0].current,
    ).toBe(true);
  });
  it('uses the exact due boundary and rejects a future state or a mismatched active assignment', async () => {
    const f = await fixture();
    await f.earn();
    const due = new Date(Date.now() + 60_000).toISOString();
    await owner.query(
      'UPDATE tier_reevaluation_state SET next_reevaluation_at=$2 WHERE membership_id=$1',
      [f.member, due],
    );
    const read = (delta: string, tier: string | null = f.tier) =>
      withTenantTransaction(runtime, f.tenant, (c) =>
        c.query(
          'SELECT fideleo_customer_360_tier_current($1,$2,$3,$4,$5,$6::timestamptz + $7::interval) AS current',
          [f.tenant, f.member, f.program, f.version, tier, due, delta],
        ),
      );
    expect((await read('-1 microsecond')).rows[0].current).toBe(true);
    expect((await read('0 microseconds')).rows[0].current).toBe(false);
    expect((await read('-1 microsecond', null)).rows[0].current).toBe(false);
    expect((await read('-1 microsecond', randomUUID())).rows[0].current).toBe(false);
    await owner.query(
      "UPDATE tier_reevaluation_state SET updated_at=clock_timestamp()+interval '1 day' WHERE membership_id=$1",
      [f.member],
    );
    expect((await repository.get(f.tenant, f.member, true)).engagement?.freshness.status).toBe(
      'STALE',
    );
  });
  it.each(['SUSPENDED', 'CLOSED'])(
    'retains read-only freshness for %s Memberships',
    async (status) => {
      const f = await fixture();
      await f.earn();
      await owner.query(
        "UPDATE membership SET status=$2,suspended_at=CASE WHEN $2='SUSPENDED' THEN statement_timestamp() END,closed_at=CASE WHEN $2='CLOSED' THEN statement_timestamp() END,updated_at=statement_timestamp() WHERE id=$1",
        [f.member, status],
      );
      const before = await materialized(f.member);
      const detail = await repository.get(f.tenant, f.member, true);
      expect(detail.profile.status).toBe(status);
      expect(detail.engagement?.freshness.status).toBe('CURRENT');
      expect(await materialized(f.member)).toEqual(before);
    },
  );

  it('marks time-only window expiry stale without mutating history, then becomes current after reevaluation', async () => {
    const f = await fixture(366);
    await f.earn();
    const before = await materialized(f.member);
    const detail = await repository.get(f.tenant, f.member, true);
    expect(detail.engagement?.tier).toMatchObject({
      name: null,
      qualifyingUnits: '0',
      history: [{ name: 'Gold', endsAt: null }],
    });
    expect(detail.engagement?.freshness).toMatchObject({ status: 'STALE', sourceAsOf: null });
    expect(detail.loyalty?.freshness.status).toBe('CURRENT');
    expect(await materialized(f.member)).toEqual(before);
    await f.settle();
    const settled = await repository.get(f.tenant, f.member, true);
    expect(settled.engagement?.freshness.status).toBe('CURRENT');
    expect(settled.engagement?.tier?.history[0]?.endsAt).not.toBeNull();
  });
  it('does not call a never-materialized Membership current, including an empty computed tier', async () => {
    const f = await fixture();
    const detail = await repository.get(f.tenant, f.member, true);
    expect(detail.engagement?.tier).toMatchObject({ name: null, history: [] });
    expect(detail.engagement?.freshness).toMatchObject({ status: 'STALE', sourceAsOf: null });
    await f.settle();
    expect((await repository.get(f.tenant, f.member, true)).engagement?.freshness.status).toBe(
      'CURRENT',
    );
  });
  it('treats backfill rescheduling as pending rather than a completed projection watermark', async () => {
    const f = await fixture();
    await f.earn();
    expect((await repository.get(f.tenant, f.member, true)).engagement?.freshness.status).toBe(
      'CURRENT',
    );
    await owner.query(
      `UPDATE tier_reevaluation_state SET next_reevaluation_at=clock_timestamp(),updated_at=clock_timestamp() WHERE membership_id=$1`,
      [f.member],
    );
    expect((await repository.get(f.tenant, f.member, true)).engagement?.freshness).toMatchObject({
      status: 'STALE',
      sourceAsOf: null,
    });
  });
  it('detects a published version without tiers before the backfill has visited the Membership', async () => {
    const f = await fixture();
    await f.earn();
    const version = randomUUID(),
      at = new Date(Date.now() - 1000);
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,2,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [version, f.tenant, f.program, at],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), f.tenant, version, at],
    );
    await withTenantTransaction(runtime, f.tenant, (c) =>
      c.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        f.tenant,
        f.program,
        version,
        at,
      ]),
    );
    const detail = await repository.get(f.tenant, f.member, true);
    expect(detail.engagement?.tier).toMatchObject({
      name: null,
      history: [{ name: 'Gold', endsAt: null }],
    });
    expect(detail.engagement?.freshness.status).toBe('STALE');
    await f.settle();
    expect((await repository.get(f.tenant, f.member, true)).engagement?.freshness.status).toBe(
      'CURRENT',
    );
  });

  it('explains the departure risk from net visits, and hides it outside CRM (FID-60)', async () => {
    const f = await fixture(100);
    await f.earn();
    expect((await repository.get(f.tenant, f.member, true)).departureRisk).toMatchObject({
      level: 'UNKNOWN',
      score: null,
      factors: { memberDays: 100, totalVisits: 1, daysSinceLastVisit: 100 },
    });
    await f.earn(new Date(Date.now() - 45 * day));
    await f.earn(new Date(Date.now() - 40 * day));
    const last = await f.earn(new Date(Date.now() - 20 * day));
    // R = 20/60, F = 1 - 1/2 : 100 × (0,7 × 0,333 + 0,3 × 0,5) = 38.
    expect((await repository.get(f.tenant, f.member, true)).departureRisk).toMatchObject({
      version: 'H1',
      level: 'LOW',
      score: 38,
      factors: { daysSinceLastVisit: 20, visitsLast30Days: 1, visitsPrevious30Days: 2 },
    });
    await new PostgresLoyaltyAdjustmentCommandGateway(runtime).record({
      tenantId: f.tenant,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef: 'system:freshness-test',
      activityId: last.result.activityId,
      kind: 'CORRECTION',
      sourceRef: randomUUID(),
      quantity: 10n,
      reason: 'Passage scanné par erreur',
    });
    expect((await repository.get(f.tenant, f.member, true)).departureRisk).toMatchObject({
      level: 'HIGH',
      factors: { totalVisits: 3, daysSinceLastVisit: 40, visitsLast30Days: 0 },
    });
    expect((await repository.get(f.tenant, f.member, false)).departureRisk).toBeNull();
    await owner.query(
      "UPDATE membership SET status='SUSPENDED',suspended_at=statement_timestamp(),updated_at=statement_timestamp() WHERE id=$1",
      [f.member],
    );
    expect((await repository.get(f.tenant, f.member, true)).departureRisk).toBeNull();
  });
});
