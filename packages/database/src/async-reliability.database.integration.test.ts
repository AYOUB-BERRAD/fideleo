import { randomUUID } from 'node:crypto';
import type { MembershipJoinedEventV1 } from '@fideleo/contracts';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AsyncReliabilityError,
  PostgresAsyncCommandExecutor,
  PostgresOutboxDeliveryRepository,
  canonicalRequestHash,
  consumeEventOnce,
} from './async-reliability';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';

describe('PostgreSQL asynchronous reliability', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const singleRuntimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const workerPool = new Pool({ connectionString: workerUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const executor = new PostgresAsyncCommandExecutor(runtimePool);
  const deliveries = new PostgresOutboxDeliveryRepository(workerPool);
  const prefix = `fid31-${randomUUID().slice(0, 8)}`;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const customerA = randomUUID();
  const customerB = randomUUID();
  const memberA = randomUUID();
  const memberB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();
  const accountA = randomUUID();
  const accountB = randomUUID();

  function event(
    input: {
      eventId?: string;
      aggregateId?: string;
      aggregateVersion?: string;
      recordedAt?: Date;
    } = {},
  ): MembershipJoinedEventV1 {
    const recordedAt = input.recordedAt ?? new Date();
    return {
      eventId: input.eventId ?? randomUUID(),
      tenantId: tenantA,
      type: 'membership.joined',
      schemaVersion: 1,
      aggregateType: 'membership',
      aggregateId: input.aggregateId ?? randomUUID(),
      aggregateVersion: input.aggregateVersion ?? '1',
      occurredAt: recordedAt.toISOString(),
      recordedAt: recordedAt.toISOString(),
      correlationId: randomUUID(),
      causationId: null,
      actorRef: 'test:fid31',
      payload: { customerId: customerA },
    };
  }

  async function postLedger(
    client: PoolClient,
    input: { tenantId?: string; accountId?: string; sourceKey: string; quantity?: bigint },
  ): Promise<void> {
    const now = new Date();
    await client.query('SELECT * FROM fideleo_post_loyalty_entry($1, $2, $3, $4, $5, $6, $7, $8)', [
      input.tenantId ?? tenantA,
      randomUUID(),
      input.accountId ?? accountA,
      'CREDIT',
      (input.quantity ?? 1n).toString(),
      input.sourceKey,
      now,
      now,
    ]);
  }

  async function executeCommand(input: {
    key: string;
    body: { value: string; nested?: { a: number; b: number } };
    event?: MembershipJoinedEventV1;
    consumers?: readonly string[];
    sourceKey?: string;
    failAfterPublish?: boolean;
  }) {
    return executor.execute({
      tenantId: tenantA,
      commandName: 'test.command',
      idempotencyKey: input.key,
      validatedRequest: input.body,
      execute: async (context) => {
        const sourceKey = input.sourceKey ?? `${prefix}:effect:${randomUUID()}`;
        await postLedger(context.client, { sourceKey });
        const published = input.event ?? event();
        await context.publish(published, input.consumers ?? ['test-consumer']);
        if (input.failAfterPublish) throw new Error('intentional rollback');
        return { eventId: published.eventId, sourceKey, value: input.body.value };
      },
    });
  }

  beforeAll(async () => {
    const now = new Date('2026-09-16T16:00:00.000Z');
    for (const [tenantId, customerId, memberId, programId, accountId, suffix] of [
      [tenantA, customerA, memberA, programA, accountA, 'a'],
      [tenantB, customerB, memberB, programB, accountB, 'b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [tenantId, `FID-31 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, now],
      );
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${prefix}-subject-${suffix}`, `${prefix}-${suffix}@example.test`, now],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [memberId, tenantId, customerId, now],
      );
      await ownerPool.query(
        `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
        [programId, tenantId, `${prefix}-program-${suffix}`, now],
      );
      await ownerPool.query(
        `INSERT INTO loyalty_account (
           id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'POINTS', 0, 0, $5, $5)`,
        [accountId, tenantId, memberId, programId, now],
      );
    }
  });

  afterAll(async () => {
    await Promise.all([
      runtimePool.end(),
      singleRuntimePool.end(),
      workerPool.end(),
      ownerPool.end(),
    ]);
  });

  it('hashes normalized validated JSON independently of object property order', () => {
    expect(canonicalRequestHash({ b: 2, a: { d: 'x', c: 1 } })).toBe(
      canonicalRequestHash({ a: { c: 1, d: 'x' }, b: 2 }),
    );
    expect(canonicalRequestHash({ a: '1' })).not.toBe(canonicalRequestHash({ a: 1 }));
    expect(() => canonicalRequestHash({ value: 1n })).toThrow(/JSON-compatible/u);
    expect(() => canonicalRequestHash({ value: new Date() })).toThrow(/plain validated DTO/u);
  });

  it('rolls business effect, processing reservation, outbox and delivery back together', async () => {
    const key = `${prefix}-rollback`;
    const sourceKey = `${prefix}:rollback-effect`;
    await expect(
      executeCommand({
        key,
        body: { value: 'rollback' },
        sourceKey,
        failAfterPublish: true,
      }),
    ).rejects.toThrow('intentional rollback');
    const persisted = await ownerPool.query<{
      effects: string;
      commands: string;
      events: string;
      deliveries: string;
    }>(
      `SELECT
        (SELECT count(*) FROM ledger_entry WHERE source_key = $1)::text AS effects,
        (SELECT count(*) FROM idempotency_record WHERE idempotency_key = $2)::text AS commands,
        (SELECT count(*) FROM outbox_event WHERE idempotency_record_id IN
          (SELECT id FROM idempotency_record WHERE idempotency_key = $2))::text AS events,
        (SELECT count(*) FROM outbox_delivery WHERE event_id IN
          (SELECT id FROM outbox_event WHERE idempotency_record_id IN
            (SELECT id FROM idempotency_record WHERE idempotency_key = $2)))::text AS deliveries`,
      [sourceKey, key],
    );
    expect(persisted.rows[0]).toEqual({
      effects: '0',
      commands: '0',
      events: '0',
      deliveries: '0',
    });
  });

  it('commits effect, completed idempotency, outbox and delivery atomically then replays', async () => {
    const key = `${prefix}-commit`;
    const sourceKey = `${prefix}:commit-effect`;
    const first = await executeCommand({ key, body: { value: 'same' }, sourceKey });
    const replay = await executeCommand({ key, body: { value: 'same' } });
    expect(first.replayed).toBe(false);
    expect(replay).toEqual({ replayed: true, result: first.result });
    await expect(executeCommand({ key, body: { value: 'different' } })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    const persisted = await ownerPool.query<{
      effects: string;
      commands: string;
      events: string;
      deliveries: string;
      status: string;
    }>(
      `SELECT
        (SELECT count(*) FROM ledger_entry WHERE source_key = $1)::text AS effects,
        count(DISTINCT command.id)::text AS commands,
        count(DISTINCT event.id)::text AS events,
        count(DISTINCT delivery.id)::text AS deliveries,
        min(command.status) AS status
       FROM idempotency_record command
       JOIN outbox_event event ON event.idempotency_record_id = command.id
       JOIN outbox_delivery delivery ON delivery.event_id = event.id
       WHERE command.idempotency_key = $2`,
      [sourceKey, key],
    );
    expect(persisted.rows[0]).toEqual({
      effects: '1',
      commands: '1',
      events: '1',
      deliveries: '1',
      status: 'COMPLETED',
    });
  });

  it('serializes 12 identical concurrent commands into one effect and one logical event', async () => {
    const key = `${prefix}-same-12`;
    const sharedEvent = event();
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        executeCommand({
          key,
          body: { nested: { b: 2, a: 1 }, value: 'same-12' },
          event: sharedEvent,
        }),
      ),
    );
    expect(results.filter(({ replayed }) => !replayed)).toHaveLength(1);
    expect(results.every(({ result }) => result.eventId === results[0]?.result.eventId)).toBe(true);
    expect(results.every(({ result }) => result.sourceKey === results[0]?.result.sourceKey)).toBe(
      true,
    );
    const stored = await ownerPool.query<{
      commands: string;
      events: string;
      deliveries: string;
      effects: string;
    }>(
      `SELECT
         count(DISTINCT command.id)::text AS commands,
         count(DISTINCT event.id)::text AS events,
         count(DISTINCT delivery.id)::text AS deliveries,
         count(DISTINCT entry.id)::text AS effects
       FROM idempotency_record command
       JOIN outbox_event event ON event.idempotency_record_id = command.id
       JOIN outbox_delivery delivery ON delivery.event_id = event.id
       JOIN ledger_entry entry ON entry.source_key = command.result->>'sourceKey'
       WHERE command.idempotency_key = $1`,
      [key],
    );
    expect(stored.rows[0]).toEqual({ commands: '1', events: '1', deliveries: '1', effects: '1' });
  });

  it('lets one of 12 different concurrent bodies win and rejects every other body', async () => {
    const key = `${prefix}-mismatch-12`;
    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        executeCommand({ key, body: { value: `body-${index}` } }),
      ),
    );
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = attempts.filter(
      (attempt): attempt is PromiseRejectedResult => attempt.status === 'rejected',
    );
    expect(rejected).toHaveLength(11);
    expect(
      rejected.every(
        ({ reason }) =>
          reason instanceof AsyncReliabilityError && reason.code === 'IDEMPOTENCY_KEY_REUSED',
      ),
    ).toBe(true);
    const stored = await ownerPool.query<{ commands: string; events: string; deliveries: string }>(
      `SELECT count(DISTINCT command.id)::text AS commands,
              count(DISTINCT event.id)::text AS events,
              count(DISTINCT delivery.id)::text AS deliveries
       FROM idempotency_record command
       JOIN outbox_event event ON event.idempotency_record_id = command.id
       JOIN outbox_delivery delivery ON delivery.event_id = event.id
       WHERE command.idempotency_key = $1`,
      [key],
    );
    expect(stored.rows[0]).toEqual({ commands: '1', events: '1', deliveries: '1' });
  });

  it('claims 12 deliveries concurrently without duplicate active leases and loses none', async () => {
    await ownerPool.query(
      `UPDATE outbox_delivery SET status = 'COMPLETED', completed_at = now(), updated_at = now(),
         lease_owner = NULL, lease_expires_at = NULL
       WHERE status <> 'COMPLETED'`,
    );
    const consumers = Array.from({ length: 12 }, (_, index) => `claim-consumer-${index}`);
    await executeCommand({
      key: `${prefix}-claim-12`,
      body: { value: 'claim-12' },
      consumers,
    });
    const now = new Date();
    const claims = (
      await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          deliveries.claim({
            leaseOwner: `dispatcher-${prefix}-${index}`,
            now,
            leaseDurationMs: 30_000,
            limit: 12,
          }),
        ),
      )
    ).flat();
    expect(claims).toHaveLength(12);
    expect(new Set(claims.map(({ deliveryId }) => deliveryId)).size).toBe(12);
    const unavailable = await deliveries.claim({
      leaseOwner: `dispatcher-${prefix}-extra`,
      now,
      leaseDurationMs: 30_000,
      limit: 12,
    });
    expect(unavailable).toEqual([]);
  });

  it('reclaims a lease after claim-before-enqueue crash and rejects the expired owner', async () => {
    const committed = await executeCommand({
      key: `${prefix}-claim-crash`,
      body: { value: 'claim-crash' },
      consumers: ['crash-claim-consumer'],
    });
    const t0 = new Date();
    const first = await deliveries.claim({
      leaseOwner: `${prefix}-dead`,
      now: t0,
      leaseDurationMs: 1_000,
      limit: 100,
    });
    const target = first.find(({ eventId }) => eventId === committed.result.eventId)!;
    const recoveredAt = new Date(t0.getTime() + 1_001);
    const second = await deliveries.claim({
      leaseOwner: `${prefix}-recovery`,
      now: recoveredAt,
      leaseDurationMs: 30_000,
      limit: 100,
    });
    expect(second.map(({ deliveryId }) => deliveryId)).toContain(target.deliveryId);
    await expect(
      deliveries.markEnqueued({
        deliveryId: target.deliveryId,
        leaseOwner: `${prefix}-dead`,
        now: recoveredAt,
        visibleAgainAt: new Date(recoveredAt.getTime() + 60_000),
      }),
    ).rejects.toMatchObject({ code: 'DELIVERY_LEASE_LOST' });
  });

  it('recovers a committed command after a crash before any enqueue', async () => {
    const committed = await executeCommand({
      key: `${prefix}-commit-before-enqueue-crash`,
      body: { value: 'commit-before-enqueue-crash' },
      consumers: ['post-crash-dispatcher'],
    });
    const durable = await ownerPool.query<{ event_id: string; status: string }>(
      `SELECT event_id, status FROM outbox_delivery
       WHERE event_id = $1 AND consumer_name = 'post-crash-dispatcher'`,
      [committed.result.eventId],
    );
    expect(durable.rows).toEqual([{ event_id: committed.result.eventId, status: 'PENDING' }]);
    const recoveredAt = new Date();
    const claims = await deliveries.claim({
      leaseOwner: `${prefix}-post-commit-recovery`,
      now: recoveredAt,
      leaseDurationMs: 30_000,
      limit: 100,
    });
    const recovered = claims.find(({ eventId }) => eventId === committed.result.eventId)!;
    expect(recovered).toBeDefined();
    await deliveries.markEnqueued({
      deliveryId: recovered.deliveryId,
      leaseOwner: `${prefix}-post-commit-recovery`,
      now: recoveredAt,
      visibleAgainAt: new Date(recoveredAt.getTime() + 60_000),
    });
    expect(
      (
        await ownerPool.query<{ status: string }>(
          'SELECT status FROM outbox_delivery WHERE id = $1',
          [recovered.deliveryId],
        )
      ).rows[0]?.status,
    ).toBe('ENQUEUED');
  });

  it('tolerates enqueue-before-mark crash, redelivery and duplicate consumer delivery', async () => {
    const committed = await executeCommand({
      key: `${prefix}-enqueue-before-mark-crash`,
      body: { value: 'enqueue-before-mark-crash' },
      consumers: ['enqueue-crash-consumer'],
    });
    const t0 = new Date();
    const firstClaims = await deliveries.claim({
      leaseOwner: `${prefix}-enqueue-crashed`,
      now: t0,
      leaseDurationMs: 1_000,
      limit: 100,
    });
    const first = firstClaims.find(({ eventId }) => eventId === committed.result.eventId)!;
    expect(first).toBeDefined();
    // The BullMQ enqueue is assumed successful here; PostgreSQL mark is intentionally omitted.
    const recoveredAt = new Date(t0.getTime() + 1_001);
    const secondClaims = await deliveries.claim({
      leaseOwner: `${prefix}-enqueue-recovery`,
      now: recoveredAt,
      leaseDurationMs: 30_000,
      limit: 100,
    });
    expect(secondClaims.map(({ deliveryId }) => deliveryId)).toContain(first.deliveryId);
    const sourceKey = `${prefix}:enqueue-crash-consumer-effect`;
    const consumed = await Promise.all(
      Array.from({ length: 2 }, () =>
        consumeEventOnce(workerPool, {
          eventId: committed.result.eventId,
          consumerName: 'enqueue-crash-consumer',
          knownConsumers: new Set(['enqueue-crash-consumer']),
          effect: (client) => postLedger(client, { sourceKey }),
        }),
      ),
    );
    expect(consumed.filter(({ alreadyProcessed }) => !alreadyProcessed)).toHaveLength(1);
    expect(consumed.filter(({ alreadyProcessed }) => alreadyProcessed)).toHaveLength(1);
    expect(
      (
        await ownerPool.query<{ count: string }>(
          'SELECT count(*) FROM ledger_entry WHERE source_key = $1',
          [sourceKey],
        )
      ).rows[0]?.count,
    ).toBe('1');
  });

  it('keeps PostgreSQL truth retryable while Redis is down and completes uniquely after recovery', async () => {
    const committed = await executeCommand({
      key: `${prefix}-redis-down`,
      body: { value: 'redis-down' },
      consumers: ['redis-recovery-consumer'],
    });
    const failedAt = new Date();
    const claims = await deliveries.claim({
      leaseOwner: `${prefix}-redis-down`,
      now: failedAt,
      leaseDurationMs: 30_000,
      limit: 100,
    });
    const target = claims.find(({ eventId }) => eventId === committed.result.eventId)!;
    await deliveries.retry({
      deliveryId: target.deliveryId,
      leaseOwner: `${prefix}-redis-down`,
      now: failedAt,
      availableAt: new Date(failedAt.getTime() + 1_000),
      errorCode: 'QUEUE_UNAVAILABLE',
    });
    const durable = await ownerPool.query<{ events: string; status: string; error: string }>(
      `SELECT (SELECT count(*) FROM outbox_event WHERE id = $1)::text AS events,
              status, last_error_code AS error
       FROM outbox_delivery WHERE id = $2`,
      [committed.result.eventId, target.deliveryId],
    );
    expect(durable.rows[0]).toEqual({ events: '1', status: 'PENDING', error: 'QUEUE_UNAVAILABLE' });

    const restoredAt = new Date(failedAt.getTime() + 1_001);
    const recovered = await deliveries.claim({
      leaseOwner: `${prefix}-redis-restored`,
      now: restoredAt,
      leaseDurationMs: 30_000,
      limit: 100,
    });
    expect(recovered.map(({ deliveryId }) => deliveryId)).toContain(target.deliveryId);
    const sourceKey = `${prefix}:redis-recovered-effect`;
    const first = await consumeEventOnce(workerPool, {
      eventId: committed.result.eventId,
      consumerName: 'redis-recovery-consumer',
      knownConsumers: new Set(['redis-recovery-consumer']),
      effect: (client) => postLedger(client, { sourceKey }),
    });
    const duplicate = await consumeEventOnce(workerPool, {
      eventId: committed.result.eventId,
      consumerName: 'redis-recovery-consumer',
      knownConsumers: new Set(['redis-recovery-consumer']),
      effect: (client) => postLedger(client, { sourceKey }),
    });
    expect(first.alreadyProcessed).toBe(false);
    expect(duplicate.alreadyProcessed).toBe(true);
  });

  it('deduplicates 12 concurrent deliveries with one receipt and one ledger effect', async () => {
    const tenantBBefore = await ownerPool.query<{ balance: string }>(
      'SELECT balance::text AS balance FROM loyalty_account WHERE id = $1',
      [accountB],
    );
    const committed = await executeCommand({
      key: `${prefix}-consume-12`,
      body: { value: 'consume-12' },
      consumers: ['ledger-projector'],
    });
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        consumeEventOnce(workerPool, {
          eventId: committed.result.eventId,
          consumerName: 'ledger-projector',
          knownConsumers: new Set(['ledger-projector']),
          effect: (client) =>
            postLedger(client, {
              sourceKey: `${prefix}:consumer:${committed.result.eventId}`,
              quantity: 10n,
            }),
        }),
      ),
    );
    expect(results.filter(({ alreadyProcessed }) => !alreadyProcessed)).toHaveLength(1);
    expect(results.filter(({ alreadyProcessed }) => alreadyProcessed)).toHaveLength(11);
    const persisted = await ownerPool.query<{ receipts: string; effects: string }>(
      `SELECT
         (SELECT count(*) FROM consumer_receipt WHERE event_id = $1 AND consumer_name = 'ledger-projector')::text AS receipts,
         (SELECT count(*) FROM ledger_entry WHERE source_key = $2)::text AS effects`,
      [committed.result.eventId, `${prefix}:consumer:${committed.result.eventId}`],
    );
    expect(persisted.rows[0]).toEqual({ receipts: '1', effects: '1' });
    const tenantBAfter = await ownerPool.query<{ balance: string }>(
      'SELECT balance::text AS balance FROM loyalty_account WHERE id = $1',
      [accountB],
    );
    expect(tenantBAfter.rows).toEqual(tenantBBefore.rows);
  });

  it('rolls a receipt back with a failed effect and permits a later successful retry', async () => {
    const committed = await executeCommand({
      key: `${prefix}-consumer-rollback`,
      body: { value: 'consumer-rollback' },
      consumers: ['rollback-consumer'],
    });
    await expect(
      consumeEventOnce(workerPool, {
        eventId: committed.result.eventId,
        consumerName: 'rollback-consumer',
        knownConsumers: new Set(['rollback-consumer']),
        effect: async (client) => {
          await postLedger(client, { sourceKey: `${prefix}:rolled-back-consumer` });
          throw new Error('consumer crash');
        },
      }),
    ).rejects.toThrow('consumer crash');
    expect(
      (
        await ownerPool.query<{ count: string }>(
          'SELECT count(*) FROM consumer_receipt WHERE event_id = $1',
          [committed.result.eventId],
        )
      ).rows[0]?.count,
    ).toBe('0');
    const retry = await consumeEventOnce(workerPool, {
      eventId: committed.result.eventId,
      consumerName: 'rollback-consumer',
      knownConsumers: new Set(['rollback-consumer']),
      effect: (client) => postLedger(client, { sourceKey: `${prefix}:successful-consumer` }),
    });
    expect(retry.alreadyProcessed).toBe(false);
  });

  it('enforces RLS, no-context/customer denial, pool rollback isolation and narrow grants', async () => {
    expect((await runtimePool.query('SELECT id FROM idempotency_record')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      for (const table of [
        'idempotency_record',
        'outbox_event',
        'outbox_delivery',
        'consumer_receipt',
      ]) {
        const rows = await client.query<{ tenant_id: string }>(`SELECT tenant_id FROM ${table}`);
        expect(rows.rows.every(({ tenant_id }) => tenant_id === tenantA)).toBe(true);
      }
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      expect((await client.query('SELECT id FROM outbox_event')).rows).toEqual([]);
      expect((await client.query('SELECT id FROM outbox_delivery')).rows).toEqual([]);
      expect((await client.query('SELECT event_id FROM consumer_receipt')).rows).toEqual([]);
    });
    await withCustomerTenantTransaction(runtimePool, customerA, tenantA, async (client) => {
      expect((await client.query('SELECT id FROM idempotency_record')).rows).toEqual([]);
      expect((await client.query('SELECT id FROM outbox_event')).rows).toEqual([]);
    });
    await expect(
      withTenantTransaction(singleRuntimePool, tenantA, async (client) => {
        expect((await client.query('SELECT id FROM outbox_event')).rowCount).toBeGreaterThan(0);
        throw new Error('rollback context');
      }),
    ).rejects.toThrow('rollback context');
    expect((await singleRuntimePool.query('SELECT id FROM outbox_event')).rows).toEqual([]);

    for (const statement of [
      'TRUNCATE idempotency_record CASCADE',
      'DELETE FROM outbox_event',
      "UPDATE outbox_delivery SET status = 'COMPLETED'",
      `INSERT INTO consumer_receipt (event_id, consumer_name, tenant_id, receipt_token, created_at)
       VALUES ('${randomUUID()}', 'forbidden', '${tenantA}', '${randomUUID()}', now())`,
    ]) {
      await expect(runtimePool.query(statement)).rejects.toMatchObject({ code: '42501' });
    }
    await expect(workerPool.query('SELECT * FROM outbox_event')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      runtimePool.query(
        "SELECT * FROM fideleo_claim_outbox_deliveries('forbidden', now(), interval '30 seconds', 1)",
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      workerPool.query(
        `SELECT * FROM fideleo_begin_idempotent_command(
           $1, $2, 'forbidden', 'forbidden', $3, $4, now()
         )`,
        [tenantA, randomUUID(), 'a'.repeat(64), randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const relations = await ownerPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname = ANY($1::text[]) ORDER BY relname`,
      [['idempotency_record', 'outbox_event', 'outbox_delivery', 'consumer_receipt']],
    );
    expect(relations.rows).toHaveLength(4);
    expect(relations.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
    const roles = await ownerPool.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
       WHERE rolname IN ('fideleo_app', 'fideleo_worker') ORDER BY rolname`,
    );
    expect(roles.rows).toEqual([
      { rolname: 'fideleo_app', rolsuper: false, rolbypassrls: false },
      { rolname: 'fideleo_worker', rolsuper: false, rolbypassrls: false },
    ]);
  });

  it('does not reveal unknown consumers or deliveries', async () => {
    await expect(
      consumeEventOnce(workerPool, {
        eventId: randomUUID(),
        consumerName: 'unknown',
        knownConsumers: new Set(),
        effect: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'CONSUMER_UNKNOWN' });
    await expect(
      consumeEventOnce(workerPool, {
        eventId: randomUUID(),
        consumerName: 'known',
        knownConsumers: new Set(['known']),
        effect: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'DELIVERY_NOT_FOUND' });
  });
});
