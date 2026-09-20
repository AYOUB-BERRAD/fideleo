import { randomUUID } from 'node:crypto';
import { createLedgerEntry } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import { PostgresRedemptionExpirationProcessor, PostgresRedemptionGateway } from './redemptions';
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
  const ledger = new PostgresLoyaltyLedgerRepository(runtime);
  const expiration = new PostgresRedemptionExpirationProcessor(worker);
  const tenantId = randomUUID();
  const programId = randomUUID();
  const programVersionId = randomUUID();
  const storeId = randomUUID();
  const customers: string[] = [randomUUID(), randomUUID()];
  const memberships: string[] = [randomUUID(), randomUUID()];
  const accounts: string[] = [randomUUID(), randomUUID()];
  let rewardId: string;
  let versionId: string;

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
      VALUES($1,'FID-36',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, base],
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
    }>(
      `SELECT
      (SELECT count(*) FROM redemption WHERE tenant_id=$1 AND reward_id=$2)::text redemptions,
      (SELECT count(*) FROM loyalty_hold h JOIN redemption r ON r.hold_id=h.id WHERE r.tenant_id=$1 AND r.reward_id=$2)::text holds,
      (SELECT reserved_quantity::text FROM reward_store_stock WHERE tenant_id=$1 AND reward_id=$2 AND store_id=$3) reserved,
      (SELECT count(*) FROM outbox_event WHERE tenant_id=$1 AND aggregate_type='redemption' AND event_type='redemption.reserved')::text events`,
      [tenantId, rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({ redemptions: '1', holds: '1', reserved: '1', events: '1' });
  });

  it('replays one intent and releases its units and stock once on cancellation', async () => {
    const winner = (
      await owner.query<{ id: string; membership_id: string }>(
        'SELECT id,membership_id FROM redemption WHERE tenant_id=$1 AND reward_id=$2',
        [tenantId, rewardId],
      )
    ).rows[0]!;
    const index = memberships.indexOf(winner.membership_id);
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

  it('keeps expiration durable and replay-safe when no rows are due', async () => {
    await expect(expiration.processDue(25)).resolves.toEqual({ claimed: 0, expired: 0 });
  });
});
