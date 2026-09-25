import { createHash, randomUUID } from 'node:crypto';
import { ReceivePosWebhook, createPosWebhookSignature } from '@fideleo/application';
import { parsePosEventV1 } from '@fideleo/contracts';
import { PostgresPosWebhookRepository } from '@fideleo/database';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiApplication } from './app';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid56-api-${randomUUID().slice(0, 8)}`;
const primary = Buffer.alloc(32, 0x31);
const secondary = Buffer.alloc(32, 0x32);
const now = new Date('2026-09-24T15:00:00.000Z');
const timestamp = String(Math.floor(now.getTime() / 1_000));

function sale(eventId: string, amountMinor = '12500') {
  return {
    schemaVersion: 1,
    eventId,
    type: 'SaleObserved',
    externalStoreRef: 'contract-store-api',
    occurredAt: '2026-09-24T14:59:00Z',
    payload: { saleRef: `sale-${eventId}`, amountMinor, currency: 'MAD' },
  };
}

describe('POST /v1/integrations/pos/:connectionId/events with PostgreSQL', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresPosWebhookRepository(runtimePool);
  const tenantId = randomUUID();
  const suspendedTenantId = randomUUID();
  const connectionId = randomUUID();
  const suspendedConnectionId = randomUUID();
  const suspendedTenantConnectionId = randomUUID();
  const expiredSecondaryConnectionId = randomUUID();
  let app: NestFastifyApplication;
  let activityCountBefore = '';

  async function post(input: {
    connection?: string;
    body: string;
    secret?: Uint8Array;
    timestampValue?: string;
    signature?: string;
    contentType?: string;
  }) {
    const timestampValue = input.timestampValue ?? timestamp;
    const raw = Buffer.from(input.body);
    const signature =
      input.signature ?? createPosWebhookSignature(input.secret ?? primary, timestampValue, raw);
    return app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: `/v1/integrations/pos/${input.connection ?? connectionId}/events`,
        headers: {
          'content-type': input.contentType ?? 'application/json; charset=utf-8',
          'x-fideleo-pos-timestamp': timestampValue,
          'x-fideleo-pos-signature': signature,
          'x-request-id': randomUUID(),
        },
        payload: input.body,
      });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    process.env.WORKOS_API_KEY ??= 'sk_test_staff';
    process.env.WORKOS_CLIENT_ID ??= 'client_test_staff';
    process.env.WORKOS_CUSTOMER_API_KEY ??= 'sk_test_customer';
    process.env.WORKOS_CUSTOMER_CLIENT_ID ??= 'client_test_customer';
    process.env.WORKOS_AUTHKIT_ISSUER ??= 'https://auth.example.test';
    for (const [id, suffix, status] of [
      [tenantId, 'active', 'ACTIVE'],
      [suspendedTenantId, 'suspended', 'SUSPENDED'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at
         ) VALUES ($1,$2,$3,$4,'fr-FR',$5,$6,$6,$7)`,
        [
          id,
          `FID-56 API ${suffix}`,
          `${prefix}-${suffix}`,
          status,
          { primaryColor: '#123ABC' },
          now,
          status === 'SUSPENDED' ? now : null,
        ],
      );
    }
    for (const [id, connectionTenant, name, status, secondaryUntil] of [
      [connectionId, tenantId, 'active', 'ACTIVE', new Date('2026-09-24T15:05:00Z')],
      [suspendedConnectionId, tenantId, 'suspended', 'SUSPENDED', new Date('2026-09-24T15:05:00Z')],
      [
        suspendedTenantConnectionId,
        suspendedTenantId,
        'tenant-suspended',
        'ACTIVE',
        new Date('2026-09-24T15:05:00Z'),
      ],
      [expiredSecondaryConnectionId, tenantId, 'expired-secondary', 'ACTIVE', now],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO pos_connection (
           id,tenant_id,provider_key,name,primary_secret_ref,secondary_secret_ref,
           secondary_secret_valid_until,status,created_at,updated_at
         ) VALUES ($1,$2,'CONTRACT_SIMULATOR',$3,'POS_WEBHOOK_SECRET_TEST_PRIMARY',
                   'POS_WEBHOOK_SECRET_TEST_SECONDARY',$4,$5,$6,$6)`,
        [id, connectionTenant, `${prefix}-${name}`, secondaryUntil, status, now],
      );
    }
    const receiver = new ReceivePosWebhook(
      repository,
      {
        resolve: async (reference) => (reference.endsWith('SECONDARY') ? secondary : primary),
      },
      repository,
      repository,
      {
        bodyLimitBytes: 1_024,
        timestampToleranceSeconds: 300,
        rateLimitPerMinute: 2,
        now: () => now,
        parseEvent: parsePosEventV1,
      },
    );
    app = await createApiApplication({
      sessionAuthenticator: new FakeSessionAuthenticator(),
      posWebhookOperations: receiver,
    });
    await app.init();
    activityCountBefore = (
      await ownerPool.query<{ count: string }>('SELECT count(*) FROM activity')
    ).rows[0]!.count;
  });

  beforeEach(async () => {
    await ownerPool.query('DELETE FROM pos_ingress_rate_bucket WHERE tenant_id=$1', [tenantId]);
  });

  afterAll(async () => {
    if (app) await app.close();
    const tenantIds = [tenantId, suspendedTenantId];
    await ownerPool.query('DELETE FROM pos_inbox_conflict WHERE tenant_id=ANY($1::uuid[])', [
      tenantIds,
    ]);
    await ownerPool.query('DELETE FROM pos_ingress_rate_bucket WHERE tenant_id=ANY($1::uuid[])', [
      tenantIds,
    ]);
    await ownerPool.query('DELETE FROM pos_inbox WHERE tenant_id=ANY($1::uuid[])', [tenantIds]);
    await ownerPool.query('DELETE FROM pos_connection WHERE tenant_id=ANY($1::uuid[])', [
      tenantIds,
    ]);
    await ownerPool.query('DELETE FROM tenant WHERE id=ANY($1::uuid[])', [tenantIds]);
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('authenticates raw bytes, derives tenant and returns 202 only after a durable inbox commit', async () => {
    const body = JSON.stringify(sale(`${prefix}-nominal`));
    const response = await post({ body });
    expect(response.statusCode).toBe(202);
    const accepted = response.json<{ inboxId: string; status: string }>();
    expect(accepted.status).toBe('RECEIVED');
    const stored = await ownerPool.query<{
      tenant_id: string;
      payload_hash: string;
      event_payload: unknown;
      status: string;
    }>('SELECT tenant_id,payload_hash,event_payload,status FROM pos_inbox WHERE id=$1', [
      accepted.inboxId,
    ]);
    expect(stored.rows[0]).toEqual({
      tenant_id: tenantId,
      payload_hash: createHash('sha256').update(body).digest('hex'),
      event_payload: sale(`${prefix}-nominal`),
      status: 'RECEIVED',
    });
  });

  it('replays exact delivery with one row and quarantines a valid conflicting body', async () => {
    const eventId = `${prefix}-duplicate-conflict`;
    const original = JSON.stringify(sale(eventId, '100'));
    const first = await post({ body: original });
    const duplicate = await post({ body: original });
    expect(first.statusCode).toBe(202);
    expect(duplicate.statusCode).toBe(202);
    expect(duplicate.json()).toEqual({ ...first.json(), status: 'DUPLICATE' });

    await ownerPool.query('DELETE FROM pos_ingress_rate_bucket WHERE tenant_id=$1', [tenantId]);
    const conflict = await post({ body: JSON.stringify(sale(eventId, '200')) });
    expect(conflict.statusCode).toBe(202);
    expect(conflict.json()).toEqual({ ...first.json(), status: 'QUARANTINED' });
    const proof = await ownerPool.query<{ inboxes: string; status: string; conflicts: string }>(
      `SELECT count(DISTINCT inbox.id)::text inboxes, min(inbox.status) status,
              count(conflict.id)::text conflicts
       FROM pos_inbox inbox LEFT JOIN pos_inbox_conflict conflict
         ON conflict.tenant_id=inbox.tenant_id AND conflict.inbox_id=inbox.id
       WHERE inbox.tenant_id=$1 AND inbox.external_event_id=$2`,
      [tenantId, eventId],
    );
    expect(proof.rows[0]).toEqual({ inboxes: '1', status: 'QUARANTINED', conflicts: '1' });
  });

  it('rejects invalid signatures and raw-body tampering before any inbox or Activity', async () => {
    const invalidId = `${prefix}-invalid-signature`;
    const invalid = await post({
      body: JSON.stringify(sale(invalidId)),
      secret: Buffer.alloc(32, 9),
    });
    expect(invalid.statusCode).toBe(401);
    expect(invalid.json()).toMatchObject({ code: 'POS_WEBHOOK_UNAUTHORIZED' });

    const rawId = `${prefix}-raw-tamper`;
    const compact = JSON.stringify(sale(rawId));
    const formatted = JSON.stringify(sale(rawId), null, 2);
    const signature = createPosWebhookSignature(primary, timestamp, Buffer.from(compact));
    const tampered = await post({ body: formatted, signature });
    expect(tampered.statusCode).toBe(401);
    const counts = await ownerPool.query<{ inboxes: string; activities: string }>(
      `SELECT
       (SELECT count(*) FROM pos_inbox WHERE external_event_id=ANY($1::text[]))::text inboxes,
       (SELECT count(*) FROM activity)::text activities`,
      [[invalidId, rawId]],
    );
    expect(counts.rows[0]).toEqual({ inboxes: '0', activities: activityCountBefore });
  });

  it('binds timestamp, supports primary/secondary rotation and hides suspended state', async () => {
    const tamperedTimestamp = await post({
      body: JSON.stringify(sale(`${prefix}-timestamp-tamper`)),
      timestampValue: String(Number(timestamp) + 1),
      signature: createPosWebhookSignature(
        primary,
        timestamp,
        Buffer.from(JSON.stringify(sale(`${prefix}-timestamp-tamper`))),
      ),
    });
    expect(tamperedTimestamp.statusCode).toBe(401);

    const primaryResponse = await post({
      body: JSON.stringify(sale(`${prefix}-rotation-primary`)),
    });
    const secondaryResponse = await post({
      body: JSON.stringify(sale(`${prefix}-rotation-secondary`)),
      secret: secondary,
    });
    expect(primaryResponse.statusCode).toBe(202);
    expect(secondaryResponse.statusCode).toBe(202);

    const expired = await post({
      connection: expiredSecondaryConnectionId,
      body: JSON.stringify(sale(`${prefix}-rotation-expired`)),
      secret: secondary,
    });
    expect(expired.statusCode).toBe(401);
    const suspended = await post({
      connection: suspendedConnectionId,
      body: JSON.stringify(sale(`${prefix}-connection-suspended`)),
    });
    const tenantSuspended = await post({
      connection: suspendedTenantConnectionId,
      body: JSON.stringify(sale(`${prefix}-tenant-suspended`)),
    });
    expect(suspended.statusCode).toBe(401);
    expect(tenantSuspended.statusCode).toBe(401);
  });

  it('rejects malformed JSON and invalid FID-55 contracts only after valid authentication', async () => {
    const unauthenticatedMalformed = await post({ body: '{', secret: Buffer.alloc(32, 0x7f) });
    expect(unauthenticatedMalformed.statusCode).toBe(401);
    expect(unauthenticatedMalformed.json()).toMatchObject({ code: 'POS_WEBHOOK_UNAUTHORIZED' });

    const malformed = await post({ body: '{' });
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json()).toMatchObject({ code: 'POS_EVENT_INVALID' });
    const invalidContractBody = JSON.stringify({
      ...sale(`${prefix}-invalid-contract`),
      schemaVersion: 2,
    });
    const invalidContract = await post({ body: invalidContractBody });
    expect(invalidContract.statusCode).toBe(422);
    expect(invalidContract.json()).toMatchObject({ code: 'POS_EVENT_INVALID' });
  });

  it('enforces raw length and a PostgreSQL-shared rate limit with Retry-After', async () => {
    const oversizedBody = JSON.stringify({ value: 'x'.repeat(1_100) });
    const oversized = await post({ body: oversizedBody });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json()).toMatchObject({ code: 'POS_WEBHOOK_PAYLOAD_TOO_LARGE' });

    const first = await post({ body: JSON.stringify(sale(`${prefix}-quota-a`)) });
    const second = await post({ body: JSON.stringify(sale(`${prefix}-quota-b`)) });
    const third = await post({ body: JSON.stringify(sale(`${prefix}-quota-c`)) });
    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(third.statusCode).toBe(429);
    expect(third.headers['retry-after']).toBe('60');
    expect(third.json()).toMatchObject({ code: 'POS_WEBHOOK_RATE_LIMITED' });
    const count = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM pos_inbox WHERE external_event_id LIKE $1',
      [`${prefix}-quota-%`],
    );
    expect(count.rows[0]?.count).toBe('2');
  });

  it('keeps invalid content types outside the inbox', async () => {
    const eventId = `${prefix}-content-type`;
    const response = await post({ body: JSON.stringify(sale(eventId)), contentType: 'text/plain' });
    expect(response.statusCode).toBe(422);
    const count = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM pos_inbox WHERE external_event_id=$1',
      [eventId],
    );
    expect(count.rows[0]?.count).toBe('0');
  });
});
