import { randomUUID } from 'node:crypto';
import { IssueCustomerQrToken } from '@fideleo/application';
import { PostgresCustomerQrRepository } from '@fideleo/database';
import type { Customer, StaffRole } from '@fideleo/domain';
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
const prefix = `fid29-api-${randomUUID().slice(0, 8)}`;
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('Activity earnings API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const sessions = new FakeSessionAuthenticator();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeOther = randomUUID();
  const storeSuspended = randomUUID();
  const memberActive = randomUUID();
  const memberSuspended = randomUUID();
  const memberClosed = randomUUID();
  const memberB = randomUUID();
  const programId = randomUUID();
  const versionId = randomUUID();
  const tokens = ['OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST'] as const;
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let activeCustomer!: Customer;

  function headers(role: (typeof tokens)[number], key = randomUUID()) {
    return {
      authorization: `Bearer ${role.toLowerCase()}-token`,
      'x-tenant-id': tenantA,
      'idempotency-key': key,
    };
  }

  // Chaque passage est à plus de 10 minutes du précédent et date de moins de 24 heures (ADR-023 §7).
  let visitTime = Date.now() - 20 * 60 * 60_000;
  function nextVisitTime(): string {
    visitTime += 11 * 60_000;
    return new Date(visitTime).toISOString();
  }

  function staffPayload(overrides: Record<string, unknown> = {}) {
    return {
      source: 'STAFF',
      kind: 'VISIT',
      sourceRef: `${prefix}:${randomUUID()}`,
      membershipId: memberActive,
      storeId: storeA,
      occurredAt: nextVisitTime(),
      ...overrides,
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const now = new Date('2026-09-16T00:00:00.000Z');
    for (const token of tokens) {
      sessions.register(`${token.toLowerCase()}-token`, `${prefix}-${token.toLowerCase()}`, token);
    }
    sessions.register('customer-token', `${prefix}-customer-bearer`, 'Customer', 'customer');

    for (const [tenantId, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [
          tenantId,
          `Activity tenant ${suffix}`,
          `${prefix}-${suffix}`,
          { primaryColor: '#123ABC' },
          now,
        ],
      );
    }
    for (const [id, tenantId, code, status] of [
      [storeA, tenantA, 'primary', 'ACTIVE'],
      [storeOther, tenantA, 'other', 'ACTIVE'],
      [storeSuspended, tenantA, 'suspended', 'SUSPENDED'],
    ]) {
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, google_review_url, hours,
           brand_config, version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, $4, 'UTC', $5, NULL, $6, NULL, 1, $7, $7, $8)`,
        [
          id,
          tenantId,
          code,
          `${prefix}-${code}`,
          status,
          hours,
          now,
          status === 'SUSPENDED' ? now : null,
        ],
      );
    }

    for (const [membershipId, tenantId, status] of [
      [memberActive, tenantA, 'ACTIVE'],
      [memberSuspended, tenantA, 'SUSPENDED'],
      [memberClosed, tenantA, 'CLOSED'],
      [memberB, tenantB, 'ACTIVE'],
    ]) {
      const customerId = randomUUID();
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at, status,
           created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${prefix}-${customerId}`, `${customerId}@example.test`, now],
      );
      if (membershipId === memberActive) {
        activeCustomer = {
          id: customerId,
          provider: 'workos',
          subject: `${prefix}-${customerId}`,
          verifiedEmail: `${customerId}@example.test`,
          emailVerifiedAt: now,
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
          closedAt: null,
        };
      }
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, NULL)`,
        [
          membershipId,
          tenantId,
          customerId,
          status,
          now,
          status === 'SUSPENDED' ? now : null,
          status === 'CLOSED' ? now : null,
        ],
      );
    }

    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, 'Activity points', 'ACTIVE', $3, $3)`,
      [programId, tenantA, now],
    );
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, 'POINTS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
      [versionId, tenantA, programId, now],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [randomUUID(), tenantA, versionId, { type: 'FIXED_POINTS', units: 5 }, now],
    );
    await runtimePool.query('BEGIN');
    try {
      await runtimePool.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await runtimePool.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        tenantA,
        programId,
        versionId,
        now,
      ]);
      await runtimePool.query('COMMIT');
    } catch (error) {
      await runtimePool.query('ROLLBACK');
      throw error;
    }

    for (const role of tokens) {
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
        await ownerPool.query(
          `INSERT INTO staff_store_scope (
             id, tenant_id, staff_membership_id, store_id, created_at
           ) VALUES ($1, $2, $3, $4, $5)`,
          [randomUUID(), tenantA, staffMembershipId, storeA, now],
        );
      }
    }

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

  it.each(['OWNER', 'MANAGER', 'CASHIER'] as const)(
    '%s can earn with loyalty.earn',
    async (role) => {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: headers(role),
        payload: staffPayload(),
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        status: 'ACCEPTED',
        programVersionId: versionId,
        programVersion: 1,
        unit: 'POINTS',
        earnedQuantity: '5',
      });
    },
  );

  it.each(['MARKETING', 'ANALYST'] as const)('%s is refused without loyalty.earn', async (role) => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers(role),
      payload: staffPayload(),
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
  });

  it('enforces store scope, store status, Membership status and cross-tenant isolation', async () => {
    const outsideScope = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('CASHIER'),
      payload: staffPayload({ storeId: storeOther }),
    });
    expect(outsideScope.statusCode).toBe(403);
    expect(outsideScope.json()).toMatchObject({ code: 'STAFF_STORE_FORBIDDEN' });

    const suspendedStore = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('OWNER'),
      payload: staffPayload({ storeId: storeSuspended }),
    });
    expect(suspendedStore.statusCode).toBe(409);
    expect(suspendedStore.json()).toMatchObject({ code: 'STORE_NOT_OPERATIONAL' });

    for (const membershipId of [memberSuspended, memberClosed]) {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: headers('OWNER'),
        payload: staffPayload({ membershipId }),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ code: 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE' });
    }

    const foreignMembership = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('OWNER'),
      payload: staffPayload({ membershipId: memberB }),
    });
    expect(foreignMembership.statusCode).toBe(409);
    expect(foreignMembership.json()).toMatchObject({ code: 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE' });

    const foreignTenant = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: { ...headers('OWNER'), 'x-tenant-id': tenantB },
      payload: staffPayload({ membershipId: memberB }),
    });
    expect(foreignTenant.statusCode).toBe(403);
  });

  it('requires Idempotency-Key and replays an identical source without another credit', async () => {
    const payload = staffPayload({ sourceRef: `${prefix}:api-replay` });
    const missing = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: { authorization: 'Bearer owner-token', 'x-tenant-id': tenantA },
      payload,
    });
    expect(missing.statusCode).toBe(422);

    const first = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('OWNER'),
      payload,
    });
    const second = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('OWNER'),
      payload,
    });
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
  });

  it('refuses a second visit of the same Membership within 10 minutes (FID-103)', async () => {
    const send = (occurredAt: string) =>
      server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: headers('CASHIER'),
        payload: staffPayload({ occurredAt }),
      });
    const first = nextVisitTime();
    expect((await send(first)).statusCode).toBe(201);
    const repeated = await send(new Date(Date.parse(first) + 5 * 60_000).toISOString());
    expect(repeated.statusCode).toBe(409);
    expect(repeated.json()).toMatchObject({ code: 'ACTIVITY_VISIT_TOO_SOON' });
  });

  it('replays a lost Staff visit response when operation key and occurredAt stay unchanged', async () => {
    const operationKey = randomUUID();
    const occurredAt = nextVisitTime();
    const sourceRef = `staff-operation:${operationKey}`;
    const payload = staffPayload({ sourceRef, occurredAt });
    const request = () =>
      server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: headers('CASHIER', operationKey),
        payload,
      });

    const committed = await request();
    expect(committed.statusCode, committed.body).toBe(201);

    // The first response is deliberately treated as lost. The browser retries the same intent.
    const replay = await request();
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(committed.json());
    expect(replay.json()).not.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });

    const counts = await ownerPool.query<{ activities: string; credits: string }>(
      `SELECT
       count(DISTINCT activity.id)::text activities,
       count(DISTINCT entry.id)::text credits
       FROM activity
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id=activity.tenant_id
        AND entry.source_key='activity:' || activity.id::text
       WHERE activity.tenant_id=$1 AND activity.source='STAFF' AND activity.source_ref=$2`,
      [tenantA, sourceRef],
    );
    expect(counts.rows).toEqual([{ activities: '1', credits: '1' }]);
  });

  it('turns a real concurrent double submit into one Activity and one ledger CREDIT', async () => {
    const key = randomUUID();
    const sourceRef = `${prefix}:fid40-double-click`;
    const payload = staffPayload({ sourceRef });
    const responses = await Promise.all(
      Array.from({ length: 2 }, () =>
        server.inject({
          method: 'POST',
          url: '/v1/business/activities',
          headers: headers('CASHIER', key),
          payload,
        }),
      ),
    );
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([201, 201]);
    expect(responses[1]!.json()).toEqual(responses[0]!.json());
    const counts = await ownerPool.query<{ activities: string; credits: string }>(
      `SELECT
       count(DISTINCT activity.id)::text activities,
       count(DISTINCT entry.id)::text credits
       FROM activity
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id=activity.tenant_id
        AND entry.source_key='activity:' || activity.id::text
       WHERE activity.tenant_id=$1 AND activity.source='STAFF' AND activity.source_ref=$2`,
      [tenantA, sourceRef],
    );
    expect(counts.rows).toEqual([{ activities: '1', credits: '1' }]);
  });

  it('integrates a real Customer QR resolution with one guided Staff visit and CREDIT', async () => {
    const issued = await new IssueCustomerQrToken({
      repository: new PostgresCustomerQrRepository(runtimePool),
      newId: randomUUID,
      now: () => new Date(),
    }).execute(activeCustomer);
    const resolved = await server.inject({
      method: 'POST',
      url: '/v1/business/qr-resolutions',
      headers: { authorization: 'Bearer cashier-token' },
      payload: { token: issued.token, tenantId: tenantA, storeId: storeA },
    });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json()).toMatchObject({
      status: 'MEMBERSHIP_FOUND',
      membershipId: memberActive,
      membershipStatus: 'ACTIVE',
    });

    const key = randomUUID();
    const sourceRef = `${prefix}:fid40-integrated-visit`;
    const activity = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('CASHIER', key),
      payload: staffPayload({
        membershipId: resolved.json<{ membershipId: string }>().membershipId,
        sourceRef,
      }),
    });
    expect(activity.statusCode, activity.body).toBe(201);
    expect(activity.json()).toMatchObject({ status: 'ACCEPTED', earnedQuantity: '5' });
    const counts = await ownerPool.query<{ activities: string; credits: string }>(
      `SELECT count(DISTINCT activity.id)::text activities,
              count(DISTINCT entry.id)::text credits
       FROM activity
       JOIN ledger_entry entry
         ON entry.tenant_id=activity.tenant_id
        AND entry.source_key='activity:' || activity.id::text
       WHERE activity.tenant_id=$1 AND activity.source_ref=$2`,
      [tenantA, sourceRef],
    );
    expect(counts.rows).toEqual([{ activities: '1', credits: '1' }]);
  });

  it('validates POS money as positive lossless bigint plus recognized ISO-4217 currency', async () => {
    const valid = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: headers('OWNER'),
      payload: {
        ...staffPayload(),
        source: 'POS',
        kind: 'PURCHASE',
        observedMinor: '9007199254740993',
        currency: 'mru',
      },
    });
    expect(valid.statusCode).toBe(201);

    for (const invalid of [
      { observedMinor: '0', currency: 'EUR' },
      { observedMinor: '-1', currency: 'EUR' },
      { observedMinor: '1.5', currency: 'EUR' },
      { observedMinor: '9223372036854775808', currency: 'EUR' },
      { observedMinor: '1', currency: undefined },
      { observedMinor: '1', currency: 'EU' },
      { observedMinor: '1', currency: 'ZZZ' },
      { observedMinor: 1.5, currency: 'EUR' },
    ]) {
      const payload = {
        ...staffPayload(),
        source: 'POS',
        kind: 'PURCHASE',
        ...invalid,
      };
      if (invalid.currency === undefined) delete payload.currency;
      const response = await server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: headers('OWNER'),
        payload,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
  });

  it('announces the reward reached by the visit, without a second reading (FID-99)', async () => {
    const now = new Date('2026-09-16T00:00:00.000Z');
    const rewardId = randomUUID();
    const rewardVersionId = randomUUID();
    const visit = () =>
      server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: headers('CASHIER'),
        payload: staffPayload(),
      });
    expect((await visit()).json()).not.toHaveProperty('rewardReady');
    await ownerPool.query(
      `INSERT INTO reward (id, tenant_id, program_id, name, status, revision, created_at,
         updated_at, archived_at)
       VALUES ($1, $2, $3, 'Café offert', 'ACTIVE', 1, $4, $4, NULL)`,
      [rewardId, tenantA, programId, now],
    );
    await ownerPool.query(
      `INSERT INTO reward_version (id, tenant_id, reward_id, version, unit, status, description,
         cost_units, conditions, revision, valid_from, valid_to, created_at, updated_at,
         published_at, retired_at)
       VALUES ($1, $2, $3, 1, 'POINTS', 'DRAFT', 'Un café', 5, $4, 1, $5, NULL, $5, $5, NULL, NULL)`,
      [rewardVersionId, tenantA, rewardId, { kind: 'ALWAYS' }, now],
    );
    await ownerPool.query(
      `UPDATE reward_version SET status = 'PUBLISHED', published_at = $2, updated_at = $2
       WHERE id = $1`,
      [rewardVersionId, now],
    );
    const response = await visit();
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({ rewardReady: { name: 'Café offert', costUnits: '5' } });
  });

  it('refuses Customer bearer on the Business route', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/activities',
      headers: {
        authorization: 'Bearer customer-token',
        'x-tenant-id': tenantA,
        'idempotency-key': randomUUID(),
      },
      payload: staffPayload(),
    });
    expect(response.statusCode).toBe(401);
  });
});
