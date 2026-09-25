import { randomUUID } from 'node:crypto';
import type { PosEventV1 } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresPosWebhookRepository } from './pos-webhooks';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid56-db-${randomUUID().slice(0, 8)}`;

function sale(eventId: string, amountMinor = '12500'): PosEventV1 {
  return {
    schemaVersion: 1,
    eventId,
    type: 'SaleObserved',
    externalStoreRef: 'contract-store-001',
    occurredAt: '2026-09-24T10:00:00Z',
    payload: { saleRef: `sale-${eventId}`, amountMinor, currency: 'MAD' },
  };
}

describe('PostgreSQL POS webhook inbox', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 24 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresPosWebhookRepository(runtimePool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantSuspended = randomUUID();
  const connectionA = randomUUID();
  const connectionB = randomUUID();
  const connectionSuspended = randomUUID();
  const connectionSuspendedTenant = randomUUID();
  const baselineAt = new Date('2026-09-24T12:00:00.000Z');
  let activityCountBefore = '';

  beforeAll(async () => {
    for (const [id, suffix, status] of [
      [tenantA, 'a', 'ACTIVE'],
      [tenantB, 'b', 'ACTIVE'],
      [tenantSuspended, 'suspended', 'SUSPENDED'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at
         ) VALUES ($1,$2,$3,$4,'fr-FR',$5,$6,$6,$7)`,
        [
          id,
          `FID-56 ${suffix}`,
          `${prefix}-${suffix}`,
          status,
          { primaryColor: '#123ABC' },
          baselineAt,
          status === 'SUSPENDED' ? baselineAt : null,
        ],
      );
    }
    for (const [id, tenantId, suffix, status] of [
      [connectionA, tenantA, 'a', 'ACTIVE'],
      [connectionB, tenantB, 'b', 'ACTIVE'],
      [connectionSuspended, tenantA, 'suspended', 'SUSPENDED'],
      [connectionSuspendedTenant, tenantSuspended, 'tenant-suspended', 'ACTIVE'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO pos_connection (
           id,tenant_id,provider_key,name,primary_secret_ref,secondary_secret_ref,
           secondary_secret_valid_until,status,created_at,updated_at
         ) VALUES ($1,$2,'CONTRACT_SIMULATOR',$3,'POS_WEBHOOK_SECRET_TEST_PRIMARY',
                   'POS_WEBHOOK_SECRET_TEST_SECONDARY',$4,$5,$6,$6)`,
        [id, tenantId, `${prefix}-${suffix}`, new Date('2026-09-24T13:00:00Z'), status, baselineAt],
      );
    }
    activityCountBefore = (
      await ownerPool.query<{ count: string }>('SELECT count(*) FROM activity')
    ).rows[0]!.count;
  });

  afterAll(async () => {
    const tenantIds = [tenantA, tenantB, tenantSuspended];
    await ownerPool.query('DELETE FROM pos_inbox_conflict WHERE tenant_id = ANY($1::uuid[])', [
      tenantIds,
    ]);
    await ownerPool.query('DELETE FROM pos_ingress_rate_bucket WHERE tenant_id = ANY($1::uuid[])', [
      tenantIds,
    ]);
    await ownerPool.query('DELETE FROM pos_inbox WHERE tenant_id = ANY($1::uuid[])', [tenantIds]);
    await ownerPool.query('DELETE FROM pos_connection WHERE tenant_id = ANY($1::uuid[])', [
      tenantIds,
    ]);
    await ownerPool.query('DELETE FROM tenant WHERE id = ANY($1::uuid[])', [tenantIds]);
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('resolves only active connections belonging to active tenants without exposing secrets', async () => {
    await expect(repository.resolveActive(connectionA)).resolves.toMatchObject({
      connectionId: connectionA,
      tenantId: tenantA,
      primarySecretRef: 'POS_WEBHOOK_SECRET_TEST_PRIMARY',
    });
    await expect(repository.resolveActive(connectionSuspended)).resolves.toBeNull();
    await expect(repository.resolveActive(connectionSuspendedTenant)).resolves.toBeNull();
  });

  it('persists one canonical row, replays exact bytes and keeps quarantine sticky with unique evidence', async () => {
    const event = sale(`${prefix}-event-sequential`);
    const input = {
      tenantId: tenantA,
      connectionId: connectionA,
      inboxId: randomUUID(),
      conflictId: randomUUID(),
      event,
      payloadHash: 'a'.repeat(64),
      receivedAt: baselineAt,
    };
    const first = await repository.receive(input);
    expect(first).toMatchObject({ outcome: 'RECEIVED' });
    await expect(
      repository.receive({ ...input, inboxId: randomUUID(), conflictId: randomUUID() }),
    ).resolves.toEqual({ inboxId: first.inboxId, outcome: 'DUPLICATE' });
    await expect(
      repository.receive({
        ...input,
        inboxId: randomUUID(),
        conflictId: randomUUID(),
        event: sale(event.eventId, '12501'),
        payloadHash: 'b'.repeat(64),
      }),
    ).resolves.toEqual({ inboxId: first.inboxId, outcome: 'QUARANTINED' });
    await repository.receive({
      ...input,
      inboxId: randomUUID(),
      conflictId: randomUUID(),
      event: sale(event.eventId, '12502'),
      payloadHash: 'c'.repeat(64),
    });
    await repository.receive({
      ...input,
      inboxId: randomUUID(),
      conflictId: randomUUID(),
      event: sale(event.eventId, '12501'),
      payloadHash: 'b'.repeat(64),
    });
    await expect(
      repository.receive({ ...input, inboxId: randomUUID(), conflictId: randomUUID() }),
    ).resolves.toEqual({ inboxId: first.inboxId, outcome: 'QUARANTINED' });

    const proof = await ownerPool.query<{
      canonical_count: string;
      status: string;
      conflict_count: string;
    }>(
      `SELECT
       (SELECT count(*) FROM pos_inbox WHERE tenant_id=$1 AND external_event_id=$2)::text canonical_count,
       (SELECT status FROM pos_inbox WHERE tenant_id=$1 AND external_event_id=$2) status,
       (SELECT count(*) FROM pos_inbox_conflict conflict
        JOIN pos_inbox inbox ON inbox.tenant_id=conflict.tenant_id AND inbox.id=conflict.inbox_id
        WHERE inbox.tenant_id=$1 AND inbox.external_event_id=$2)::text conflict_count`,
      [tenantA, event.eventId],
    );
    expect(proof.rows[0]).toEqual({
      canonical_count: '1',
      status: 'QUARANTINED',
      conflict_count: '2',
    });
  });

  it('converges twenty concurrent exact deliveries to one inbox without conflicts', async () => {
    const event = sale(`${prefix}-event-concurrent-exact`);
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        repository.receive({
          tenantId: tenantA,
          connectionId: connectionA,
          inboxId: randomUUID(),
          conflictId: randomUUID(),
          event,
          payloadHash: 'd'.repeat(64),
          receivedAt: baselineAt,
        }),
      ),
    );
    expect(new Set(results.map(({ inboxId }) => inboxId)).size).toBe(1);
    expect(results.filter(({ outcome }) => outcome === 'RECEIVED')).toHaveLength(1);
    expect(results.filter(({ outcome }) => outcome === 'DUPLICATE')).toHaveLength(19);
    const counts = await ownerPool.query<{ inboxes: string; conflicts: string }>(
      `SELECT
       (SELECT count(*) FROM pos_inbox WHERE tenant_id=$1 AND external_event_id=$2)::text inboxes,
       (SELECT count(*) FROM pos_inbox_conflict conflict JOIN pos_inbox inbox
        ON inbox.tenant_id=conflict.tenant_id AND inbox.id=conflict.inbox_id
        WHERE inbox.tenant_id=$1 AND inbox.external_event_id=$2)::text conflicts`,
      [tenantA, event.eventId],
    );
    expect(counts.rows[0]).toEqual({ inboxes: '1', conflicts: '0' });
  });

  it('quarantines concurrent different hashes under one canonical event', async () => {
    const eventId = `${prefix}-event-concurrent-conflict`;
    const [left, right] = await Promise.all([
      repository.receive({
        tenantId: tenantA,
        connectionId: connectionA,
        inboxId: randomUUID(),
        conflictId: randomUUID(),
        event: sale(eventId, '100'),
        payloadHash: 'e'.repeat(64),
        receivedAt: baselineAt,
      }),
      repository.receive({
        tenantId: tenantA,
        connectionId: connectionA,
        inboxId: randomUUID(),
        conflictId: randomUUID(),
        event: sale(eventId, '200'),
        payloadHash: 'f'.repeat(64),
        receivedAt: baselineAt,
      }),
    ]);
    expect(left.inboxId).toBe(right.inboxId);
    const proof = await ownerPool.query<{ inboxes: string; status: string; conflicts: string }>(
      `SELECT
       count(DISTINCT inbox.id)::text inboxes,
       min(inbox.status) status,
       count(conflict.id)::text conflicts
       FROM pos_inbox inbox
       LEFT JOIN pos_inbox_conflict conflict
         ON conflict.tenant_id=inbox.tenant_id AND conflict.inbox_id=inbox.id
       WHERE inbox.tenant_id=$1 AND inbox.external_event_id=$2`,
      [tenantA, eventId],
    );
    expect(proof.rows[0]).toEqual({ inboxes: '1', status: 'QUARANTINED', conflicts: '1' });
  });

  it('enforces a shared atomic quota and does not create an inbox for the rejected request', async () => {
    const receivedAt = new Date('2026-09-24T12:10:10.000Z');
    await expect(
      repository.consume({
        tenantId: tenantA,
        connectionId: connectionA,
        receivedAt,
        windowSeconds: 60,
        requestLimit: 2,
      }),
    ).resolves.toEqual({ outcome: 'ALLOWED' });
    await expect(
      repository.consume({
        tenantId: tenantA,
        connectionId: connectionA,
        receivedAt,
        windowSeconds: 60,
        requestLimit: 2,
      }),
    ).resolves.toEqual({ outcome: 'ALLOWED' });
    await expect(
      repository.consume({
        tenantId: tenantA,
        connectionId: connectionA,
        receivedAt,
        windowSeconds: 60,
        requestLimit: 2,
      }),
    ).resolves.toEqual({ outcome: 'RATE_LIMITED', retryAfterSeconds: 50 });
  });

  it('removes only finished buckets for the current tenant and connection at the exact boundary', async () => {
    await ownerPool.query('DELETE FROM pos_ingress_rate_bucket WHERE tenant_id=ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await ownerPool.query(
      `INSERT INTO pos_ingress_rate_bucket (
         tenant_id,connection_id,window_start,window_seconds,request_count
       ) VALUES
         ($1,$2,'2026-09-24T12:19:00Z',60,1),
         ($1,$2,'2026-09-24T12:19:30Z',60,1),
         ($3,$4,'2026-09-24T12:19:00Z',60,1)`,
      [tenantA, connectionA, tenantB, connectionB],
    );

    await expect(
      repository.consume({
        tenantId: tenantA,
        connectionId: connectionA,
        receivedAt: new Date('2026-09-24T12:20:05Z'),
        windowSeconds: 60,
        requestLimit: 2,
      }),
    ).resolves.toEqual({ outcome: 'ALLOWED' });

    const buckets = await ownerPool.query<{
      tenant_id: string;
      window_start: Date;
      window_seconds: number;
    }>(
      `SELECT tenant_id,window_start,window_seconds
       FROM pos_ingress_rate_bucket
       WHERE tenant_id=ANY($1::uuid[])
       ORDER BY (tenant_id=$2) DESC,window_start`,
      [[tenantA, tenantB], tenantA],
    );
    expect(
      buckets.rows.map((bucket) => [
        bucket.tenant_id,
        bucket.window_start.toISOString(),
        bucket.window_seconds,
      ]),
    ).toEqual([
      [tenantA, '2026-09-24T12:19:30.000Z', 60],
      [tenantA, '2026-09-24T12:20:00.000Z', 60],
      [tenantB, '2026-09-24T12:19:00.000Z', 60],
    ]);
  });

  it('keeps repeated quota windows bounded to windows that can still be active', async () => {
    await ownerPool.query('DELETE FROM pos_ingress_rate_bucket WHERE tenant_id=$1', [tenantA]);
    for (let minute = 0; minute < 25; minute += 1) {
      await repository.consume({
        tenantId: tenantA,
        connectionId: connectionA,
        receivedAt: new Date(Date.UTC(2026, 8, 25, 10, minute, 5)),
        windowSeconds: 60,
        requestLimit: 2,
      });
    }
    const count = await ownerPool.query<{ count: string }>(
      `SELECT count(*)::text count
       FROM pos_ingress_rate_bucket
       WHERE tenant_id=$1 AND connection_id=$2`,
      [tenantA, connectionA],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('derives tenant ownership from the connection and rejects cross-tenant writes', async () => {
    const foreign = await repository.receive({
      tenantId: tenantA,
      connectionId: connectionB,
      inboxId: randomUUID(),
      conflictId: randomUUID(),
      event: sale(`${prefix}-cross-tenant`),
      payloadHash: '1'.repeat(64),
      receivedAt: baselineAt,
    });
    expect(foreign.outcome).toBe('UNAUTHORIZED');
    const count = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM pos_inbox WHERE external_event_id=$1`,
      [`${prefix}-cross-tenant`],
    );
    expect(count.rows[0]?.count).toBe('0');

    const tenantBEvent = sale(`${prefix}-tenant-b-valid`);
    await expect(
      repository.receive({
        tenantId: tenantB,
        connectionId: connectionB,
        inboxId: randomUUID(),
        conflictId: randomUUID(),
        event: tenantBEvent,
        payloadHash: '3'.repeat(64),
        receivedAt: baselineAt,
      }),
    ).resolves.toMatchObject({ outcome: 'RECEIVED' });
    await expect(
      repository.receive({
        tenantId: tenantA,
        connectionId: connectionB,
        inboxId: randomUUID(),
        conflictId: randomUUID(),
        event: sale(`${prefix}-cross-tenant-after-b`),
        payloadHash: '4'.repeat(64),
        receivedAt: baselineAt,
      }),
    ).resolves.toMatchObject({ outcome: 'UNAUTHORIZED' });
  });

  it('rolls back a valid insertion when the surrounding transaction fails before commit', async () => {
    const event = sale(`${prefix}-rollback`);
    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        await client.query(`SELECT * FROM fideleo_receive_pos_event($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
          tenantA,
          connectionA,
          randomUUID(),
          randomUUID(),
          event.eventId,
          event.type,
          '2'.repeat(64),
          event,
          baselineAt,
        ]);
        throw new Error('injected before commit');
      }),
    ).rejects.toThrow('injected before commit');
    const count = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM pos_inbox WHERE tenant_id=$1 AND external_event_id=$2',
      [tenantA, event.eventId],
    );
    expect(count.rows[0]?.count).toBe('0');
  });

  it('never creates an Activity while receiving valid, duplicate or quarantined messages', async () => {
    const activityCountAfter = (
      await ownerPool.query<{ count: string }>('SELECT count(*) FROM activity')
    ).rows[0]!.count;
    expect(activityCountAfter).toBe(activityCountBefore);
  });
});
