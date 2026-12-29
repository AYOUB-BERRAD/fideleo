import { randomUUID } from 'node:crypto';
import { correctableActivityListSchema } from '@fideleo/contracts';
import {
  PostgresActivityCommandGateway,
  PostgresLoyaltyHoldGateway,
  withTenantTransaction,
} from '@fideleo/database';
import type { StaffRole } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid32-api-${randomUUID().slice(0, 8)}`;
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('Loyalty adjustments API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const sessions = new FakeSessionAuthenticator();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeHistorical = randomUUID();
  const storeOutside = randomUUID();
  const storeB = randomUUID();
  const memberA = randomUUID();
  const memberB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();
  const versionA = randomUUID();
  const versionB = randomUUID();
  const roles = ['OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST'] as const;
  let activityA = '';
  let activityHistorical = '';
  let activityOutside = '';
  let activityWithHold = '';
  let activityB = '';
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  function headers(role: (typeof roles)[number], key: string = randomUUID()) {
    return {
      authorization: `Bearer ${role.toLowerCase()}-adjust-token`,
      'x-tenant-id': tenantA,
      'idempotency-key': key,
    };
  }

  function payload(activityId = activityA, overrides: Record<string, unknown> = {}) {
    return {
      activityId,
      kind: 'RETURN',
      sourceRef: `${prefix}:return:${randomUUID()}`,
      quantity: '1',
      reason: 'Qualifying purchase returned.',
      ...overrides,
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const now = new Date('2026-09-17T08:00:00.000Z');
    for (const role of roles) {
      sessions.register(
        `${role.toLowerCase()}-adjust-token`,
        `${prefix}-${role.toLowerCase()}`,
        role,
      );
    }
    for (const [tenantId, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [tenantId, `FID-32 API ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, now],
      );
    }
    for (const [id, tenantId, code] of [
      [storeA, tenantA, 'a'],
      [storeHistorical, tenantA, 'historical'],
      [storeOutside, tenantA, 'outside'],
      [storeB, tenantB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, google_review_url, hours,
           brand_config, version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, $4, 'UTC', 'ACTIVE', NULL, $5, NULL, 1, $6, $6, NULL)`,
        [id, tenantId, `${prefix}-${code}`, `${prefix}-${code}`, hours, now],
      );
    }
    for (const [membershipId, tenantId] of [
      [memberA, tenantA],
      [memberB, tenantB],
    ]) {
      const customerId = randomUUID();
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at, status,
           created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${prefix}-${customerId}`, `${customerId}@example.test`, now],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [membershipId, tenantId, customerId, now],
      );
    }
    for (const [tenantId, programId, versionId] of [
      [tenantA, programA, versionA],
      [tenantB, programB, versionB],
    ] as Array<[string, string, string]>) {
      await ownerPool.query(
        `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
        [programId, tenantId, `${prefix}-${programId}`, now],
      );
      await ownerPool.query(
        `INSERT INTO program_version (
           id, tenant_id, program_id, version, mode, status, timezone, effective_from,
           expires_after_days, created_at, updated_at, published_at, retired_at
         ) VALUES ($1, $2, $3, 1, 'POINTS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
        [versionId, tenantId, programId, now],
      );
      await ownerPool.query(
        `INSERT INTO earning_rule (
           id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
         ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
        [randomUUID(), tenantId, versionId, { type: 'FIXED_POINTS', units: 7 }, now],
      );
      await withTenantTransaction(runtimePool, tenantId, (client) =>
        client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
          tenantId,
          programId,
          versionId,
          now,
        ]),
      );
    }

    const activityGateway = new PostgresActivityCommandGateway(runtimePool);
    const record = async (tenantId: string, membershipId: string, storeId: string, name: string) =>
      (
        await activityGateway.record({
          tenantId,
          idempotencyKey: randomUUID(),
          requestId: randomUUID(),
          actorRef: `staff-membership:${randomUUID()}`,
          membershipId,
          storeId,
          source: 'STAFF',
          kind: 'VISIT',
          sourceRef: `${prefix}:activity:${name}`,
          occurredAt: new Date('2026-09-17T10:00:00.000Z'),
          observedMinor: null,
          currency: null,
        })
      ).result.activityId;
    activityA = await record(tenantA, memberA, storeA, 'a');
    activityHistorical = await record(tenantA, memberA, storeHistorical, 'historical');
    activityOutside = await record(tenantA, memberA, storeOutside, 'outside');
    activityWithHold = await record(tenantA, memberA, storeA, 'with-hold');
    activityB = await record(tenantB, memberB, storeB, 'b');

    for (const role of roles) {
      const userId = randomUUID();
      const staffMembershipId = randomUUID();
      const allStores = role === 'OWNER' || role === 'MARKETING';
      await ownerPool.query(
        `INSERT INTO staff_user (
           id, provider, subject, display_name, status, created_at, updated_at
         ) VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
        [userId, `${prefix}-${role.toLowerCase()}`, role, now],
      );
      await ownerPool.query(
        `INSERT INTO staff_membership (
           id, tenant_id, staff_user_id, role, status, all_stores,
           created_at, updated_at, revoked_at
         ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
        [staffMembershipId, tenantA, userId, role satisfies StaffRole, allStores, now],
      );
      if (!allStores) {
        const scopedStores = role === 'MANAGER' ? [storeA, storeHistorical] : [storeA];
        for (const storeId of scopedStores) {
          await ownerPool.query(
            `INSERT INTO staff_store_scope (
               id, tenant_id, staff_membership_id, store_id, created_at
             ) VALUES ($1, $2, $3, $4, $5)`,
            [randomUUID(), tenantA, staffMembershipId, storeId, now],
          );
        }
      }
    }

    await ownerPool.query(
      `UPDATE membership SET status = 'SUSPENDED', suspended_at = $1, updated_at = $1
       WHERE id = $2`,
      [new Date('2026-09-17T11:00:00.000Z'), memberA],
    );
    await ownerPool.query(
      `UPDATE store SET status = 'SUSPENDED', suspended_at = $1, updated_at = $1, version = version + 1
       WHERE id = $2`,
      [new Date('2026-09-17T11:00:00.000Z'), storeHistorical],
    );

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication();
    await Promise.all([ownerPool.end(), runtimePool.end()]);
  });

  it('allows MANAGER with loyalty.adjust and returns the exact lossless position', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: payload(),
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      activityId: activityA,
      kind: 'RETURN',
      unit: 'POINTS',
      quantity: '1',
      available: expect.stringMatching(/^\d+$/u),
      debt: '0',
    });
  });

  it('lets the OWNER find and cancel a mistaken gain in any store (FID-104)', async () => {
    const list = () =>
      server.inject({
        method: 'GET',
        url: `/v1/business/memberships/${memberA}/activities`,
        headers: headers('OWNER'),
      });
    const before = await list();
    expect(before.statusCode).toBe(200);
    const items = correctableActivityListSchema.parse(before.json()).items;
    expect(items).toHaveLength(4);
    expect(items.find((item) => item.activityId === activityOutside)).toMatchObject({
      storeName: `${prefix}-outside`,
      earnedQuantity: '7',
      remainingQuantity: '7',
    });
    const cancelled = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('OWNER'),
      payload: payload(activityOutside, { kind: 'CORRECTION', quantity: '2' }),
    });
    expect(cancelled.statusCode).toBe(201);
    expect(
      correctableActivityListSchema
        .parse((await list()).json())
        .items.find((item) => item.activityId === activityOutside),
    ).toMatchObject({ earnedQuantity: '7', remainingQuantity: '5' });
  });

  it('scopes the correctable gains to the stores, roles and tenant of the caller', async () => {
    const read = (role: (typeof roles)[number], membershipId: string) =>
      server.inject({
        method: 'GET',
        url: `/v1/business/memberships/${membershipId}/activities`,
        headers: headers(role),
      });
    const manager = correctableActivityListSchema.parse((await read('MANAGER', memberA)).json());
    expect(manager.items.map((item) => item.activityId)).not.toContain(activityOutside);
    expect(manager.items).toHaveLength(3);
    for (const role of ['CASHIER', 'MARKETING', 'ANALYST'] as const)
      expect((await read(role, memberA)).statusCode).toBe(403);
    const foreign = await read('OWNER', memberB);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toMatchObject({ code: 'MEMBERSHIP_NOT_FOUND' });
    expect((await read('OWNER', 'x')).statusCode).toBe(422);
  });

  it.each(['CASHIER', 'MARKETING', 'ANALYST'] as const)(
    'refuses %s because adjustment belongs to Owner and Manager',
    async (role) => {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/business/loyalty-adjustments',
        headers: headers(role),
        payload: payload(),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
    },
  );

  it('derives store scope from Activity and does not accept an arbitrary store body field', async () => {
    const outside = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: payload(activityOutside),
    });
    expect(outside.statusCode).toBe(403);
    expect(outside.json()).toMatchObject({ code: 'STAFF_STORE_FORBIDDEN' });

    const freeStore = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: payload(activityA, { storeId: storeA }),
    });
    expect(freeStore.statusCode).toBe(422);
    expect(freeStore.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('allows historical correction after Membership and source store suspension', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: payload(activityHistorical, { kind: 'CORRECTION', quantity: '7' }),
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      activityId: activityHistorical,
      kind: 'CORRECTION',
      quantity: '7',
    });
  });

  it('does not reveal absent or cross-tenant Activities', async () => {
    const absent = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: payload(randomUUID()),
    });
    expect(absent.statusCode).toBe(404);
    expect(absent.json()).toMatchObject({ code: 'ADJUSTMENT_ACTIVITY_NOT_FOUND' });

    const foreign = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: payload(activityB),
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toMatchObject({ code: 'ADJUSTMENT_ACTIVITY_NOT_FOUND' });
  });

  it('replays identical keys/sources and returns stable body/source conflicts', async () => {
    const key = `${prefix}:http-idempotency`;
    const body = payload(activityA, { sourceRef: `${prefix}:http-source` });
    const first = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER', key),
      payload: body,
    });
    const replay = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER', key),
      payload: body,
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());

    const keyConflict = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER', key),
      payload: { ...body, reason: 'Different body.' },
    });
    expect(keyConflict.statusCode).toBe(409);
    expect(keyConflict.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });

    const sourceConflict = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: { ...body, reason: 'Different body.' },
    });
    expect(sourceConflict.statusCode).toBe(409);
    expect(sourceConflict.json()).toMatchObject({ code: 'ADJUSTMENT_SOURCE_CONFLICT' });
  });

  it('returns the explicit hold conflict and leaves no durable adjustment before a successful retry', async () => {
    const account = await ownerPool.query<{ account_id: string }>(
      `SELECT account_id FROM ledger_entry
       WHERE tenant_id = $1 AND source_key = 'activity:' || $2::text`,
      [tenantA, activityWithHold],
    );
    const accountId = account.rows[0]!.account_id;
    const holdAt = new Date('2026-09-18T08:00:00.000Z');
    const holdGateway = new PostgresLoyaltyHoldGateway(runtimePool, () => holdAt);
    const hold = await holdGateway.create({
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:api-active-hold`,
      quantity: 4n,
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
    });
    const key = `${prefix}:active-hold-conflict`;
    const body = payload(activityWithHold, {
      sourceRef: `${prefix}:active-hold-return`,
      quantity: '7',
    });
    const before = await ownerPool.query<{
      reversals: string;
      debits: string;
      events: string;
      idempotency: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM activity_reversal WHERE activity_id = $1) AS reversals,
         (SELECT count(*)::text FROM ledger_entry
            WHERE account_id = $2 AND entry_kind = 'DEBIT') AS debits,
         (SELECT count(*)::text FROM outbox_event
            WHERE event_type = 'loyalty.adjusted'
              AND payload->>'activityId' = $1::text) AS events,
         (SELECT count(*)::text FROM idempotency_record
            WHERE tenant_id = $3 AND command_name = 'loyalty.adjust.v1'
              AND idempotency_key LIKE '%:' || $4) AS idempotency`,
      [activityWithHold, accountId, tenantA, key],
    );

    const blocked = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER', key),
      payload: body,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({
      code: 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT',
      detail: 'An active loyalty hold must be released or expire before this adjustment.',
    });
    const afterBlocked = await ownerPool.query<{
      reversals: string;
      debits: string;
      events: string;
      idempotency: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM activity_reversal WHERE activity_id = $1) AS reversals,
         (SELECT count(*)::text FROM ledger_entry
            WHERE account_id = $2 AND entry_kind = 'DEBIT') AS debits,
         (SELECT count(*)::text FROM outbox_event
            WHERE event_type = 'loyalty.adjusted'
              AND payload->>'activityId' = $1::text) AS events,
         (SELECT count(*)::text FROM idempotency_record
            WHERE tenant_id = $3 AND command_name = 'loyalty.adjust.v1'
              AND idempotency_key LIKE '%:' || $4) AS idempotency`,
      [activityWithHold, accountId, tenantA, key],
    );
    expect(afterBlocked.rows[0]).toEqual(before.rows[0]);
    expect(afterBlocked.rows[0]).toMatchObject({
      reversals: '0',
      events: '0',
      idempotency: '0',
    });

    await holdGateway.release(tenantA, hold.id);
    const retried = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER', key),
      payload: body,
    });
    expect(retried.statusCode).toBe(201);
    expect(retried.json()).toMatchObject({
      activityId: activityWithHold,
      kind: 'RETURN',
      quantity: '7',
    });
  });

  it.each([
    {},
    { quantity: '0' },
    { quantity: '-1' },
    { quantity: '9223372036854775808' },
    { reason: '' },
    { reason: ' reason ' },
    { reason: 'line\nbreak' },
    { reason: 'x'.repeat(501) },
  ])('rejects invalid body variant %#', async (override) => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/loyalty-adjustments',
      headers: headers('MANAGER'),
      payload: Object.keys(override).length === 0 ? {} : payload(activityA, override),
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
