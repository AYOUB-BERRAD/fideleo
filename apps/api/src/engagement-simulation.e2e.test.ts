import { randomUUID } from 'node:crypto';
import { PostgresEngagementSimulationSource } from '@fideleo/database';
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
const prefix = `fid45-api-${randomUUID().slice(0, 8)}`;
const trackedTables = [
  'activity',
  'activity_reversal',
  'ledger_entry',
  'point_lot',
  'ledger_allocation',
  'loyalty_hold',
  'loyalty_hold_allocation',
  'reward_grant',
  'reward_grant_revocation',
  'tier_assignment',
  'tier_reevaluation_state',
  'challenge_progress',
  'challenge_contribution',
  'streak_period',
  'streak_contribution',
  'streak_completion',
  'streak_late_review',
  'streak_period_transition',
  'audit_event',
  'outbox_event',
  'idempotency_record',
] as const;

describe('FID-45 engagement dry-run API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const ownerHeaders = { authorization: 'Bearer owner-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantId = '';
  let otherTenantId = '';
  let storeId = '';
  let membershipId = '';
  let programId = '';
  let publishedVersionId = '';
  let draftVersionId = '';
  let challengeId = '';
  let streakId = '';

  const businessHeaders = () => ({ ...ownerHeaders, 'x-tenant-id': tenantId });

  async function counts() {
    const result: Record<string, string> = {};
    for (const table of trackedTables) {
      const count = await ownerPool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM ${table} WHERE tenant_id = $1`,
        [tenantId],
      );
      result[table] = count.rows[0]!.count;
    }
    return result;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-token', `${prefix}-owner`, 'FID-45 Owner');
    sessions.register('analyst-token', `${prefix}-analyst`, 'FID-45 Analyst');
    sessions.register('customer-token', `${prefix}-customer-session`, 'Customer', 'customer');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();

    const createTenant = async (suffix: string) => {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/tenants',
        headers: ownerHeaders,
        payload: {
          name: `FID-45 ${suffix}`,
          slug: `${prefix}-${suffix}`,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#176B4D' },
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ id: string }>().id;
    };
    tenantId = await createTenant('primary');
    otherTenantId = await createTenant('other');

    const store = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/stores`,
      headers: ownerHeaders,
      payload: {
        name: 'Centre',
        code: 'centre',
        timezone: 'Europe/Paris',
        hours: {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
      },
    });
    expect(store.statusCode, store.body).toBe(201);
    storeId = store.json<{ id: string }>().id;

    const program = await server.inject({
      method: 'POST',
      url: '/v1/business/programs',
      headers: businessHeaders(),
      payload: { name: 'Engagement principal' },
    });
    expect(program.statusCode, program.body).toBe(201);
    programId = program.json<{ id: string }>().id;

    const createVersion = async (effectiveFrom: string) => {
      const result = await server.inject({
        method: 'POST',
        url: `/v1/business/programs/${programId}/versions`,
        headers: businessHeaders(),
        payload: {
          mode: 'POINTS',
          timezone: 'Europe/Paris',
          effectiveFrom,
          expirationPolicy: { kind: 'NEVER' },
        },
      });
      expect(result.statusCode, result.body).toBe(201);
      const id = result.json<{ id: string }>().id;
      const rules = await server.inject({
        method: 'PUT',
        url: `/v1/business/programs/${programId}/versions/${id}/rules`,
        headers: businessHeaders(),
        payload: {
          rules: [
            {
              priority: 1,
              trigger: 'QUALIFYING_ACTIVITY',
              config: { type: 'FIXED_POINTS', units: 5 },
            },
          ],
        },
      });
      expect(rules.statusCode, rules.body).toBe(200);
      return id;
    };

    publishedVersionId = await createVersion('2026-01-01T00:00:00.000Z');
    const publishedPreview = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${publishedVersionId}/preview`,
      headers: businessHeaders(),
    });
    const published = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${publishedVersionId}/publication`,
      headers: {
        ...businessHeaders(),
        'if-match': '"published-0"',
        'if-draft-match': publishedPreview.headers.etag!,
      },
    });
    expect(published.statusCode, published.body).toBe(200);
    draftVersionId = await createVersion('2026-10-01T00:00:00.000Z');

    const tiers = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/tiers`,
      headers: businessHeaders(),
      payload: {
        tiers: [
          { rank: 1, name: 'Bronze', threshold: '0', windowDays: 365, benefits: [] },
          { rank: 2, name: 'Or', threshold: '100', windowDays: 365, benefits: [] },
        ],
      },
    });
    expect(tiers.statusCode, tiers.body).toBe(200);

    const challenges = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/challenges`,
      headers: businessHeaders(),
      payload: {
        challenges: [
          {
            name: 'Deux visites',
            metric: 'ACTIVITY_COUNT',
            target: '2',
            startsAt: '2026-10-01T00:00:00.000Z',
            endsAt: '2026-11-01T00:00:00.000Z',
            bonusUnits: '10',
            rewardVersionId: null,
            rewardExpiresAfterDays: null,
          },
        ],
      },
    });
    expect(challenges.statusCode, challenges.body).toBe(200);
    challengeId = challenges.json<{ items: Array<{ id: string }> }>().items[0]!.id;

    const streaks = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/streaks`,
      headers: businessHeaders(),
      payload: {
        rules: [
          {
            name: 'Trois semaines',
            period: 'WEEKLY',
            timezone: 'Europe/Paris',
            targetPeriods: 3,
            bonusUnits: '20',
          },
        ],
      },
    });
    expect(streaks.statusCode, streaks.body).toBe(200);
    streakId = streaks.json<{ items: Array<{ id: string }> }>().items[0]!.id;

    const customerId = randomUUID();
    membershipId = randomUUID();
    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, now(), 'ACTIVE', now(), now(), NULL)`,
      [customerId, `${prefix}-activity-customer`, `${prefix}@example.test`],
    );
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', now(), now(), NULL, NULL, NULL)`,
      [membershipId, tenantId, customerId],
    );

    const analystUserId = randomUUID();
    await ownerPool.query(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, 'workos', $2, 'FID-45 Analyst', 'ACTIVE', now(), now())`,
      [analystUserId, `${prefix}-analyst`],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, 'ANALYST', 'ACTIVE', false, now(), now(), NULL)`,
      [randomUUID(), tenantId, analystUserId],
    );
  });

  afterAll(async () => {
    await closeApplication();
    await ownerPool.end();
  });

  const simulationPayload = () => ({
    tier: { qualifyingUnits: '75' },
    challenge: {
      challengeDefinitionId: challengeId,
      occurredAt: '2026-10-15T12:00:00.000Z',
      activityCount: '2',
      earnedUnits: '50',
    },
    streak: {
      streakRuleId: streakId,
      periods: [
        { periodStartLocal: '2026-10-19', success: true },
        { periodStartLocal: '2026-10-26', success: true },
        { periodStartLocal: '2026-11-02', success: true },
      ],
    },
  });

  async function simulate(headers = businessHeaders(), versionId = draftVersionId) {
    return server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/engagement-simulation`,
      headers,
      payload: simulationPayload(),
    });
  }

  it('is deterministic and leaves every transactional table byte-for-byte count-equivalent', async () => {
    const before = await counts();
    const first = await simulate();
    const second = await simulate();
    expect(first.statusCode, first.body).toBe(200);
    expect(second.statusCode, second.body).toBe(200);
    expect(first.headers.etag).toMatch(/^"draft-\d+"$/u);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(first.json()).toEqual(second.json());
    expect(first.json()).toMatchObject({
      tier: { current: { name: 'Bronze' }, next: { name: 'Or' }, unitsToNext: '25' },
      challenge: { state: 'ACTIVE', progress: '2', completed: true, wouldGrantBonus: true },
      streak: {
        period: 'WEEKLY',
        consecutiveSuccesses: 3,
        targetReached: true,
        wouldGrantBonus: true,
      },
    });
    expect(await counts()).toEqual(before);
  });

  it('binds both previews to the same revision and advances it after an engagement save', async () => {
    const simulationBefore = await simulate();
    const programBefore = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/preview`,
      headers: businessHeaders(),
    });
    expect(programBefore.headers.etag).toBe(simulationBefore.headers.etag);

    const saved = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/tiers`,
      headers: businessHeaders(),
      payload: {
        tiers: [
          { rank: 1, name: 'Bronze', threshold: '0', windowDays: 365, benefits: [] },
          { rank: 2, name: 'Or', threshold: '100', windowDays: 365, benefits: [] },
        ],
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);

    const simulationAfter = await simulate();
    const programAfter = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/preview`,
      headers: businessHeaders(),
    });
    expect(simulationAfter.headers.etag).not.toBe(simulationBefore.headers.etag);
    expect(programAfter.headers.etag).toBe(simulationAfter.headers.etag);
  });

  it('stays read-only and deterministic while a real Activity commits concurrently', async () => {
    const expected = await simulate();
    const [simulation, activity] = await Promise.all([
      simulate(),
      server.inject({
        method: 'POST',
        url: '/v1/business/activities',
        headers: {
          ...businessHeaders(),
          'idempotency-key': `${prefix}-concurrent-activity`,
        },
        payload: {
          source: 'STAFF',
          kind: 'VISIT',
          sourceRef: `${prefix}:concurrent`,
          membershipId,
          storeId,
          occurredAt: new Date().toISOString(),
        },
      }),
    ]);
    expect(activity.statusCode, activity.body).toBe(201);
    expect(simulation.statusCode, simulation.body).toBe(200);
    expect(simulation.json()).toEqual(expected.json());
  });

  it('rejects immutable versions, cross-tenant scope, Customer bearer and insufficient permission', async () => {
    const immutable = await simulate(businessHeaders(), publishedVersionId);
    expect(immutable.statusCode).toBe(409);
    expect(immutable.json()).toMatchObject({ code: 'ENGAGEMENT_SIMULATION_NOT_DRAFT' });

    const crossTenant = await simulate(
      { ...ownerHeaders, 'x-tenant-id': otherTenantId },
      draftVersionId,
    );
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.json()).toMatchObject({ code: 'PROGRAM_VERSION_NOT_FOUND' });

    const customer = await simulate({
      authorization: 'Bearer customer-token',
      'x-tenant-id': tenantId,
    });
    expect(customer.statusCode).toBe(401);

    const analyst = await simulate({
      authorization: 'Bearer analyst-token',
      'x-tenant-id': tenantId,
    });
    expect(analyst.statusCode).toBe(403);
    expect(analyst.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
  });

  it('rejects empty, invalid and cross-version hypotheses', async () => {
    const empty = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/engagement-simulation`,
      headers: businessHeaders(),
      payload: {},
    });
    expect(empty.statusCode).toBe(422);
    expect(empty.json()).toMatchObject({ code: 'ENGAGEMENT_SIMULATION_INVALID' });

    const foreignDefinition = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${draftVersionId}/engagement-simulation`,
      headers: businessHeaders(),
      payload: {
        challenge: {
          ...simulationPayload().challenge,
          challengeDefinitionId: randomUUID(),
        },
      },
    });
    expect(foreignDefinition.statusCode).toBe(422);
    expect(foreignDefinition.json()).toMatchObject({ code: 'ENGAGEMENT_SIMULATION_INVALID' });
  });

  it('holds publication behind the atomic DRAFT snapshot until calculation completes', async () => {
    const isolatedHeaders = { ...ownerHeaders, 'x-tenant-id': otherTenantId };
    const program = await server.inject({
      method: 'POST',
      url: '/v1/business/programs',
      headers: isolatedHeaders,
      payload: { name: 'Atomic simulation lock' },
    });
    expect(program.statusCode, program.body).toBe(201);
    const isolatedProgramId = program.json<{ id: string }>().id;
    const version = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${isolatedProgramId}/versions`,
      headers: isolatedHeaders,
      payload: {
        mode: 'POINTS',
        timezone: 'Europe/Paris',
        effectiveFrom: '2026-12-01T00:00:00.000Z',
        expirationPolicy: { kind: 'NEVER' },
      },
    });
    expect(version.statusCode, version.body).toBe(201);
    const isolatedVersionId = version.json<{ id: string }>().id;
    const rules = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${isolatedProgramId}/versions/${isolatedVersionId}/rules`,
      headers: isolatedHeaders,
      payload: {
        rules: [
          {
            priority: 1,
            trigger: 'QUALIFYING_ACTIVITY',
            config: { type: 'FIXED_POINTS', units: 1 },
          },
        ],
      },
    });
    expect(rules.statusCode, rules.body).toBe(200);

    const runtimePool = new Pool({ connectionString: runtimeUrl });
    const source = new PostgresEngagementSimulationSource(runtimePool);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const isolatedPreview = await server.inject({
        method: 'POST',
        url: `/v1/business/programs/${isolatedProgramId}/versions/${isolatedVersionId}/preview`,
        headers: isolatedHeaders,
      });
      expect(isolatedPreview.statusCode, isolatedPreview.body).toBe(200);
      const read = source.withDraft(
        {
          tenantId: otherTenantId,
          programId: isolatedProgramId,
          versionId: isolatedVersionId,
          includeTiers: false,
          includeChallenges: false,
          includeStreaks: false,
        },
        async (draft) => {
          expect(draft.snapshot.version.status).toBe('DRAFT');
          expect(draft.tiers).toHaveLength(0);
          expect(draft.challenges).toHaveLength(0);
          expect(draft.streaks).toHaveLength(0);
          enter();
          await held;
          return draft.snapshot.version.id;
        },
      );
      await entered;

      let publicationSettled = false;
      const publication = server
        .inject({
          method: 'POST',
          url: `/v1/business/programs/${isolatedProgramId}/versions/${isolatedVersionId}/engagement-publication`,
          headers: {
            ...isolatedHeaders,
            'if-match': '"published-0"',
            'if-draft-match': isolatedPreview.headers.etag!,
          },
        })
        .then((response) => {
          publicationSettled = true;
          return response;
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(publicationSettled).toBe(false);

      release();
      expect(await read).toBe(isolatedVersionId);
      const published = await publication;
      expect(published.statusCode, published.body).toBe(200);
    } finally {
      release();
      await runtimePool.end();
    }
  });
});
