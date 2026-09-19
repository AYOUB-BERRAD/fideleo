import { randomUUID } from 'node:crypto';
import { withTenantTransaction } from '@fideleo/database';
import type { Customer, StaffRole } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { CustomerSessions } from './customer-sessions';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid34-api-${randomUUID().slice(0, 8)}`;
const at = new Date('2026-09-19T12:00:00.000Z');
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('reward catalogue API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const sessions = new FakeSessionAuthenticator();
  const tenantId = randomUUID();
  const programId = randomUUID();
  const programVersionId = randomUUID();
  const storeInScope = randomUUID();
  const storeOutsideScope = randomUUID();
  const customerId = randomUUID();
  const membershipId = randomUUID();
  const accountId = randomUUID();
  const customer: Customer = {
    id: customerId,
    provider: 'workos',
    subject: `${prefix}-customer`,
    verifiedEmail: `${prefix}@example.test`,
    emailVerifiedAt: at,
    status: 'ACTIVE',
    createdAt: at,
    updatedAt: at,
    closedAt: null,
  };
  const customerSessions: CustomerSessions = {
    current: async () => customer,
    exchangeCode: async () => {
      throw new Error('not used');
    },
    refresh: async () => {
      throw new Error('not used');
    },
    recover: async () => undefined,
    eraseIdentity: async () => undefined,
  };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let managerMembershipId: string;

  function staffHeaders(token: string, key = randomUUID()) {
    return {
      authorization: `Bearer ${token}`,
      'x-tenant-id': tenantId,
      'idempotency-key': key,
    };
  }

  const payload = {
    programId,
    name: 'Café offert',
    unit: 'POINTS',
    description: 'Un café de la carte.',
    costUnits: '10',
    conditions: { kind: 'ALWAYS' },
  } as const;

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    for (const [token, role, allStores] of [
      ['owner-token', 'OWNER', true],
      ['manager-token', 'MANAGER', false],
      ['marketing-token', 'MARKETING', true],
    ] as const) {
      const subject = `${prefix}-${role.toLowerCase()}`;
      sessions.register(token, subject, role);
      const userId = randomUUID();
      const staffMembershipId = randomUUID();
      await ownerPool.query(
        `INSERT INTO staff_user(id, provider, subject, display_name, status, created_at, updated_at)
         VALUES($1,'workos',$2,$3,'ACTIVE',$4,$4)`,
        [userId, subject, role, at],
      );
      if (role === 'OWNER') {
        await ownerPool.query(
          `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
           VALUES($1,$2,$3,'ACTIVE','fr-FR',$4,$5,$5,NULL)`,
          [tenantId, 'FID-34 API', prefix, { primaryColor: '#123ABC' }, at],
        );
      }
      await ownerPool.query(
        `INSERT INTO staff_membership(
          id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at,revoked_at
        ) VALUES($1,$2,$3,$4,'ACTIVE',$5,$6,$6,NULL)`,
        [staffMembershipId, tenantId, userId, role satisfies StaffRole, allStores, at],
      );
    }
    sessions.register('customer-token', customer.subject, 'Customer', 'customer');
    await ownerPool.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Programme','ACTIVE',$3,$3)`,
      [programId, tenantId, at],
    );
    await ownerPool.query(
      `INSERT INTO program_version(
        id,tenant_id,program_id,version,mode,status,timezone,effective_from,
        expires_after_days,created_at,updated_at,published_at,retired_at
      ) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [programVersionId, tenantId, programId, at],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule(
        id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at
      ) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, programVersionId, { type: 'FIXED_POINTS', units: 1 }, at],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        programVersionId,
        at,
      ]),
    );
    for (const [id, code] of [
      [storeInScope, 'inside'],
      [storeOutsideScope, 'outside'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO store(
          id,tenant_id,name,code,timezone,status,google_review_url,hours,
          brand_config,version,created_at,updated_at,suspended_at
        ) VALUES($1,$2,$3,$4,'UTC','ACTIVE',NULL,$5,NULL,1,$6,$6,NULL)`,
        [id, tenantId, code, `${prefix}-${code}`, hours, at],
      );
    }
    const manager = await ownerPool.query<{ id: string }>(
      `SELECT membership.id FROM staff_membership membership JOIN staff_user staff
       ON staff.id=membership.staff_user_id WHERE staff.subject=$1`,
      [`${prefix}-manager`],
    );
    managerMembershipId = manager.rows[0]!.id;
    await ownerPool.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, managerMembershipId, storeInScope, at],
    );
    await ownerPool.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
       VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, customer.subject, customer.verifiedEmail, at],
    );
    await ownerPool.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, at],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_account(id,tenant_id,membership_id,program_id,unit,balance,version,created_at,updated_at)
       VALUES($1,$2,$3,$4,'POINTS',100,1,$5,$5)`,
      [accountId, tenantId, membershipId, programId, at],
    );

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions,
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication();
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('creates idempotently with lossless costs and rejects invalid input', async () => {
    const key = randomUUID();
    const first = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('owner-token', key),
      payload,
    });
    const replay = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('owner-token', key),
      payload,
    });
    expect(first.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    expect(first.json()).toMatchObject({
      name: payload.name,
      versions: [{ costUnits: '10', status: 'DRAFT' }],
    });
    const createdId = first.json<{ id: string }>().id;
    const effects = await ownerPool.query<{ rewards: string; events: string }>(
      `SELECT
         (SELECT count(*)::text FROM reward WHERE tenant_id=$1 AND id=$2) AS rewards,
         (SELECT count(*)::text FROM outbox_event
           WHERE tenant_id=$1 AND aggregate_type='reward' AND aggregate_id=$2
             AND event_type='reward.changed') AS events`,
      [tenantId, createdId],
    );
    expect(effects.rows[0]).toEqual({ rewards: '1', events: '1' });
    const invalid = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('owner-token'),
      payload: { ...payload, costUnits: '-1' },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('filters stock responses to the current Manager scope, including idempotent replays', async () => {
    const customerDenied = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('customer-token'),
      payload,
    });
    expect(customerDenied.statusCode).toBe(401);
    const denied = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('marketing-token'),
      payload,
    });
    expect(denied.statusCode).toBe(403);
    const created = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('owner-token'),
      payload: { ...payload, name: 'Scoped reward' },
    });
    const rewardId = created.json<{ id: string }>().id;
    const stockPayload = { mode: 'BOUNDED', remainingQuantity: '5' };

    const outsideAsOwner = await server.inject({
      method: 'PUT',
      url: `/v1/business/rewards/${rewardId}/stores/${storeOutsideScope}/stock`,
      headers: { ...staffHeaders('owner-token'), 'if-match': '"stock-0"' },
      payload: { mode: 'BOUNDED', remainingQuantity: '7' },
    });
    expect(outsideAsOwner.statusCode).toBe(200);

    const outside = await server.inject({
      method: 'PUT',
      url: `/v1/business/rewards/${rewardId}/stores/${storeOutsideScope}/stock`,
      headers: { ...staffHeaders('manager-token'), 'if-match': '"stock-0"' },
      payload: stockPayload,
    });
    expect(outside.statusCode).toBe(403);

    const managerOptions = await server.inject({
      method: 'GET',
      url: '/v1/business/rewards/options',
      headers: staffHeaders('manager-token'),
    });
    expect(managerOptions.statusCode).toBe(200);
    expect(managerOptions.json<{ stores: Array<{ id: string }> }>().stores).toEqual([
      expect.objectContaining({ id: storeInScope }),
    ]);

    const ownerOptions = await server.inject({
      method: 'GET',
      url: '/v1/business/rewards/options',
      headers: staffHeaders('owner-token'),
    });
    expect(
      ownerOptions
        .json<{ stores: Array<{ id: string }> }>()
        .stores.map(({ id }) => id)
        .sort(),
    ).toEqual([storeInScope, storeOutsideScope].sort());

    const insideKey = randomUUID();
    const inside = await server.inject({
      method: 'PUT',
      url: `/v1/business/rewards/${rewardId}/stores/${storeInScope}/stock`,
      headers: { ...staffHeaders('manager-token', insideKey), 'if-match': '"stock-0"' },
      payload: stockPayload,
    });
    expect(inside.statusCode).toBe(200);
    expect(inside.json<{ stocks: Array<{ storeId: string }> }>().stocks).toEqual([
      expect.objectContaining({ storeId: storeInScope }),
    ]);

    const replay = await server.inject({
      method: 'PUT',
      url: `/v1/business/rewards/${rewardId}/stores/${storeInScope}/stock`,
      headers: { ...staffHeaders('manager-token', insideKey), 'if-match': '"stock-0"' },
      payload: stockPayload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{ stocks: Array<{ storeId: string }> }>().stocks).toEqual([
      expect.objectContaining({ storeId: storeInScope }),
    ]);

    const ownerRead = await server.inject({
      method: 'GET',
      url: `/v1/business/rewards/${rewardId}`,
      headers: staffHeaders('owner-token'),
    });
    expect(ownerRead.statusCode).toBe(200);
    expect(
      ownerRead
        .json<{ stocks: Array<{ storeId: string }> }>()
        .stocks.map(({ storeId }) => storeId)
        .sort(),
    ).toEqual([storeInScope, storeOutsideScope].sort());

    const scopeId = randomUUID();
    await ownerPool.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [scopeId, tenantId, managerMembershipId, storeOutsideScope, at],
    );
    const beforeReductionKey = randomUUID();
    const beforeReduction = await server.inject({
      method: 'PUT',
      url: `/v1/business/rewards/${rewardId}/stores/${storeInScope}/stock`,
      headers: { ...staffHeaders('manager-token', beforeReductionKey), 'if-match': '"stock-1"' },
      payload: { mode: 'BOUNDED', remainingQuantity: '6' },
    });
    expect(beforeReduction.statusCode).toBe(200);
    expect(
      beforeReduction
        .json<{ stocks: Array<{ storeId: string }> }>()
        .stocks.map(({ storeId }) => storeId)
        .sort(),
    ).toEqual([storeInScope, storeOutsideScope].sort());

    await ownerPool.query('DELETE FROM staff_store_scope WHERE id=$1', [scopeId]);
    const replayAfterReduction = await server.inject({
      method: 'PUT',
      url: `/v1/business/rewards/${rewardId}/stores/${storeInScope}/stock`,
      headers: { ...staffHeaders('manager-token', beforeReductionKey), 'if-match': '"stock-1"' },
      payload: { mode: 'BOUNDED', remainingQuantity: '6' },
    });
    expect(replayAfterReduction.statusCode).toBe(200);
    expect(replayAfterReduction.json<{ stocks: Array<{ storeId: string }> }>().stocks).toEqual([
      expect.objectContaining({ storeId: storeInScope }),
    ]);
  });

  it('hides DRAFTs from Customer then exposes the published read-only C08 projection', async () => {
    const created = await server.inject({
      method: 'POST',
      url: '/v1/business/rewards',
      headers: staffHeaders('owner-token'),
      payload: { ...payload, name: 'Customer reward' },
    });
    const reward = created.json<{ id: string; versions: Array<{ id: string }> }>();
    const before = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/rewards`,
      headers: { authorization: 'Bearer customer-token' },
    });
    expect(
      before
        .json<{ items: Array<{ rewardId: string }> }>()
        .items.some(({ rewardId }) => rewardId === reward.id),
    ).toBe(false);
    const published = await server.inject({
      method: 'POST',
      url: `/v1/business/rewards/${reward.id}/versions/${reward.versions[0]!.id}/publication`,
      headers: { ...staffHeaders('owner-token'), 'if-match': '"published-0"' },
    });
    expect(published.statusCode).toBe(201);
    const after = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/rewards`,
      headers: { authorization: 'Bearer customer-token' },
    });
    expect(after.statusCode).toBe(200);
    expect(
      after
        .json<{ items: Array<{ rewardId: string; insufficientUnits: boolean }> }>()
        .items.find(({ rewardId }) => rewardId === reward.id),
    ).toMatchObject({ insufficientUnits: false });
  });
});
