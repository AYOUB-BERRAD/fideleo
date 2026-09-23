import { randomUUID } from 'node:crypto';
import { createLedgerEntry } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import { PostgresLoyaltyHoldGateway } from './loyalty-fifo';
import { PostgresRedemptionExpirationProcessor, PostgresRedemptionGateway } from './redemptions';
import { PostgresRewardGrantGateway } from './reward-grants';
import { PostgresRewardCatalogGateway } from './rewards';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid36-${randomUUID().slice(0, 8)}`;
const base = new Date(Date.now() - 60_000);

describe('PostgreSQL atomic Redemptions', () => {
  const owner = new Pool({ connectionString: ownerUrl });
  const runtime = new Pool({ connectionString: runtimeUrl, max: 12 });
  const worker = new Pool({ connectionString: workerUrl, max: 4 });
  const rewards = new PostgresRewardCatalogGateway(runtime);
  const redemptions = new PostgresRedemptionGateway(runtime);
  const holds = new PostgresLoyaltyHoldGateway(runtime);
  const grants = new PostgresRewardGrantGateway(runtime);
  const ledger = new PostgresLoyaltyLedgerRepository(runtime);
  const expiration = new PostgresRedemptionExpirationProcessor(worker);
  const tenantId = randomUUID();
  const programId = randomUUID();
  const programVersionId = randomUUID();
  const storeId = randomUUID();
  const secondStoreId = randomUUID();
  const customers: string[] = [randomUUID(), randomUUID()];
  const memberships: string[] = [randomUUID(), randomUUID()];
  const accounts: string[] = [randomUUID(), randomUUID()];
  const staffUserId = randomUUID();
  const staffMembershipId = randomUUID();
  let rewardId: string;
  let versionId: string;

  async function waitForBlockedRedemptionCall() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await owner.query<{ found: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock'
            AND query LIKE '%fideleo_%redemption%'
        ) found`,
      );
      if (waiting.rows[0]?.found) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('Redemption call did not reach the expected PostgreSQL lock wait.');
  }

  async function createPublishedReward(costUnits: bigint, stock = 1n, at?: Date) {
    const catalog = at ? new PostgresRewardCatalogGateway(runtime, () => at) : rewards;
    const created = await catalog.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      programId,
      name: `Revue ${randomUUID().slice(0, 8)}`,
      unit: 'POINTS',
      description: 'Fixture de revue FID-36',
      costUnits,
      conditions: { kind: 'ALWAYS' },
    });
    const createdRewardId = created.result.reward.id;
    const createdVersionId = created.result.versions[0]!.id;
    await catalog.publish({
      tenantId,
      rewardId: createdRewardId,
      versionId: createdVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
    });
    await catalog.updateStock({
      tenantId,
      rewardId: createdRewardId,
      storeId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: stock,
      reason: 'review fixture',
    });
    return { rewardId: createdRewardId, versionId: createdVersionId };
  }

  async function createGrantFor(
    rewardVersionId: string,
    customerIndex = 0,
    grantedAt = new Date(),
  ) {
    return grants.grant({
      tenantId,
      membershipId: memberships[customerIndex]!,
      rewardVersionId,
      sourceType: 'FID37_CONSUMPTION',
      sourceRef: randomUUID(),
      grantedAt,
      expiresAt: new Date(grantedAt.getTime() + 2 * 60 * 60 * 1000),
      idempotencyKey: randomUUID(),
      actorRef: 'internal:test',
      requestId: randomUUID(),
    });
  }

  async function replenishAccount(customerIndex: number, quantity: bigint) {
    await ledger.transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId: accounts[customerIndex]!,
          entryKind: 'CREDIT',
          quantity,
          sourceKey: `${prefix}:replenish:${randomUUID()}`,
          occurredAt: new Date(),
          recordedAt: new Date(),
        }),
      ),
    );
  }

  async function insertHistoricalReservation(input: {
    customerIndex: number;
    rewardId: string;
    rewardVersionId: string;
    storeId: string;
    grantId?: string | null;
    costUnits: bigint;
    reservedAt: Date;
    expiresAt: Date;
  }) {
    const redemptionId = randomUUID();
    const holdId = input.costUnits > 0n ? randomUUID() : null;
    if (holdId) {
      const historicalHolds = new PostgresLoyaltyHoldGateway(
        runtime,
        () => input.reservedAt,
        () => holdId,
      );
      await historicalHolds.create({
        tenantId,
        accountId: accounts[input.customerIndex]!,
        sourceKey: `redemption:${redemptionId}`,
        quantity: input.costUnits,
        expiresAt: input.expiresAt,
      });
    }
    const stock = await owner.query<{ id: string }>(
      `SELECT id FROM reward_store_stock
       WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3`,
      [tenantId, input.rewardId, input.storeId],
    );
    const commandId = randomUUID();
    const eventId = randomUUID();
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE reward_store_stock SET reserved_quantity=reserved_quantity+1,
           revision=revision+1,updated_at=greatest(updated_at,$1) WHERE tenant_id=$2 AND id=$3`,
        [input.reservedAt, tenantId, stock.rows[0]!.id],
      );
      await client.query(
        `INSERT INTO redemption(id,tenant_id,membership_id,account_id,reward_id,
          reward_version_id,stock_id,store_id,grant_id,hold_id,intent_key,unit,cost_units,status,
          reserved_at,expires_at,revision,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'POINTS',$12,'RESERVED',$13,$14,1,$13,$13)`,
        [
          redemptionId,
          tenantId,
          memberships[input.customerIndex],
          accounts[input.customerIndex],
          input.rewardId,
          input.rewardVersionId,
          stock.rows[0]!.id,
          input.storeId,
          input.grantId ?? null,
          holdId,
          randomUUID(),
          input.costUnits.toString(),
          input.reservedAt,
          input.expiresAt,
        ],
      );
      const key = `redemption-reservation-fixture:${redemptionId}`;
      await client.query(
        `INSERT INTO idempotency_record(id,tenant_id,command_name,idempotency_key,request_hash,
          status,reservation_token,result,created_at,updated_at,completed_at)
         VALUES($1,$2,'redemption.reserve.v1',$3,
          encode(sha256(convert_to($3,'UTF8')),'hex'),'COMPLETED',$4,
          jsonb_build_object('redemptionId',$5::uuid),$6,$6,$6)`,
        [commandId, tenantId, key, randomUUID(), redemptionId, input.reservedAt],
      );
      await client.query(
        `INSERT INTO outbox_event(id,tenant_id,idempotency_record_id,event_type,event_version,
          aggregate_type,aggregate_id,aggregate_version,occurred_at,recorded_at,correlation_id,
          causation_id,actor_ref,payload,created_at)
         VALUES($1,$2,$3,'redemption.reserved',1,'redemption',$4,1,$5,$5,$6,NULL,
          'test:historical-fixture',jsonb_build_object('redemptionId',$4::uuid,
          'membershipId',$7::uuid,'rewardVersionId',$8::uuid,'storeId',$9::uuid,
          'grantId',$10::uuid,'unit','POINTS','costUnits',$11::text,'reservedAt',$5::timestamptz,
          'expiresAt',$12::timestamptz,'status','RESERVED'),$5)`,
        [
          eventId,
          tenantId,
          commandId,
          redemptionId,
          input.reservedAt,
          randomUUID(),
          memberships[input.customerIndex],
          input.rewardVersionId,
          input.storeId,
          input.grantId ?? null,
          input.costUnits.toString(),
          input.expiresAt,
        ],
      );
      await client.query(
        `INSERT INTO audit_event(id,tenant_id,actor_ref,action,resource_type,resource_id,
          outcome,request_id,occurred_at,details)
         VALUES($1,$2,'test:historical-fixture','redemption.reserved','redemption',$3,
          'success',$4,$5,'{}'::jsonb)`,
        [randomUUID(), tenantId, redemptionId, randomUUID(), input.reservedAt],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { redemptionId, holdId, commandId };
  }

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
      VALUES($1,'FID-36',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, base],
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,brand_config,version,created_at,updated_at,suspended_at)
      VALUES($1,$2,'Annexe',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        secondStoreId,
        tenantId,
        `${prefix}-annexe`,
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
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,brand_config,version,created_at,updated_at,suspended_at)
      VALUES($1,$2,'Centre',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        storeId,
        tenantId,
        prefix,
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
      VALUES($1,$2,'Points','ACTIVE',$3,$3)`,
      [programId, tenantId, base],
    );
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'Cashier FID-37','ACTIVE',$3,$3)`,
      [staffUserId, `${prefix}-staff`, base],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,
         created_at,updated_at,revoked_at)
       VALUES($1,$2,$3,'CASHIER','ACTIVE',false,$4,$4,NULL)`,
      [staffMembershipId, tenantId, staffUserId, base],
    );
    await owner.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, staffMembershipId, storeId, base],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,expires_after_days,created_at,updated_at,published_at,retired_at)
      VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [programVersionId, tenantId, programId, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
      VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, programVersionId, { type: 'FIXED_POINTS', units: 1 }, base],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        programVersionId,
        base,
      ]),
    );
    for (let index = 0; index < 2; index += 1) {
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
        VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [customers[index], `${prefix}-${index}`, `${prefix}-${index}@example.test`, base],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
        VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [memberships[index], tenantId, customers[index], base],
      );
      await owner.query(
        `INSERT INTO loyalty_account(id,tenant_id,membership_id,program_id,unit,balance,version,created_at,updated_at)
        VALUES($1,$2,$3,$4,'POINTS',0,0,$5,$5)`,
        [accounts[index], tenantId, memberships[index], programId, base],
      );
      await ledger.transaction(tenantId, (transaction) =>
        transaction.postEntry(
          createLedgerEntry({
            id: randomUUID(),
            tenantId,
            accountId: accounts[index]!,
            entryKind: 'CREDIT',
            quantity: 5n,
            sourceKey: `${prefix}:credit:${index}`,
            occurredAt: base,
            recordedAt: base,
          }),
        ),
      );
    }
    const created = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      programId,
      name: 'Dernier café',
      unit: 'POINTS',
      description: 'Récompense atomique',
      costUnits: 5n,
      conditions: { kind: 'ALWAYS' },
    });
    rewardId = created.result.reward.id;
    versionId = created.result.versions[0]!.id;
    await rewards.publish({
      tenantId,
      rewardId,
      versionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
    });
    await rewards.updateStock({
      tenantId,
      rewardId,
      storeId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 1n,
      reason: 'concurrency proof',
    });
    await rewards.updateStock({
      tenantId,
      rewardId,
      storeId: secondStoreId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 1n,
      reason: 'unit contention proof',
    });
  });

  afterAll(async () => {
    await Promise.all([owner.end(), runtime.end(), worker.end()]);
  });

  it('allows at most one Customer to reserve stock one, atomically with one FIFO hold', async () => {
    const attempts = await Promise.allSettled(
      customers.map((customerId, index) =>
        redemptions.reserve({
          customerId,
          membershipId: memberships[index]!,
          rewardVersionId: versionId,
          storeId,
          grantId: null,
          intentKey: randomUUID(),
          idempotencyKey: randomUUID(),
          actorRef: `customer:${customerId}`,
          requestId: randomUUID(),
        }),
      ),
    );
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    const proof = await owner.query<{
      redemptions: string;
      holds: string;
      reserved: string;
      events: string;
      common_deadline: boolean;
    }>(
      `SELECT
      (SELECT count(*) FROM redemption WHERE tenant_id=$1 AND reward_id=$2)::text redemptions,
      (SELECT count(*) FROM loyalty_hold h JOIN redemption r ON r.hold_id=h.id WHERE r.tenant_id=$1 AND r.reward_id=$2)::text holds,
      (SELECT reserved_quantity::text FROM reward_store_stock WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3) reserved,
      (SELECT count(*) FROM outbox_event WHERE tenant_id=$1 AND aggregate_type='redemption' AND event_type='redemption.reserved')::text events,
      (SELECT r.expires_at=h.expires_at AND r.reserved_at=h.created_at
        AND r.expires_at=r.reserved_at+interval '10 minutes'
       FROM redemption r JOIN loyalty_hold h ON h.tenant_id=r.tenant_id AND h.id=r.hold_id
       WHERE r.tenant_id=$1 AND r.reward_id=$2 AND r.store_id=$3) common_deadline`,
      [tenantId, rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({
      redemptions: '1',
      holds: '1',
      reserved: '1',
      events: '1',
      common_deadline: true,
    });
  });

  it('replays one intent and releases its units and stock once on cancellation', async () => {
    const winner = (
      await owner.query<{ id: string; membership_id: string; hold_id: string }>(
        'SELECT id,membership_id,hold_id FROM redemption WHERE tenant_id=$1 AND reward_id=$2',
        [tenantId, rewardId],
      )
    ).rows[0]!;
    const index = memberships.indexOf(winner.membership_id);
    await expect(holds.release(tenantId, winner.hold_id)).rejects.toMatchObject({ code: 'P3611' });
    await expect(
      redemptions.getCustomer(customers[index === 0 ? 1 : 0]!, winner.membership_id, winner.id),
    ).rejects.toMatchObject({ code: 'REDEMPTION_NOT_FOUND' });
    const key = randomUUID();
    const command = {
      customerId: customers[index]!,
      membershipId: winner.membership_id,
      redemptionId: winner.id,
      idempotencyKey: key,
      actorRef: `customer:${customers[index]}`,
      requestId: randomUUID(),
    };
    const first = await redemptions.cancel(command);
    const replay = await redemptions.cancel(command);
    expect(first.result.status).toBe('CANCELLED');
    expect(replay.replayed).toBe(true);
    const proof = await owner.query<{ reserved: string; releases: string; events: string }>(
      `SELECT
      (SELECT reserved_quantity::text FROM reward_store_stock WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3) reserved,
      (SELECT count(*) FROM loyalty_fifo_operation o JOIN redemption r ON r.hold_id=o.resource_id WHERE r.id=$4 AND o.operation_kind='HOLD_RELEASE')::text releases,
      (SELECT count(*) FROM outbox_event WHERE aggregate_id=$4 AND event_type='redemption.cancelled')::text events`,
      [tenantId, rewardId, storeId, winner.id],
    );
    expect(proof.rows[0]).toEqual({ reserved: '0', releases: '1', events: '1' });
  });

  it('lets only one store engage units when one account can fund one reservation', async () => {
    const commands = [storeId, secondStoreId].map((candidateStoreId) => ({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: versionId,
      storeId: candidateStoreId,
      grantId: null,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    }));
    const attempts = await Promise.allSettled(
      commands.map((command) => redemptions.reserve(command)),
    );
    const winners = attempts.filter(
      (
        attempt,
      ): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof redemptions.reserve>>> =>
        attempt.status === 'fulfilled',
    );
    expect(winners).toHaveLength(1);
    const winner = winners[0]!.value.result;
    const active = await owner.query<{ count: string }>(
      `SELECT count(*)::text count FROM redemption
       WHERE tenant_id=$1 AND id=$2 AND membership_id=$3 AND status='RESERVED'`,
      [tenantId, winner.id, memberships[0]],
    );
    expect(active.rows[0]!.count).toBe('1');
    const stock = await owner.query<{ reserved: string }>(
      `SELECT sum(reserved_quantity)::text reserved FROM reward_store_stock
       WHERE tenant_id=$1 AND reward_id=$2`,
      [tenantId, rewardId],
    );
    expect(stock.rows[0]!.reserved).toBe('1');
    try {
      await redemptions.cancel({
        customerId: customers[0]!,
        membershipId: memberships[0]!,
        redemptionId: winner.id,
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[0]}`,
        requestId: randomUUID(),
      });
    } catch (error) {
      expect(error).toMatchObject({ code: 'REDEMPTION_NOT_RESERVED' });
      const terminal = await owner.query<{ status: string; reserved: string }>(
        `SELECT r.status,
          (SELECT sum(reserved_quantity)::text FROM reward_store_stock
           WHERE tenant_id=r.tenant_id AND reward_id=r.reward_id) reserved
         FROM redemption r WHERE r.tenant_id=$1 AND r.id=$2`,
        [tenantId, winner.id],
      );
      expect(terminal.rows[0]).toEqual({ status: 'EXPIRED', reserved: '0' });
    }
  });

  it('converges 12 technical commands onto one durable intention and rejects other content', async () => {
    const intentKey = randomUUID();
    const commands = Array.from({ length: 12 }, () => ({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: versionId,
      storeId,
      grantId: null,
      intentKey,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    }));
    const attempts = await Promise.all(commands.map((command) => redemptions.reserve(command)));
    expect(new Set(attempts.map((attempt) => attempt.result.id)).size).toBe(1);
    const reserved = attempts[0]!.result;
    await expect(
      redemptions.reserve({
        ...commands[0]!,
        storeId: secondStoreId,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'REDEMPTION_INTENT_CONFLICT' });
    const boundary = await owner.query<{ before_expiry: Date; expires_at: Date }>(
      `SELECT expires_at - interval '1 millisecond' before_expiry, expires_at
       FROM redemption WHERE tenant_id=$1 AND id=$2`,
      [tenantId, reserved.id],
    );
    const persistedBoundary = boundary.rows[0]!;
    const beforeBoundary = await holds.position(
      tenantId,
      accounts[0]!,
      persistedBoundary.before_expiry,
    );
    expect(beforeBoundary).toMatchObject({ activeHolds: 5n, available: 0n });
    await Promise.all(
      Array.from({ length: 12 }, () =>
        holds.position(tenantId, accounts[0]!, persistedBoundary.expires_at),
      ),
    );
    const proof = await owner.query<{
      status: string;
      stock: string;
      holds: string;
      reserved_events: string;
      expired_events: string;
    }>(
      `SELECT
        (SELECT status FROM redemption WHERE id=$1) status,
        (SELECT reserved_quantity::text FROM reward_store_stock WHERE tenant_id=$2 AND reward_id=$3 AND store_id=$4) stock,
        (SELECT count(*)::text FROM loyalty_hold h JOIN redemption r ON r.hold_id=h.id WHERE r.id=$1) holds,
        (SELECT count(*)::text FROM outbox_event WHERE aggregate_id=$1 AND event_type='redemption.reserved') reserved_events,
        (SELECT count(*)::text FROM outbox_event WHERE aggregate_id=$1 AND event_type='redemption.expired') expired_events`,
      [reserved.id, tenantId, rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({
      status: 'EXPIRED',
      stock: '0',
      holds: '1',
      reserved_events: '1',
      expired_events: '1',
    });
    const workerReplays = await Promise.all(
      Array.from({ length: 12 }, () => expiration.processDue(25)),
    );
    expect(workerReplays.every((result) => result.expired === 0)).toBe(true);
  });

  it('rolls back hold, stock, Redemption, audit and outbox after an injected failure', async () => {
    const before = await owner.query<{ redemptions: string; holds: string; events: string }>(
      `SELECT
        (SELECT count(*)::text FROM redemption WHERE tenant_id=$1) redemptions,
        (SELECT count(*)::text FROM loyalty_hold WHERE tenant_id=$1) holds,
        (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1 AND aggregate_type='redemption') events`,
      [tenantId],
    );
    const failing = new PostgresRedemptionGateway(runtime, randomUUID, async (point) => {
      if (point === 'after-hold-stock-redemption') throw new Error('injected rollback');
    });
    await expect(
      failing.reserve({
        customerId: customers[1]!,
        membershipId: memberships[1]!,
        rewardVersionId: versionId,
        storeId,
        grantId: null,
        intentKey: randomUUID(),
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[1]}`,
        requestId: randomUUID(),
      }),
    ).rejects.toThrow('injected rollback');
    const after = await owner.query<{ redemptions: string; holds: string; events: string }>(
      `SELECT
        (SELECT count(*)::text FROM redemption WHERE tenant_id=$1) redemptions,
        (SELECT count(*)::text FROM loyalty_hold WHERE tenant_id=$1) holds,
        (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1 AND aggregate_type='redemption') events`,
      [tenantId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    const stock = await owner.query<{ reserved: string }>(
      `SELECT reserved_quantity::text reserved FROM reward_store_stock
       WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3`,
      [tenantId, rewardId, storeId],
    );
    expect(stock.rows[0]!.reserved).toBe('0');
  });

  it('supports cost zero without a synthetic hold and serializes one active use of a grant', async () => {
    const created = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      programId,
      name: 'Accès gratuit',
      unit: 'POINTS',
      description: 'Coût nul sans hold',
      costUnits: 0n,
      conditions: { kind: 'ALWAYS' },
    });
    const zeroRewardId = created.result.reward.id;
    const zeroVersionId = created.result.versions[0]!.id;
    await rewards.publish({
      tenantId,
      rewardId: zeroRewardId,
      versionId: zeroVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
    });
    for (const candidateStoreId of [storeId, secondStoreId]) {
      await rewards.updateStock({
        tenantId,
        rewardId: zeroRewardId,
        storeId: candidateStoreId,
        expectedRevision: 0n,
        idempotencyKey: randomUUID(),
        actorRef: 'staff:test',
        requestId: randomUUID(),
        mode: 'UNLIMITED',
        remainingQuantity: null,
        reason: 'zero-cost and grant proof',
      });
    }
    const grantedAt = new Date();
    const grant = await grants.grant({
      tenantId,
      membershipId: memberships[0]!,
      rewardVersionId: zeroVersionId,
      sourceType: 'FID36_TEST',
      sourceRef: randomUUID(),
      grantedAt,
      expiresAt: new Date(grantedAt.getTime() + 60 * 60 * 1000),
      idempotencyKey: randomUUID(),
      actorRef: 'internal:test',
      requestId: randomUUID(),
    });
    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        redemptions.reserve({
          customerId: customers[0]!,
          membershipId: memberships[0]!,
          rewardVersionId: zeroVersionId,
          storeId: index % 2 === 0 ? storeId : secondStoreId,
          grantId: grant.result.id,
          intentKey: randomUUID(),
          idempotencyKey: randomUUID(),
          actorRef: `customer:${customers[0]}`,
          requestId: randomUUID(),
        }),
      ),
    );
    const successes = attempts.filter(
      (
        attempt,
      ): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof redemptions.reserve>>> =>
        attempt.status === 'fulfilled',
    );
    expect(successes).toHaveLength(1);
    expect(successes[0]!.value.result).toMatchObject({ costUnits: 0n, holdId: null });
    const activeGrantUses = await owner.query<{ count: string }>(
      `SELECT count(*)::text count FROM redemption
       WHERE tenant_id=$1 AND grant_id=$2 AND status='RESERVED'`,
      [tenantId, grant.result.id],
    );
    expect(activeGrantUses.rows[0]!.count).toBe('1');
  });

  it('takes the grant decision after a blocked stock lock and leaves no expired reservation', async () => {
    const fixture = await createPublishedReward(5n);
    const grantedAt = new Date();
    const expiresAt = new Date(grantedAt.getTime() + 1_000);
    const grant = await grants.grant({
      tenantId,
      membershipId: memberships[1]!,
      rewardVersionId: fixture.versionId,
      sourceType: 'FID36_REVIEW_LOCK',
      sourceRef: randomUUID(),
      grantedAt,
      expiresAt,
      idempotencyKey: randomUUID(),
      actorRef: 'internal:test',
      requestId: randomUUID(),
    });
    const blocker = await owner.connect();
    await blocker.query('BEGIN');
    await blocker.query(
      `SELECT 1 FROM reward_store_stock
       WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3 FOR UPDATE`,
      [tenantId, fixture.rewardId, storeId],
    );
    const intentKey = randomUUID();
    const reservation = redemptions.reserve({
      customerId: customers[1]!,
      membershipId: memberships[1]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      intentKey,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[1]}`,
      requestId: randomUUID(),
    });
    await waitForBlockedRedemptionCall();
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now() + 20)),
    );
    await blocker.query('COMMIT');
    blocker.release();
    await expect(reservation).rejects.toMatchObject({ code: 'REDEMPTION_GRANT_INVALID' });
    const proof = await owner.query<{ redemptions: string; holds: string; stock: string }>(
      `SELECT
        (SELECT count(*)::text FROM redemption WHERE tenant_id=$1 AND intent_key=$2) redemptions,
        (SELECT count(*)::text FROM loyalty_hold WHERE tenant_id=$1
          AND source_key LIKE 'redemption:%' AND created_at >= $3) holds,
        (SELECT reserved_quantity::text FROM reward_store_stock
          WHERE tenant_id=$1 AND reward_id=$4 AND store_id=$5) stock`,
      [tenantId, intentKey, grantedAt, fixture.rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({ redemptions: '0', holds: '0', stock: '0' });
  });

  it('lets expiration win when cancellation crosses the deadline while waiting for stock', async () => {
    const fixture = await createPublishedReward(5n);
    const expiresAt = new Date(Date.now() + 600);
    const historical = await insertHistoricalReservation({
      customerIndex: 0,
      rewardId: fixture.rewardId,
      rewardVersionId: fixture.versionId,
      storeId,
      costUnits: 5n,
      reservedAt: new Date(expiresAt.getTime() - 600_000),
      expiresAt,
    });
    const blocker = await owner.connect();
    await blocker.query('BEGIN');
    await blocker.query(
      `SELECT 1 FROM reward_store_stock
       WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3 FOR UPDATE`,
      [tenantId, fixture.rewardId, storeId],
    );
    const cancellation = redemptions.cancel({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      redemptionId: historical.redemptionId,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    await waitForBlockedRedemptionCall();
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now() + 20)),
    );
    await blocker.query('COMMIT');
    blocker.release();
    const result = await cancellation;
    expect(result.result.status).toBe('EXPIRED');
    const proof = await owner.query<{
      status: string;
      hold_status: string;
      stock: string;
      expired_events: string;
      cancelled_events: string;
      expired_audits: string;
    }>(
      `SELECT
        (SELECT status FROM redemption WHERE id=$1) status,
        (SELECT status FROM loyalty_hold WHERE id=$2) hold_status,
        (SELECT reserved_quantity::text FROM reward_store_stock
          WHERE tenant_id=$3 AND reward_id=$4 AND store_id=$5) stock,
        (SELECT count(*)::text FROM outbox_event
          WHERE aggregate_id=$1 AND event_type='redemption.expired') expired_events,
        (SELECT count(*)::text FROM outbox_event
          WHERE aggregate_id=$1 AND event_type='redemption.cancelled') cancelled_events,
        (SELECT count(*)::text FROM audit_event
          WHERE resource_id=$1 AND action='redemption.expired') expired_audits`,
      [historical.redemptionId, historical.holdId, tenantId, fixture.rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({
      status: 'EXPIRED',
      hold_status: 'EXPIRED',
      stock: '0',
      expired_events: '1',
      cancelled_events: '0',
      expired_audits: '1',
    });
  });

  it.each([5n, 0n])(
    'settles an expired cross-account commitment of cost %s before concurrent demand',
    async (costUnits) => {
      const fixture = await createPublishedReward(costUnits);
      const expiresAt = new Date(Date.now() - 50);
      const historical = await insertHistoricalReservation({
        customerIndex: 0,
        rewardId: fixture.rewardId,
        rewardVersionId: fixture.versionId,
        storeId,
        costUnits,
        reservedAt: new Date(expiresAt.getTime() - 600_000),
        expiresAt,
      });
      const attempts = await Promise.allSettled(
        Array.from({ length: 2 }, () =>
          redemptions.reserve({
            customerId: customers[1]!,
            membershipId: memberships[1]!,
            rewardVersionId: fixture.versionId,
            storeId,
            grantId: null,
            intentKey: randomUUID(),
            idempotencyKey: randomUUID(),
            actorRef: `customer:${customers[1]}`,
            requestId: randomUUID(),
          }),
        ),
      );
      expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
      const proof = await owner.query<{
        old_status: string;
        old_events: string;
        stock: string;
        active: string;
      }>(
        `SELECT
          (SELECT status FROM redemption WHERE id=$1) old_status,
          (SELECT count(*)::text FROM outbox_event
            WHERE aggregate_id=$1 AND event_type='redemption.expired') old_events,
          (SELECT reserved_quantity::text FROM reward_store_stock
            WHERE tenant_id=$2 AND reward_id=$3 AND store_id=$4) stock,
          (SELECT count(*)::text FROM redemption
            WHERE tenant_id=$2 AND reward_id=$3 AND status='RESERVED') active`,
        [historical.redemptionId, tenantId, fixture.rewardId, storeId],
      );
      expect(proof.rows[0]).toEqual({
        old_status: 'EXPIRED',
        old_events: '1',
        stock: '1',
        active: '1',
      });
      const workerReplay = await expiration.processDue(25);
      expect(workerReplay.expired).toBe(0);
      const winner = attempts.find(
        (
          attempt,
        ): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof redemptions.reserve>>> =>
          attempt.status === 'fulfilled',
      )!;
      await redemptions.cancel({
        customerId: customers[1]!,
        membershipId: memberships[1]!,
        redemptionId: winner.value.result.id,
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[1]}`,
        requestId: randomUUID(),
      });
    },
  );

  it('rolls back every projection when failure is injected after the outbox write', async () => {
    const fixture = await createPublishedReward(5n);
    const before = await owner.query<{
      redemptions: string;
      holds: string;
      events: string;
      audits: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM redemption WHERE tenant_id=$1 AND reward_id=$2) redemptions,
        (SELECT count(*)::text FROM loyalty_hold WHERE tenant_id=$1) holds,
        (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1
          AND aggregate_type='redemption') events,
        (SELECT count(*)::text FROM audit_event WHERE tenant_id=$1
          AND resource_type='redemption') audits`,
      [tenantId, fixture.rewardId],
    );
    const failing = new PostgresRedemptionGateway(runtime, randomUUID, async (point) => {
      if (point === 'after-outbox') throw new Error('injected after outbox');
    });
    await expect(
      failing.reserve({
        customerId: customers[1]!,
        membershipId: memberships[1]!,
        rewardVersionId: fixture.versionId,
        storeId,
        grantId: null,
        intentKey: randomUUID(),
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[1]}`,
        requestId: randomUUID(),
      }),
    ).rejects.toThrow('injected after outbox');
    const after = await owner.query<{
      redemptions: string;
      holds: string;
      events: string;
      audits: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM redemption WHERE tenant_id=$1 AND reward_id=$2) redemptions,
        (SELECT count(*)::text FROM loyalty_hold WHERE tenant_id=$1) holds,
        (SELECT count(*)::text FROM outbox_event WHERE tenant_id=$1
          AND aggregate_type='redemption') events,
        (SELECT count(*)::text FROM audit_event WHERE tenant_id=$1
          AND resource_type='redemption') audits`,
      [tenantId, fixture.rewardId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    const stock = await owner.query<{ reserved: string }>(
      `SELECT reserved_quantity::text reserved FROM reward_store_stock
       WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3`,
      [tenantId, fixture.rewardId, storeId],
    );
    expect(stock.rows[0]!.reserved).toBe('0');
  });

  it('lets two workers claim reservations that are still RESERVED and due exactly once', async () => {
    const fixture = await createPublishedReward(0n, 2n);
    const expiresAt = new Date(Date.now() - 50);
    const due = await Promise.all(
      [0, 1].map((customerIndex) =>
        insertHistoricalReservation({
          customerIndex,
          rewardId: fixture.rewardId,
          rewardVersionId: fixture.versionId,
          storeId,
          costUnits: 0n,
          reservedAt: new Date(expiresAt.getTime() - 600_000),
          expiresAt,
        }),
      ),
    );
    const before = await owner.query<{ count: string }>(
      `SELECT count(*)::text count FROM redemption
       WHERE id=ANY($1::uuid[]) AND status='RESERVED'`,
      [due.map((item) => item.redemptionId)],
    );
    expect(before.rows[0]!.count).toBe('2');
    const results = await Promise.all([expiration.processDue(25), expiration.processDue(25)]);
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(2);
    const proof = await owner.query<{ expired: string; events: string; stock: string }>(
      `SELECT
        (SELECT count(*)::text FROM redemption
          WHERE id=ANY($1::uuid[]) AND status='EXPIRED') expired,
        (SELECT count(*)::text FROM outbox_event
          WHERE aggregate_id=ANY($1::uuid[]) AND event_type='redemption.expired') events,
        (SELECT reserved_quantity::text FROM reward_store_stock
          WHERE tenant_id=$2 AND reward_id=$3 AND store_id=$4) stock`,
      [due.map((item) => item.redemptionId), tenantId, fixture.rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({ expired: '2', events: '2', stock: '0' });
  });

  it('serializes cancellation against worker expiration into one terminal transition', async () => {
    const fixture = await createPublishedReward(5n);
    const expiresAt = new Date(Date.now() - 50);
    const due = await insertHistoricalReservation({
      customerIndex: 0,
      rewardId: fixture.rewardId,
      rewardVersionId: fixture.versionId,
      storeId,
      costUnits: 5n,
      reservedAt: new Date(expiresAt.getTime() - 600_000),
      expiresAt,
    });
    const [cancellation, workerResult] = await Promise.allSettled([
      redemptions.cancel({
        customerId: customers[0]!,
        membershipId: memberships[0]!,
        redemptionId: due.redemptionId,
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[0]}`,
        requestId: randomUUID(),
      }),
      expiration.processDue(25),
    ]);
    if (cancellation.status === 'fulfilled') {
      expect(cancellation.value.result.status).toBe('EXPIRED');
    } else {
      expect(cancellation.reason).toMatchObject({ code: 'REDEMPTION_NOT_RESERVED' });
    }
    expect(workerResult.status).toBe('fulfilled');
    const proof = await owner.query<{
      status: string;
      stock: string;
      terminal_events: string;
      terminal_audits: string;
    }>(
      `SELECT
        (SELECT status FROM redemption WHERE id=$1) status,
        (SELECT reserved_quantity::text FROM reward_store_stock
          WHERE tenant_id=$2 AND reward_id=$3 AND store_id=$4) stock,
        (SELECT count(*)::text FROM outbox_event
          WHERE aggregate_id=$1 AND event_type IN ('redemption.cancelled','redemption.expired')) terminal_events,
        (SELECT count(*)::text FROM audit_event
          WHERE resource_id=$1 AND action IN ('redemption.cancelled','redemption.expired')) terminal_audits`,
      [due.redemptionId, tenantId, fixture.rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({
      status: 'EXPIRED',
      stock: '0',
      terminal_events: '1',
      terminal_audits: '1',
    });
  });

  it('fulfills from the exact protected lots once and consumes bounded stock once', async () => {
    const fixture = await createPublishedReward(3n);
    const reservation = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: null,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    expect(reservation.result.fulfillmentNonce).toMatch(/^[A-Za-z0-9_-]{32}$/u);
    expect(reservation.result.fulfillmentNonce).not.toBe(reservation.result.id);
    const key = randomUUID();
    const command = {
      tenantId,
      storeId,
      staffMembershipId,
      nonce: reservation.result.fulfillmentNonce!,
      idempotencyKey: key,
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    };
    const fulfilled = await redemptions.fulfill(command);
    const replay = await redemptions.fulfill(command);
    expect(fulfilled.result.status).toBe('FULFILLED');
    expect(fulfilled.result.fulfillmentNonce).toBeNull();
    expect(replay.replayed).toBe(true);
    await expect(
      redemptions.fulfill({ ...command, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'REDEMPTION_FULFILLMENT_NOT_RESERVED' });
    const proof = await owner.query<{
      debits: string;
      allocated: string;
      hold_status: string;
      reserved: string;
      remaining: string;
      events: string;
      audits: string;
    }>(
      `SELECT
       (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=$1 AND account_id=$2
          AND source_key='redemption:'||$3::text AND quantity=-3) debits,
       (SELECT COALESCE(sum(a.quantity),0)::text FROM ledger_allocation a
          JOIN ledger_entry e ON e.tenant_id=a.tenant_id AND e.id=a.debit_entry_id
          WHERE e.source_key='redemption:'||$3::text) allocated,
       (SELECT h.status FROM loyalty_hold h JOIN redemption r ON r.hold_id=h.id
          WHERE r.id=$3::uuid) hold_status,
       (SELECT reserved_quantity::text FROM reward_store_stock WHERE tenant_id=$1
          AND reward_id=$4 AND store_id=$5) reserved,
       (SELECT remaining_quantity::text FROM reward_store_stock WHERE tenant_id=$1
          AND reward_id=$4 AND store_id=$5) remaining,
       (SELECT count(*)::text FROM outbox_event WHERE aggregate_id=$3::uuid
          AND event_type='redemption.fulfilled') events,
       (SELECT count(*)::text FROM audit_event WHERE resource_id=$3::uuid
          AND action='redemption.fulfilled') audits`,
      [tenantId, accounts[0], reservation.result.id, fixture.rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({
      debits: '1',
      allocated: '3',
      hold_status: 'RELEASED',
      reserved: '0',
      remaining: '0',
      events: '1',
      audits: '1',
    });
    const reconciled = await owner.query<{
      account_balance: string;
      available: string;
      debt: string;
      created_lots: number;
      created_allocations: number;
    }>('SELECT * FROM fideleo_reconcile_loyalty_account($1,$2,clock_timestamp())', [
      tenantId,
      accounts[0],
    ]);
    expect(reconciled.rows[0]).toMatchObject({
      account_balance: '2',
      available: '2',
      debt: '0',
      created_lots: 0,
      created_allocations: 0,
    });
    const secondReconciliation = await owner.query<{
      created_lots: number;
      created_allocations: number;
    }>('SELECT * FROM fideleo_reconcile_loyalty_account($1,$2,clock_timestamp())', [
      tenantId,
      accounts[0],
    ]);
    expect(secondReconciliation.rows[0]).toMatchObject({
      created_lots: 0,
      created_allocations: 0,
    });
  });

  it('refuses a new reservation after the same grant was fulfilled', async () => {
    const fixture = await createPublishedReward(1n, 2n);
    await rewards.updateStock({
      tenantId,
      rewardId: fixture.rewardId,
      storeId: secondStoreId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 2n,
      reason: 'consumed grant proof',
    });
    const grant = await createGrantFor(fixture.versionId);
    const first = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    await redemptions.fulfill({
      tenantId,
      storeId,
      staffMembershipId,
      nonce: first.result.fulfillmentNonce!,
      idempotencyKey: randomUUID(),
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    });

    const nextCustomerSession = new PostgresRedemptionGateway(runtime);
    const attempts = await Promise.allSettled(
      [
        { gateway: redemptions, candidateStoreId: storeId },
        { gateway: nextCustomerSession, candidateStoreId: secondStoreId },
      ].map(({ gateway, candidateStoreId }) =>
        gateway.reserve({
          customerId: customers[0]!,
          membershipId: memberships[0]!,
          rewardVersionId: fixture.versionId,
          storeId: candidateStoreId,
          grantId: grant.result.id,
          intentKey: randomUUID(),
          idempotencyKey: randomUUID(),
          actorRef: `customer:${customers[0]}`,
          requestId: randomUUID(),
        }),
      ),
    );
    expect(attempts.every((attempt) => attempt.status === 'rejected')).toBe(true);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        status: 'rejected',
        reason: { code: 'REDEMPTION_GRANT_INVALID' },
      });
    }
    const customerGrants = await grants.listCustomer(customers[0]!, memberships[0]!, {
      limit: 50,
      cursor: null,
      now: new Date(),
    });
    expect(customerGrants.items.find((item) => item.grant.id === grant.result.id)).toMatchObject({
      validity: 'VALID',
      consumed: true,
    });
    const proof = await owner.query<{ fulfilled: string; active: string; debits: string }>(
      `SELECT
       count(*) FILTER (WHERE status='FULFILLED')::text fulfilled,
       count(*) FILTER (WHERE status='RESERVED')::text active,
       (SELECT count(*)::text FROM ledger_entry
         WHERE tenant_id=$1 AND source_key='redemption:'||$3::text) debits
       FROM redemption WHERE tenant_id=$1 AND grant_id=$2`,
      [tenantId, grant.result.id, first.result.id],
    );
    expect(proof.rows[0]).toEqual({ fulfilled: '1', active: '0', debits: '1' });
    await replenishAccount(0, 1n);
  });

  it('allows a still-valid grant to be reserved again after cancellation', async () => {
    const fixture = await createPublishedReward(1n, 2n);
    const grant = await createGrantFor(fixture.versionId);
    const first = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    await redemptions.cancel({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      redemptionId: first.result.id,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    const second = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    expect(second.result).toMatchObject({ status: 'RESERVED', grantId: grant.result.id });
    await redemptions.cancel({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      redemptionId: second.result.id,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
  });

  it('allows a still-valid grant to be reserved again after expiration', async () => {
    const timelineStart = new Date(Date.now() - 20 * 60 * 1000);
    const fixture = await createPublishedReward(1n, 1n, timelineStart);
    const grant = await createGrantFor(
      fixture.versionId,
      0,
      new Date(timelineStart.getTime() + 60_000),
    );
    const expiresAt = new Date(Date.now() - 50);
    const first = await insertHistoricalReservation({
      customerIndex: 0,
      rewardId: fixture.rewardId,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      costUnits: 1n,
      reservedAt: new Date(expiresAt.getTime() - 600_000),
      expiresAt,
    });
    expect((await expiration.processDue(25)).expired).toBe(1);
    const second = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    expect(second.result).toMatchObject({ status: 'RESERVED', grantId: grant.result.id });
    const statuses = await owner.query<{ status: string }>(
      'SELECT status FROM redemption WHERE id=ANY($1::uuid[]) ORDER BY status',
      [[first.redemptionId, second.result.id]],
    );
    expect(statuses.rows.map(({ status }) => status).sort()).toEqual(['EXPIRED', 'RESERVED']);
    await redemptions.cancel({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      redemptionId: second.result.id,
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
  });

  it('serializes fulfillment against a new reservation of the same grant', async () => {
    const fixture = await createPublishedReward(1n, 2n);
    await rewards.updateStock({
      tenantId,
      rewardId: fixture.rewardId,
      storeId: secondStoreId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 1n,
      reason: 'fulfillment grant race',
    });
    const grant = await createGrantFor(fixture.versionId);
    const first = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: grant.result.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    const blocker = await owner.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM loyalty_account WHERE id=$1 FOR UPDATE', [accounts[0]]);
    const fulfillmentPromise = redemptions.fulfill({
      tenantId,
      storeId,
      staffMembershipId,
      nonce: first.result.fulfillmentNonce!,
      idempotencyKey: randomUUID(),
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    });
    await waitForBlockedRedemptionCall();
    const competingPromise = redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId: secondStoreId,
      grantId: grant.result.id,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await blocker.query('COMMIT');
    blocker.release();
    const [fulfillment, competingReservation] = await Promise.allSettled([
      fulfillmentPromise,
      competingPromise,
    ]);
    expect(fulfillment).toMatchObject({
      status: 'fulfilled',
      value: { result: { status: 'FULFILLED' } },
    });
    expect(competingReservation).toMatchObject({ status: 'rejected' });
    const proof = await owner.query<{
      fulfilled: string;
      active: string;
      debits: string;
      active_holds: string;
      reserved_stock: string;
    }>(
      `SELECT
       count(*) FILTER (WHERE status='FULFILLED')::text fulfilled,
       count(*) FILTER (WHERE status='RESERVED')::text active,
       (SELECT count(*)::text FROM ledger_entry
         WHERE tenant_id=$1 AND source_key='redemption:'||$3::text) debits,
       (SELECT count(*)::text FROM loyalty_hold hold
         JOIN redemption redemption ON redemption.hold_id=hold.id
         WHERE redemption.tenant_id=$1 AND redemption.grant_id=$2 AND hold.status='ACTIVE') active_holds,
       (SELECT sum(reserved_quantity)::text FROM reward_store_stock
         WHERE tenant_id=$1 AND reward_id=$4 AND store_id=ANY($5::uuid[])) reserved_stock
       FROM redemption WHERE tenant_id=$1 AND grant_id=$2`,
      [tenantId, grant.result.id, first.result.id, fixture.rewardId, [storeId, secondStoreId]],
    );
    expect(proof.rows[0]).toEqual({
      fulfilled: '1',
      active: '0',
      debits: '1',
      active_holds: '0',
      reserved_stock: '0',
    });
    await replenishAccount(0, 1n);
  });

  it('consumes the protected lot even when it expires while the Redemption hold is active', async () => {
    const fixture = await createPublishedReward(1n);
    const reservation = await redemptions.reserve({
      customerId: customers[0]!,
      membershipId: memberships[0]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: null,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[0]}`,
      requestId: randomUUID(),
    });
    const protectedLot = await owner.query<{ point_lot_id: string }>(
      `SELECT allocation.point_lot_id FROM loyalty_hold_allocation allocation
       JOIN redemption ON redemption.hold_id=allocation.hold_id
       WHERE redemption.id=$1`,
      [reservation.result.id],
    );
    const pointLotId = protectedLot.rows[0]!.point_lot_id;
    const fixtureClient = await owner.connect();
    try {
      await fixtureClient.query('BEGIN');
      await fixtureClient.query("SET LOCAL session_replication_role='replica'");
      await fixtureClient.query(
        "UPDATE point_lot SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [pointLotId],
      );
      await fixtureClient.query('COMMIT');
      const fulfilled = await redemptions.fulfill({
        tenantId,
        storeId,
        staffMembershipId,
        nonce: reservation.result.fulfillmentNonce!,
        idempotencyKey: randomUUID(),
        actorRef: `staff-membership:${staffMembershipId}`,
        requestId: randomUUID(),
      });
      expect(fulfilled.result.status).toBe('FULFILLED');
      const proof = await owner.query<{ point_lot_id: string; quantity: string }>(
        `SELECT allocation.point_lot_id,allocation.quantity::text
         FROM ledger_allocation allocation JOIN ledger_entry entry
           ON entry.tenant_id=allocation.tenant_id AND entry.id=allocation.debit_entry_id
         WHERE entry.source_key='redemption:'||$1::text`,
        [reservation.result.id],
      );
      expect(proof.rows).toEqual([{ point_lot_id: pointLotId, quantity: '1' }]);
    } finally {
      await fixtureClient.query('BEGIN');
      await fixtureClient.query("SET LOCAL session_replication_role='replica'");
      await fixtureClient.query('UPDATE point_lot SET expires_at=NULL WHERE id=$1', [pointLotId]);
      await fixtureClient.query('COMMIT');
      fixtureClient.release();
    }
    await owner.query('SELECT * FROM fideleo_reconcile_loyalty_account($1,$2,clock_timestamp())', [
      tenantId,
      accounts[0],
    ]);
  });

  it('fulfills cost zero without a ledger debit and rejects the wrong store', async () => {
    const fixture = await createPublishedReward(0n);
    const reservation = await redemptions.reserve({
      customerId: customers[1]!,
      membershipId: memberships[1]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: null,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[1]}`,
      requestId: randomUUID(),
    });
    const command = {
      tenantId,
      storeId,
      staffMembershipId,
      nonce: reservation.result.fulfillmentNonce!,
      idempotencyKey: randomUUID(),
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    };
    await expect(
      redemptions.fulfill({ ...command, nonce: '0'.repeat(32), idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'REDEMPTION_FULFILLMENT_NOT_FOUND' });
    await expect(
      redemptions.fulfill({ ...command, storeId: secondStoreId, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'REDEMPTION_FULFILLMENT_NOT_FOUND' });
    const result = await redemptions.fulfill(command);
    expect(result.result.status).toBe('FULFILLED');
    const proof = await owner.query<{ debits: string; hold_id: string | null; remaining: string }>(
      `SELECT
       (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=$1
          AND source_key='redemption:'||$2::text) debits,
       r.hold_id,
       (SELECT remaining_quantity::text FROM reward_store_stock WHERE id=r.stock_id) remaining
       FROM redemption r WHERE r.id=$2::uuid`,
      [tenantId, reservation.result.id],
    );
    expect(proof.rows[0]).toEqual({ debits: '0', hold_id: null, remaining: '0' });
  });

  it('allows only one of two concurrent fulfillment commands to consume a reservation', async () => {
    const fixture = await createPublishedReward(2n);
    const reservation = await redemptions.reserve({
      customerId: customers[1]!,
      membershipId: memberships[1]!,
      rewardVersionId: fixture.versionId,
      storeId,
      grantId: null,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customers[1]}`,
      requestId: randomUUID(),
    });
    const commands = Array.from({ length: 2 }, () => ({
      tenantId,
      storeId,
      staffMembershipId,
      nonce: reservation.result.fulfillmentNonce!,
      idempotencyKey: randomUUID(),
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    }));
    const attempts = await Promise.allSettled(
      commands.map((command) => redemptions.fulfill(command)),
    );
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    const proof = await owner.query<{ debits: string; events: string; remaining: string }>(
      `SELECT
       (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=$1
          AND source_key='redemption:'||$2::text) debits,
       (SELECT count(*)::text FROM outbox_event WHERE aggregate_id=$2::uuid
          AND event_type='redemption.fulfilled') events,
       (SELECT remaining_quantity::text FROM reward_store_stock WHERE tenant_id=$1
          AND reward_id=$3 AND store_id=$4) remaining`,
      [tenantId, reservation.result.id, fixture.rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({ debits: '1', events: '1', remaining: '0' });
  });

  it.each(['after-fulfillment', 'after-fulfillment-outbox'] as const)(
    'rolls back every fulfillment effect when failure occurs %s',
    async (failurePoint) => {
      const fixture = await createPublishedReward(1n);
      const reservation = await redemptions.reserve({
        customerId: customers[0]!,
        membershipId: memberships[0]!,
        rewardVersionId: fixture.versionId,
        storeId,
        grantId: null,
        intentKey: randomUUID(),
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[0]}`,
        requestId: randomUUID(),
      });
      const failing = new PostgresRedemptionGateway(runtime, randomUUID, async (point) => {
        if (point === failurePoint) throw new Error(`injected ${failurePoint}`);
      });
      await expect(
        failing.fulfill({
          tenantId,
          storeId,
          staffMembershipId,
          nonce: reservation.result.fulfillmentNonce!,
          idempotencyKey: randomUUID(),
          actorRef: `staff-membership:${staffMembershipId}`,
          requestId: randomUUID(),
        }),
      ).rejects.toThrow(`injected ${failurePoint}`);
      const proof = await owner.query<{
        status: string;
        hold_status: string;
        debits: string;
        fulfilled_events: string;
        fulfilled_audits: string;
        reserved: string;
      }>(
        `SELECT r.status,h.status hold_status,
         (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=r.tenant_id
            AND source_key='redemption:'||r.id::text) debits,
         (SELECT count(*)::text FROM outbox_event WHERE aggregate_id=r.id
            AND event_type='redemption.fulfilled') fulfilled_events,
         (SELECT count(*)::text FROM audit_event WHERE resource_id=r.id
            AND action='redemption.fulfilled') fulfilled_audits,
         stock.reserved_quantity::text reserved
         FROM redemption r JOIN loyalty_hold h ON h.id=r.hold_id
         JOIN reward_store_stock stock ON stock.id=r.stock_id WHERE r.id=$1`,
        [reservation.result.id],
      );
      expect(proof.rows[0]).toEqual({
        status: 'RESERVED',
        hold_status: 'ACTIVE',
        debits: '0',
        fulfilled_events: '0',
        fulfilled_audits: '0',
        reserved: '1',
      });
      await redemptions.cancel({
        customerId: customers[0]!,
        membershipId: memberships[0]!,
        redemptionId: reservation.result.id,
        idempotencyKey: randomUUID(),
        actorRef: `customer:${customers[0]}`,
        requestId: randomUUID(),
      });
    },
  );

  it('serializes concurrent fulfillment and expiration into one terminal state', async () => {
    const fixture = await createPublishedReward(1n);
    const expiresAt = new Date(Date.now() - 50);
    const due = await insertHistoricalReservation({
      customerIndex: 0,
      rewardId: fixture.rewardId,
      rewardVersionId: fixture.versionId,
      storeId,
      costUnits: 1n,
      reservedAt: new Date(expiresAt.getTime() - 600_000),
      expiresAt,
    });
    const nonce = await owner.query<{ fulfillment_nonce: string }>(
      'SELECT fulfillment_nonce FROM redemption WHERE id=$1',
      [due.redemptionId],
    );
    const attempts = await Promise.allSettled([
      redemptions.fulfill({
        tenantId,
        storeId,
        staffMembershipId,
        nonce: nonce.rows[0]!.fulfillment_nonce,
        idempotencyKey: randomUUID(),
        actorRef: `staff-membership:${staffMembershipId}`,
        requestId: randomUUID(),
      }),
      expiration.processDue(25),
    ]);
    expect(attempts.some((attempt) => attempt.status === 'fulfilled')).toBe(true);
    const proof = await owner.query<{
      status: string;
      debits: string;
      terminal_events: string;
      stock: string;
    }>(
      `SELECT r.status,
       (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=r.tenant_id
          AND source_key='redemption:'||r.id::text) debits,
       (SELECT count(*)::text FROM outbox_event WHERE aggregate_id=r.id
          AND event_type IN ('redemption.fulfilled','redemption.expired')) terminal_events,
       (SELECT reserved_quantity::text FROM reward_store_stock WHERE id=r.stock_id) stock
       FROM redemption r WHERE r.id=$1`,
      [due.redemptionId],
    );
    expect(proof.rows[0]).toEqual({
      status: 'EXPIRED',
      debits: '0',
      terminal_events: '1',
      stock: '0',
    });
  });
});
