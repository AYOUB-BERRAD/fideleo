import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GrantRewardCommand } from '@fideleo/domain';
import { PostgresRewardGrantGateway } from './reward-grants';
import { PostgresRewardCatalogGateway } from './rewards';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid35-db-${randomUUID().slice(0, 8)}`;
const base = new Date('2036-01-01T00:00:00.000Z');

describe('PostgreSQL reward grants', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  let tick = base.getTime();
  const now = () => new Date(++tick);
  const grants = new PostgresRewardGrantGateway(runtimePool, now, randomUUID);
  const concurrentGrants = new PostgresRewardGrantGateway(concurrencyPool, now, randomUUID);
  const rewards = new PostgresRewardCatalogGateway(runtimePool, now, randomUUID);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const customerA = randomUUID();
  const customerA2 = randomUUID();
  const customerB = randomUUID();
  const membershipA = randomUUID();
  const membershipA2 = randomUUID();
  const membershipB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();
  const programVersionA = randomUUID();
  const programVersionB = randomUUID();
  const storeA = randomUUID();
  const actorRef = `internal-producer:${randomUUID()}`;
  let rewardId: string;
  let rewardVersionId: string;

  async function seedProgram(
    tenantId: string,
    programId: string,
    versionId: string,
    unit: 'POINTS' | 'VISITS',
  ) {
    await ownerPool.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
      [programId, tenantId, `${prefix}-${unit}`, base],
    );
    await ownerPool.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at
       ) VALUES($1,$2,$3,1,$4,'DRAFT','UTC',$5,NULL,$5,$5,NULL,NULL)`,
      [versionId, tenantId, programId, unit, base],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule(
         id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at
       ) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [
        randomUUID(),
        tenantId,
        versionId,
        unit === 'POINTS' ? { type: 'FIXED_POINTS', units: 1 } : { type: 'FIXED_VISIT' },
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
           id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at
         ) VALUES($1,$2,$3,'ACTIVE','fr-FR',$4,$5,$5,NULL)`,
        [tenantId, `FID-35 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, base],
      );
    }
    await seedProgram(tenantA, programA, programVersionA, 'POINTS');
    await seedProgram(tenantB, programB, programVersionB, 'VISITS');
    for (const [customerId, subject] of [
      [customerA, 'a1'],
      [customerA2, 'a2'],
      [customerB, 'b1'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO customer(
           id,provider,subject,verified_email,email_verified_at,status,
           created_at,updated_at,closed_at
         ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [customerId, `${prefix}-${subject}`, `${prefix}-${subject}@example.test`, base],
      );
    }
    for (const [id, tenantId, customerId] of [
      [membershipA, tenantA, customerA],
      [membershipA2, tenantA, customerA2],
      [membershipB, tenantB, customerB],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO membership(
           id,tenant_id,customer_id,status,created_at,updated_at,
           suspended_at,closed_at,reactivated_at
         ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [id, tenantId, customerId, base],
      );
    }
    await ownerPool.query(
      `INSERT INTO store(
         id,tenant_id,name,code,timezone,status,google_review_url,hours,
         brand_config,version,created_at,updated_at,suspended_at
       ) VALUES($1,$2,'Grant store',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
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
    const created = await rewards.create({
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      programId: programA,
      name: 'Café historique',
      unit: 'POINTS',
      description: 'Description figée v1',
      costUnits: 9_223_372_036_854_775_807n,
      conditions: { kind: 'TERMS', summary: 'Condition historique v1.' },
    });
    rewardId = created.result.reward.id;
    rewardVersionId = created.result.versions[0]!.id;
    await rewards.publish({
      tenantId: tenantA,
      rewardId,
      versionId: rewardVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    await rewards.updateStock({
      tenantId: tenantA,
      rewardId,
      storeId: storeA,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 10n,
      reason: 'grant isolation baseline',
    });
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  function command(overrides: Partial<GrantRewardCommand> = {}): GrantRewardCommand {
    return {
      tenantId: tenantA,
      membershipId: membershipA,
      rewardVersionId,
      sourceType: 'CHALLENGE',
      sourceRef: `challenge:${randomUUID()}`,
      grantedAt: new Date('2036-02-01T10:00:00.000Z'),
      expiresAt: new Date('2036-03-01T10:00:00.000Z'),
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      ...overrides,
    };
  }

  it('attributes one durable grant for the same source across technical keys', async () => {
    const firstCommand = command();
    const first = await grants.grant(firstCommand);
    const technicalReplay = await grants.grant(firstCommand);
    const sourceReplay = await grants.grant({
      ...firstCommand,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    });
    expect(first.replayed).toBe(false);
    expect(technicalReplay.replayed).toBe(true);
    expect(sourceReplay.replayed).toBe(true);
    expect(sourceReplay.result).toEqual(first.result);
    const proof = await ownerPool.query<{ grants: string; events: string; audits: string }>(
      `SELECT
         (SELECT count(*) FROM reward_grant WHERE id = $1)::text AS grants,
         (SELECT count(*) FROM outbox_event WHERE aggregate_id = $1
           AND event_type = 'reward.granted')::text AS events,
         (SELECT count(*) FROM audit_event WHERE resource_id = $1
           AND action = 'reward.granted')::text AS audits`,
      [first.result.id],
    );
    expect(proof.rows[0]).toEqual({ grants: '1', events: '1', audits: '1' });
    await expect(
      grants.grant({
        ...firstCommand,
        rewardVersionId: programVersionA,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'REWARD_GRANT_SOURCE_CONFLICT' });
  });

  it('converges 12 concurrent source deliveries to one grant and one event', async () => {
    const firstCommand = command({ sourceRef: `race:${randomUUID()}` });
    const attempts = await Promise.all(
      Array.from({ length: 12 }, () =>
        concurrentGrants.grant({
          ...firstCommand,
          idempotencyKey: randomUUID(),
          requestId: randomUUID(),
        }),
      ),
    );
    expect(new Set(attempts.map(({ result }) => result.id)).size).toBe(1);
    expect(attempts.filter(({ replayed }) => !replayed)).toHaveLength(1);
    const id = attempts[0]!.result.id;
    const proof = await ownerPool.query<{ grants: string; events: string }>(
      `SELECT
         (SELECT count(*) FROM reward_grant WHERE id = $1)::text AS grants,
         (SELECT count(*) FROM outbox_event WHERE aggregate_id = $1
           AND event_type = 'reward.granted')::text AS events`,
      [id],
    );
    expect(proof.rows[0]).toEqual({ grants: '1', events: '1' });
  });

  it('rejects a DRAFT version, an ineligible Membership and incoherent dates', async () => {
    const draftReward = await rewards.create({
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      programId: programA,
      name: 'Draft only',
      unit: 'POINTS',
      description: 'Not published',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
    });
    await expect(
      grants.grant(
        command({
          rewardVersionId: draftReward.result.versions[0]!.id,
          sourceRef: `draft:${randomUUID()}`,
        }),
      ),
    ).rejects.toMatchObject({ code: 'REWARD_GRANT_VERSION_NOT_AVAILABLE' });
    await expect(
      grants.grant(command({ membershipId: membershipB, sourceRef: `member:${randomUUID()}` })),
    ).rejects.toMatchObject({ code: 'REWARD_GRANT_MEMBERSHIP_NOT_ELIGIBLE' });
    await expect(
      grants.grant(
        command({
          sourceRef: `dates:${randomUUID()}`,
          expiresAt: new Date('2036-02-01T10:00:00.000Z'),
        }),
      ),
    ).rejects.toMatchObject({ code: 'REWARD_GRANT_INVALID' });
    await expect(
      grants.grant(
        command({
          sourceRef: `before-publication:${randomUUID()}`,
          grantedAt: new Date(base.getTime() - 1),
          expiresAt: null,
        }),
      ),
    ).rejects.toMatchObject({ code: 'REWARD_GRANT_VERSION_NOT_AVAILABLE' });
  });

  it('keeps historical cost and conditions readable after a new publication and replay', async () => {
    const original = command({ sourceRef: `history:${randomUUID()}`, expiresAt: null });
    const grant = await grants.grant(original);
    const draft = await rewards.createDraft({
      tenantId: tenantA,
      rewardId,
      unit: 'POINTS',
      description: 'Description v2',
      costUnits: 1n,
      conditions: { kind: 'ALWAYS' },
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    const v2 = draft.result.versions.find(({ status }) => status === 'DRAFT')!;
    await rewards.publish({
      tenantId: tenantA,
      rewardId,
      versionId: v2.id,
      expectedPublishedVersion: 1,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    const replay = await grants.grant({
      ...original,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    });
    expect(replay.result.id).toBe(grant.result.id);
    expect(replay.result.rewardVersionId).toBe(rewardVersionId);
    const page = await grants.listCustomer(customerA, membershipA, {
      limit: 50,
      cursor: null,
      now: new Date('2036-02-02T00:00:00.000Z'),
    });
    expect(page.items.find(({ grant: item }) => item.id === grant.result.id)).toMatchObject({
      rewardVersion: 1,
      description: 'Description figée v1',
      costUnits: 9_223_372_036_854_775_807n,
      conditions: { kind: 'TERMS', summary: 'Condition historique v1.' },
    });
    const unrelatedRetired = await withCustomerTenantTransaction(
      runtimePool,
      customerA,
      tenantA,
      (client) =>
        client.query('SELECT id FROM reward_version WHERE id = $1 AND status = $2', [
          rewardVersionId,
          'RETIRED',
        ]),
    );
    expect(unrelatedRetired.rows).toEqual([]);
  });

  it('derives exact time validity, supports no expiry and paginates a second page', async () => {
    const start = new Date('2036-04-01T10:00:00.000Z');
    const end = new Date('2036-04-01T11:00:00.000Z');
    const dated = await grants.grant(
      command({
        rewardVersionId: (await rewards.getBusiness(tenantA, rewardId))!.versions.find(
          ({ status }) => status === 'PUBLISHED',
        )!.id,
        sourceRef: `dated:${randomUUID()}`,
        grantedAt: start,
        expiresAt: end,
      }),
    );
    const never = await grants.grant(
      command({
        rewardVersionId: dated.result.rewardVersionId,
        sourceRef: `never:${randomUUID()}`,
        grantedAt: new Date(start.getTime() + 1),
        expiresAt: null,
      }),
    );
    const validity = async (at: Date) =>
      (
        await grants.listCustomer(customerA, membershipA, { limit: 50, cursor: null, now: at })
      ).items.find(({ grant }) => grant.id === dated.result.id)?.validity;
    expect(await validity(new Date(start.getTime() - 1))).toBe('NOT_YET_VALID');
    expect(await validity(new Date(end.getTime() - 1))).toBe('VALID');
    expect(await validity(end)).toBe('EXPIRED');
    expect(await validity(new Date(end.getTime() + 1))).toBe('EXPIRED');
    const expiredReplay = await grants.grant({
      ...command({
        rewardVersionId: dated.result.rewardVersionId,
        sourceRef: dated.result.sourceRef,
        grantedAt: start,
        expiresAt: end,
      }),
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
    });
    expect(expiredReplay).toMatchObject({ replayed: true, result: { id: dated.result.id } });
    expect(await validity(new Date(end.getTime() + 1))).toBe('EXPIRED');
    const firstPage = await grants.listCustomer(customerA, membershipA, {
      limit: 1,
      cursor: null,
      now: end,
    });
    expect(firstPage.nextCursor).not.toBeNull();
    const decoded = JSON.parse(
      Buffer.from(firstPage.nextCursor!, 'base64url').toString('utf8'),
    ) as { grantedAt: string; id: string };
    const secondPage = await grants.listCustomer(customerA, membershipA, {
      limit: 1,
      cursor: { grantedAt: new Date(decoded.grantedAt), id: decoded.id },
      now: end,
    });
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0]!.grant.id).not.toBe(firstPage.items[0]!.grant.id);
    expect(
      (
        await grants.listCustomer(customerA, membershipA, {
          limit: 50,
          cursor: null,
          now: new Date('2126-01-01T00:00:00.000Z'),
        })
      ).items.find(({ grant }) => grant.id === never.result.id)?.validity,
    ).toBe('VALID');
  });

  it('enforces tenant, Customer and runtime mutation isolation and the reusable SQL guard', async () => {
    const published = (await rewards.getBusiness(tenantA, rewardId))!.versions.find(
      ({ status }) => status === 'PUBLISHED',
    )!;
    const granted = await grants.grant(
      command({ rewardVersionId: published.id, sourceRef: `scope:${randomUUID()}` }),
    );
    await expect(
      grants.listCustomer(customerA2, membershipA, { limit: 25, cursor: null, now: now() }),
    ).rejects.toMatchObject({ code: 'REWARD_GRANT_NOT_FOUND' });
    await expect(
      withTenantTransaction(runtimePool, tenantB, (client) =>
        client.query('SELECT fideleo_assert_reward_grant_usable($1,$2,$3,$4)', [
          tenantA,
          granted.result.id,
          membershipA,
          granted.result.grantedAt,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE reward_grant SET source_ref = $1 WHERE id = $2', [
          'changed',
          granted.result.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      ownerPool.query('UPDATE reward_grant SET membership_id = $1 WHERE id = $2', [
        membershipA2,
        granted.result.id,
      ]),
    ).rejects.toMatchObject({ code: 'P3506' });
    await expect(
      ownerPool.query('DELETE FROM reward_version WHERE id = $1', [granted.result.rewardVersionId]),
    ).rejects.toMatchObject({ code: 'P3408' });
    await expect(
      withCustomerTenantTransaction(runtimePool, customerA, tenantA, (client) =>
        client.query('SELECT fideleo_insert_reward_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
          randomUUID(),
          tenantA,
          membershipA,
          published.id,
          'TEST',
          randomUUID(),
          base,
          null,
          'customer',
          randomUUID(),
          base,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await withTenantTransaction(runtimePool, tenantA, (client) =>
      client.query('SELECT fideleo_assert_reward_grant_usable($1,$2,$3,$4)', [
        tenantA,
        granted.result.id,
        membershipA,
        granted.result.grantedAt,
      ]),
    );
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('SELECT fideleo_assert_reward_grant_usable($1,$2,$3,$4)', [
          tenantA,
          granted.result.id,
          membershipA,
          granted.result.expiresAt,
        ]),
      ),
    ).rejects.toMatchObject({ code: 'P3507' });
  });

  it('does not touch ledger, loyalty holds or stock and rolls back every grant effect on failure', async () => {
    const published = (await rewards.getBusiness(tenantA, rewardId))!.versions.find(
      ({ status }) => status === 'PUBLISHED',
    )!;
    const effectSql = `SELECT
         (SELECT count(*) FROM ledger_entry WHERE tenant_id = $1)::text AS ledger,
         (SELECT count(*) FROM loyalty_hold WHERE tenant_id = $1)::text AS holds,
         stock.remaining_quantity::text AS remaining,
         stock.reserved_quantity::text AS reserved
       FROM reward_store_stock stock WHERE stock.tenant_id = $1 AND stock.reward_id = $2`;
    const before = await ownerPool.query<{
      ledger: string;
      holds: string;
      remaining: string;
      reserved: string;
    }>(effectSql, [tenantA, rewardId]);
    await grants.grant(
      command({ rewardVersionId: published.id, sourceRef: `no-effects:${randomUUID()}` }),
    );
    const after = await ownerPool.query(effectSql, [tenantA, rewardId]);
    expect(after.rows).toEqual(before.rows);

    const countSql = `SELECT
         (SELECT count(*) FROM reward_grant WHERE tenant_id = $1)::text AS grants,
         (SELECT count(*) FROM outbox_event WHERE tenant_id = $1)::text AS events,
         (SELECT count(*) FROM audit_event WHERE tenant_id = $1)::text AS audits`;
    const countsBefore = await ownerPool.query<{
      grants: string;
      events: string;
      audits: string;
    }>(countSql, [tenantA]);
    for (const failurePoint of ['after-grant', 'after-outbox'] as const) {
      const failing = new PostgresRewardGrantGateway(
        runtimePool,
        now,
        randomUUID,
        async (point) => {
          if (point === failurePoint) throw new Error(`deliberate ${failurePoint} rollback`);
        },
      );
      await expect(
        failing.grant(
          command({
            rewardVersionId: published.id,
            sourceRef: `rollback:${failurePoint}:${randomUUID()}`,
          }),
        ),
      ).rejects.toThrow(`deliberate ${failurePoint} rollback`);
    }
    const countsAfter = await ownerPool.query(countSql, [tenantA]);
    expect(countsAfter.rows).toEqual(countsBefore.rows);
  });
});
