import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  PostgresMerchantOnboardingRepository,
  PostgresRewardCatalogGateway,
  runMigrations,
} from '@fideleo/database';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import { merchantOnboardingPublicationSnapshotHash } from './onboarding.controller';

const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const database = `fideleo_fid74_api_${randomUUID().replaceAll('-', '')}`;
const inDatabase = (value: string, name: string) => {
  const url = new URL(value);
  url.pathname = `/${name}`;
  return url.toString();
};
const hours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};
const pointsDraft = (suffix: string) => ({
  brand: { primaryColor: '#5B4BDB' },
  store: {
    name: `Centre ${suffix}`,
    code: `centre-${suffix}`.toLowerCase(),
    timezone: 'Africa/Nouakchott',
    hours,
  },
  program: {
    mode: 'POINTS' as const,
    timezone: 'Africa/Nouakchott',
    pointsPerActivity: 12,
  },
  reward: {
    name: `Café ${suffix}`,
    description: 'Un café offert au premier magasin.',
    costUnits: '100',
    conditions: { kind: 'ALWAYS' as const },
    stock: { mode: 'BOUNDED' as const, quantity: '20' },
  },
  teamDeferred: true,
});

describe('FID-74 merchant onboarding API', () => {
  const admin = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let owner: Pool;
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  const sessions = new FakeSessionAuthenticator();
  const headers = { authorization: 'Bearer onboarding-owner' };
  let tenantId = '';
  let otherTenantId = '';
  let incompleteTenantId = '';
  let onboardingId = '';
  let etag = '';

  const createTenant = async (suffix: string, requestHeaders = headers) => {
    const result = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: requestHeaders,
      payload: {
        name: `Maison ${suffix}`,
        slug: `fid74-${suffix}-${database.slice(-8)}`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#123ABC' },
      },
    });
    expect(result.statusCode).toBe(201);
    return result.json<{ id: string }>().id;
  };

  const previewProgramDraft = async (
    targetTenantId: string,
    programId: string,
    versionId: string,
  ) => {
    const result = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/preview`,
      headers: { ...headers, 'x-tenant-id': targetTenantId },
    });
    expect(result.statusCode, result.body).toBe(200);
    return result.headers.etag!;
  };

  const addOwner = async (targetTenantId: string, token: string, label: string) => {
    const staffUserId = randomUUID();
    const subject = `${label}-${database}`;
    sessions.register(token, subject, label);
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,$3,'ACTIVE',now(),now())`,
      [staffUserId, subject, label],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at)
       VALUES($1,$2,$3,'OWNER','ACTIVE',true,now(),now())`,
      [randomUUID(), targetTenantId, staffUserId],
    );
  };

  const prepareOnboarding = async (
    targetTenantId: string,
    suffix: string,
    through: 'PROGRAM' | 'REWARD' = 'REWARD',
  ) => {
    const scopedHeaders = { ...headers, 'x-tenant-id': targetTenantId };
    const started = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: scopedHeaders,
      payload: {},
    });
    const id = started.json<{ id: string }>().id;
    const draft = pointsDraft(suffix);
    const saved = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${id}`,
      headers: { ...scopedHeaders, 'if-match': started.headers.etag! },
      payload: { currentStep: 'REVIEW', draft },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    let current = saved;
    const kinds = through === 'PROGRAM' ? ['store', 'program'] : ['store', 'program', 'reward'];
    for (const kind of kinds) {
      current = await server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${id}/${kind}`,
        headers: { ...scopedHeaders, 'if-match': current.headers.etag! },
        payload: {},
      });
      expect(current.statusCode, `${kind}: ${current.body}`).toBe(201);
    }
    return { id, draft, response: current, etag: current.headers.etag! };
  };

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${database}`);
    owner = new Pool({ connectionString: inDatabase(ownerUrl, database) });
    await runMigrations(owner, path.resolve('packages/database/migrations'));
    process.env.DATABASE_URL = inDatabase(runtimeUrl, database);
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('onboarding-owner', `fid74-owner-${database}`, 'Owner FID-74');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
    tenantId = await createTenant('a');
    otherTenantId = await createTenant('b');
    incompleteTenantId = await createTenant('c');
  }, 60_000);

  afterAll(async () => {
    await closeApplication();
    await owner.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  });

  it('persists a shared draft, rejects a stale device, and materializes each resource once', async () => {
    const started = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': tenantId },
      payload: {},
    });
    expect(started.statusCode).toBe(201);
    onboardingId = started.json<{ id: string }>().id;
    etag = started.headers.etag!;
    const startedAgain = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': tenantId },
      payload: {},
    });
    expect(startedAgain.statusCode).toBe(201);
    expect(startedAgain.json()).toMatchObject({ id: onboardingId });
    const draft = {
      brand: { primaryColor: '#5B4BDB', secondaryColor: '#201A5B' },
      store: {
        name: 'Centre',
        code: 'centre',
        timezone: 'Africa/Nouakchott',
        hours,
      },
      program: {
        mode: 'POINTS',
        timezone: 'Africa/Nouakchott',
        pointsPerActivity: 12,
      },
      reward: {
        name: 'Café offert',
        description: 'Un café offert au premier magasin.',
        costUnits: '100',
        conditions: { kind: 'ALWAYS' },
        stock: { mode: 'BOUNDED', quantity: '20' },
      },
      teamDeferred: true,
    } as const;
    const saved = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${onboardingId}`,
      headers: { ...headers, 'x-tenant-id': tenantId, 'if-match': etag },
      payload: { currentStep: 'STORE', draft },
    });
    expect(saved.statusCode).toBe(200);
    const stale = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${onboardingId}`,
      headers: { ...headers, 'x-tenant-id': tenantId, 'if-match': etag },
      payload: { currentStep: 'PROGRAM', draft },
    });
    expect(stale.statusCode).toBe(412);
    expect(stale.json()).toMatchObject({ code: 'ONBOARDING_VERSION_CONFLICT' });
    etag = saved.headers.etag!;

    for (const kind of ['store', 'program', 'reward'] as const) {
      const created = await server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${onboardingId}/${kind}`,
        headers: { ...headers, 'x-tenant-id': tenantId, 'if-match': etag },
        payload: {},
      });
      if (created.statusCode !== 201) {
        const debug = await owner.query(
          `SELECT id,reward_id,store_id,program_id FROM merchant_onboarding WHERE id=$1`,
          [onboardingId],
        );
        throw new Error(`${kind}: ${created.body}; ${JSON.stringify(debug.rows)}`);
      }
      expect(created.statusCode, `${kind}: ${created.body}`).toBe(201);
      etag = created.headers.etag!;
      const replay = await server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${onboardingId}/${kind}`,
        headers: { ...headers, 'x-tenant-id': tenantId, 'if-match': '"1"' },
        payload: {},
      });
      expect(replay.statusCode, `${kind} replay: ${replay.body}`).toBe(201);
      etag = replay.headers.etag!;
    }
    const resumed = await server.inject({
      method: 'GET',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': tenantId },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toMatchObject({
      id: onboardingId,
      draft,
      resources: {
        storeId: expect.any(String),
        programId: expect.any(String),
        programVersionId: expect.any(String),
        rewardId: expect.any(String),
        rewardVersionId: expect.any(String),
      },
    });
    const counts = await owner.query(
      `SELECT
        (SELECT count(*)::int FROM store WHERE tenant_id=$1) stores,
        (SELECT count(*)::int FROM loyalty_program WHERE tenant_id=$1) programs,
        (SELECT count(*)::int FROM reward WHERE tenant_id=$1) rewards`,
      [tenantId],
    );
    expect(counts.rows[0]).toEqual({ stores: 1, programs: 1, rewards: 1 });
  }, 30_000);

  it('uses the true Program preview and publishes only after explicit confirmation', async () => {
    const preview = await server.inject({
      method: 'GET',
      url: `/v1/business/onboarding/${onboardingId}/preview`,
      headers: { ...headers, 'x-tenant-id': tenantId },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ mode: 'POINTS', units: 12 });
    const readiness = await server.inject({
      method: 'GET',
      url: `/v1/business/onboarding/${onboardingId}/readiness`,
      headers: { ...headers, 'x-tenant-id': tenantId },
    });
    expect(readiness.statusCode).toBe(200);
    expect(readiness.json()).toMatchObject({ ready: true });

    const noConfirmation = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${onboardingId}/publication`,
      headers: { ...headers, 'x-tenant-id': tenantId, 'if-match': etag },
      payload: { confirmed: false },
    });
    expect(noConfirmation.statusCode).toBe(422);
    expect(
      await owner.query(
        `SELECT status FROM program_version WHERE tenant_id=$1 UNION ALL
         SELECT status FROM reward_version WHERE tenant_id=$1`,
        [tenantId],
      ),
    ).toMatchObject({ rows: [{ status: 'DRAFT' }, { status: 'DRAFT' }] });

    const published = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${onboardingId}/publication`,
      headers: { ...headers, 'x-tenant-id': tenantId, 'if-match': etag },
      payload: { confirmed: true },
    });
    expect(published.statusCode).toBe(201);
    expect(published.json()).toMatchObject({
      status: 'COMPLETED',
      publicationStep: 'COMPLETED',
    });
    etag = published.headers.etag!;
    const states = await owner.query(
      `SELECT
        (SELECT status FROM program_version WHERE tenant_id=$1) program_status,
        (SELECT status FROM reward_version WHERE tenant_id=$1) reward_status,
        (SELECT completed_at IS NOT NULL FROM merchant_onboarding WHERE tenant_id=$1) completed`,
      [tenantId],
    );
    expect(states.rows[0]).toEqual({
      program_status: 'PUBLISHED',
      reward_status: 'PUBLISHED',
      completed: true,
    });
  }, 30_000);

  it('supports VISITS/unlimited and resumes a concurrent publication after Program commit', async () => {
    const started = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': otherTenantId },
      payload: {},
    });
    let currentEtag = started.headers.etag!;
    const id = started.json<{ id: string }>().id;
    const visitDraft = {
      brand: { primaryColor: '#234567' },
      store: {
        name: 'Visites',
        code: 'visites',
        timezone: 'UTC',
        hours,
      },
      program: { mode: 'VISITS', timezone: 'UTC' },
      reward: {
        name: 'Avantage visites',
        description: 'Disponible après plusieurs visites.',
        costUnits: '5',
        conditions: { kind: 'ALWAYS' },
        stock: { mode: 'UNLIMITED' },
      },
      teamDeferred: true,
    } as const;
    const saved = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${id}`,
      headers: { ...headers, 'x-tenant-id': otherTenantId, 'if-match': currentEtag },
      payload: { currentStep: 'REVIEW', draft: visitDraft },
    });
    currentEtag = saved.headers.etag!;
    let state = saved.json<{
      resources: { programId: string | null; programVersionId: string | null };
    }>();
    for (const kind of ['store', 'program', 'reward'] as const) {
      const created = await server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${id}/${kind}`,
        headers: { ...headers, 'x-tenant-id': otherTenantId, 'if-match': currentEtag },
        payload: {},
      });
      expect(created.statusCode, created.body).toBe(201);
      currentEtag = created.headers.etag!;
      state = created.json();
    }
    const preview = await server.inject({
      method: 'GET',
      url: `/v1/business/onboarding/${id}/preview`,
      headers: { ...headers, 'x-tenant-id': otherTenantId },
    });
    expect(preview.json()).toMatchObject({ mode: 'VISITS', units: 1 });
    expect(
      (
        await owner.query(
          `SELECT mode,remaining_quantity FROM reward_store_stock WHERE tenant_id=$1`,
          [otherTenantId],
        )
      ).rows[0],
    ).toEqual({ mode: 'UNLIMITED', remaining_quantity: null });

    const draftEtag = await previewProgramDraft(
      otherTenantId,
      state.resources.programId!,
      state.resources.programVersionId!,
    );
    const programCommitted = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${state.resources.programId}/versions/${state.resources.programVersionId}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': otherTenantId,
        'if-match': '"published-0"',
        'if-draft-match': draftEtag,
      },
    });
    expect(programCommitted.statusCode).toBe(200);
    const beforeRetry = await server.inject({
      method: 'GET',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': otherTenantId },
    });
    expect(beforeRetry.json()).toMatchObject({ publicationStep: 'NONE', status: 'DRAFT' });

    const concurrent = await Promise.all(
      Array.from({ length: 20 }, () =>
        server.inject({
          method: 'POST',
          url: `/v1/business/onboarding/${id}/publication`,
          headers: { ...headers, 'x-tenant-id': otherTenantId, 'if-match': currentEtag },
          payload: { confirmed: true },
        }),
      ),
    );
    expect(concurrent.every((item) => item.statusCode < 500)).toBe(true);
    expect(
      concurrent.some((item) => item.statusCode === 201),
      JSON.stringify({ status: concurrent[0]?.statusCode, body: concurrent[0]?.body }),
    ).toBe(true);
    const completed = await server.inject({
      method: 'GET',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': otherTenantId },
    });
    expect(completed.json()).toMatchObject({ status: 'COMPLETED', publicationStep: 'COMPLETED' });
    const publishedCounts = await owner.query(
      `SELECT
       (SELECT count(*)::int FROM program_version WHERE tenant_id=$1 AND status='PUBLISHED') programs,
       (SELECT count(*)::int FROM reward_version WHERE tenant_id=$1 AND status='PUBLISHED') rewards`,
      [otherTenantId],
    );
    expect(publishedCounts.rows[0]).toEqual({ programs: 1, rewards: 1 });
  }, 30_000);

  it('freezes the draft at reservation and lets another Owner resume after a reservation crash', async () => {
    const freezeTenantId = await createTenant('freeze');
    await addOwner(freezeTenantId, 'onboarding-freeze-owner-b', 'Freeze Owner B');
    const prepared = await prepareOnboarding(freezeTenantId, 'freeze');
    const repository = new PostgresMerchantOnboardingRepository(owner);
    const before = await repository.get(freezeTenantId, prepared.id);
    expect(before).not.toBeNull();
    const reserved = await repository.reservePublication({
      tenantId: freezeTenantId,
      onboardingId: prepared.id,
      expectedVersion: before!.version,
      snapshotHash: merchantOnboardingPublicationSnapshotHash(before!),
      actorRef: 'staff:freeze-owner-a',
      requestId: randomUUID(),
      now: new Date(),
    });
    expect(reserved).toMatchObject({
      publicationStep: 'PUBLICATION_RESERVED',
      status: 'READY',
      publicationSnapshotHash: merchantOnboardingPublicationSnapshotHash(before!),
    });

    const changedDraft = structuredClone(prepared.draft);
    changedDraft.reward.description = 'Tentative de modification après réservation.';
    const refusedPatch = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${prepared.id}`,
      headers: {
        ...headers,
        'x-tenant-id': freezeTenantId,
        'if-match': `"${reserved.version}"`,
      },
      payload: { currentStep: 'REVIEW', draft: changedDraft },
    });
    expect(refusedPatch.statusCode).toBe(409);
    expect(refusedPatch.json()).toMatchObject({ code: 'ONBOARDING_PUBLICATION_IN_PROGRESS' });

    const resumedBySecondOwner = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${prepared.id}/publication`,
      headers: {
        authorization: 'Bearer onboarding-freeze-owner-b',
        'x-tenant-id': freezeTenantId,
        'if-match': prepared.etag,
      },
      payload: { confirmed: true },
    });
    expect(resumedBySecondOwner.statusCode, resumedBySecondOwner.body).toBe(201);
    expect(resumedBySecondOwner.json()).toMatchObject({
      status: 'COMPLETED',
      publicationStep: 'COMPLETED',
      draft: prepared.draft,
    });
  }, 30_000);

  it('blocks direct Program, rules, Reward, stock and Store mutations while publication is reserved', async () => {
    const protectedTenantId = await createTenant('resource-freeze');
    const prepared = await prepareOnboarding(protectedTenantId, 'resource-freeze');
    const repository = new PostgresMerchantOnboardingRepository(owner);
    const before = await repository.get(protectedTenantId, prepared.id);
    if (
      !before?.programId ||
      !before.programVersionId ||
      !before.rewardId ||
      !before.rewardVersionId ||
      !before.storeId
    )
      throw new Error('Prepared onboarding resources are missing.');
    const versions = await owner.query<{
      reward_revision: string;
      stock_revision: string;
      store_version: string;
    }>(
      `SELECT version.revision::text reward_revision,
        stock.revision::text stock_revision, store.version::text store_version
       FROM reward_version version
       JOIN reward_store_stock stock ON stock.tenant_id=version.tenant_id
         AND stock.reward_id=version.reward_id AND stock.store_id=$3
       JOIN store ON store.tenant_id=version.tenant_id AND store.id=stock.store_id
       WHERE version.tenant_id=$1 AND version.id=$2`,
      [protectedTenantId, before.rewardVersionId, before.storeId],
    );
    const durable = versions.rows[0]!;
    const reserved = await repository.reservePublication({
      tenantId: protectedTenantId,
      onboardingId: prepared.id,
      expectedVersion: before.version,
      snapshotHash: merchantOnboardingPublicationSnapshotHash(before),
      actorRef: 'staff:resource-freeze',
      requestId: randomUUID(),
      now: new Date(),
    });
    const scopedHeaders = { ...headers, 'x-tenant-id': protectedTenantId };
    const attempts = await Promise.all([
      server.inject({
        method: 'PATCH',
        url: `/v1/business/programs/${before.programId}/versions/${before.programVersionId}`,
        headers: scopedHeaders,
        payload: { timezone: 'UTC' },
      }),
      server.inject({
        method: 'PUT',
        url: `/v1/business/programs/${before.programId}/versions/${before.programVersionId}/rules`,
        headers: scopedHeaders,
        payload: {
          rules: [
            {
              priority: 1,
              trigger: 'QUALIFYING_ACTIVITY',
              config: { type: 'FIXED_POINTS', units: 99 },
            },
          ],
        },
      }),
      server.inject({
        method: 'PATCH',
        url: `/v1/business/rewards/${before.rewardId}/versions/${before.rewardVersionId}`,
        headers: {
          ...scopedHeaders,
          'if-match': `"version-${durable.reward_revision}"`,
          'idempotency-key': 'fid74-frozen-reward-update',
        },
        payload: { description: 'Mutation interdite pendant publication.' },
      }),
      server.inject({
        method: 'PUT',
        url: `/v1/business/rewards/${before.rewardId}/stores/${before.storeId}/stock`,
        headers: {
          ...scopedHeaders,
          'if-match': `"stock-${durable.stock_revision}"`,
          'idempotency-key': 'fid74-frozen-stock-update',
        },
        payload: { mode: 'BOUNDED', remainingQuantity: '19', reason: 'Mutation interdite' },
      }),
      server.inject({
        method: 'PATCH',
        url: `/v1/tenants/${protectedTenantId}/stores/${before.storeId}`,
        headers: { ...headers, 'if-match': `"${durable.store_version}"` },
        payload: { status: 'SUSPENDED' },
      }),
    ]);
    for (const attempt of attempts) {
      expect(attempt.statusCode, attempt.body).toBe(409);
      expect(attempt.json()).toMatchObject({ code: 'ONBOARDING_PUBLICATION_IN_PROGRESS' });
    }

    const unchanged = await owner.query<{
      timezone: string;
      units: string;
      description: string;
      remaining: string;
      store_status: string;
    }>(
      `SELECT program.timezone, rule.config->>'units' units, version.description,
        stock.remaining_quantity::text remaining, store.status store_status
       FROM program_version program
       JOIN earning_rule rule ON rule.tenant_id=program.tenant_id
         AND rule.program_version_id=program.id
       JOIN reward_version version ON version.tenant_id=program.tenant_id AND version.id=$3
       JOIN reward_store_stock stock ON stock.tenant_id=program.tenant_id
         AND stock.reward_id=$4 AND stock.store_id=$5
       JOIN store ON store.tenant_id=program.tenant_id AND store.id=$5
       WHERE program.tenant_id=$1 AND program.id=$2`,
      [
        protectedTenantId,
        before.programVersionId,
        before.rewardVersionId,
        before.rewardId,
        before.storeId,
      ],
    );
    expect(unchanged.rows[0]).toEqual({
      timezone: prepared.draft.program!.timezone,
      units: String(prepared.draft.program!.pointsPerActivity),
      description: prepared.draft.reward!.description,
      remaining:
        prepared.draft.reward!.stock.mode === 'BOUNDED'
          ? prepared.draft.reward.stock.quantity
          : null,
      store_status: 'ACTIVE',
    });

    const completed = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${prepared.id}/publication`,
      headers: { ...scopedHeaders, 'if-match': `"${reserved.version}"` },
      payload: { confirmed: true },
    });
    expect(completed.statusCode, completed.body).toBe(201);
    expect(completed.json()).toMatchObject({ publicationStep: 'COMPLETED' });
  }, 30_000);

  it('serializes direct Program and rule updates against publication reservation', async () => {
    for (const mutation of ['PROGRAM', 'RULES'] as const) {
      const raceTenantId = await createTenant(`resource-race-${mutation.toLowerCase()}`);
      const prepared = await prepareOnboarding(
        raceTenantId,
        `resource-race-${mutation.toLowerCase()}`,
      );
      const current = await new PostgresMerchantOnboardingRepository(owner).get(
        raceTenantId,
        prepared.id,
      );
      if (!current?.programId || !current.programVersionId)
        throw new Error('Prepared Program resource is missing.');
      const scopedHeaders = { ...headers, 'x-tenant-id': raceTenantId };
      const mutationRequest =
        mutation === 'PROGRAM'
          ? server.inject({
              method: 'PATCH',
              url: `/v1/business/programs/${current.programId}/versions/${current.programVersionId}`,
              headers: scopedHeaders,
              payload: { timezone: 'UTC' },
            })
          : server.inject({
              method: 'PUT',
              url: `/v1/business/programs/${current.programId}/versions/${current.programVersionId}/rules`,
              headers: scopedHeaders,
              payload: {
                rules: [
                  {
                    priority: 1,
                    trigger: 'QUALIFYING_ACTIVITY',
                    config: { type: 'FIXED_POINTS', units: 77 },
                  },
                ],
              },
            });
      const [changed, published] = await Promise.all([
        mutationRequest,
        server.inject({
          method: 'POST',
          url: `/v1/business/onboarding/${prepared.id}/publication`,
          headers: { ...scopedHeaders, 'if-match': prepared.etag },
          payload: { confirmed: true },
        }),
      ]);
      expect(changed.statusCode).toBeOneOf([200, 409]);
      expect(published.statusCode).toBeOneOf([201, 412]);
      expect(
        [changed.statusCode, published.statusCode].filter((status) => status < 300),
      ).toHaveLength(1);
      const proof = await owner.query<{ onboarding_status: string; published: number }>(
        `SELECT onboarding.status onboarding_status,
          (SELECT count(*)::int FROM program_version version
           WHERE version.tenant_id=$1 AND version.status='PUBLISHED') published
         FROM merchant_onboarding onboarding WHERE onboarding.tenant_id=$1 AND onboarding.id=$2`,
        [raceTenantId, prepared.id],
      );
      if (published.statusCode === 201) {
        expect(changed.json()).toMatchObject({ code: 'ONBOARDING_PUBLICATION_IN_PROGRESS' });
        expect(proof.rows[0]).toEqual({ onboarding_status: 'COMPLETED', published: 1 });
      } else {
        expect(proof.rows[0]).toEqual({ onboarding_status: 'DRAFT', published: 0 });
      }
    }
  }, 60_000);

  it('blocks concurrent Reward and stock updates while the frozen saga publishes', async () => {
    const raceTenantId = await createTenant('reward-publish-race');
    const prepared = await prepareOnboarding(raceTenantId, 'reward-publish-race');
    const repository = new PostgresMerchantOnboardingRepository(owner);
    const current = await repository.get(raceTenantId, prepared.id);
    if (!current?.rewardId || !current.rewardVersionId || !current.storeId)
      throw new Error('Prepared Reward resource is missing.');
    const revisions = await owner.query<{ reward: string; stock: string }>(
      `SELECT version.revision::text reward, stock.revision::text stock
       FROM reward_version version JOIN reward_store_stock stock
         ON stock.tenant_id=version.tenant_id AND stock.reward_id=version.reward_id
       WHERE version.tenant_id=$1 AND version.id=$2 AND stock.store_id=$3`,
      [raceTenantId, current.rewardVersionId, current.storeId],
    );
    const reserved = await repository.reservePublication({
      tenantId: raceTenantId,
      onboardingId: prepared.id,
      expectedVersion: current.version,
      snapshotHash: merchantOnboardingPublicationSnapshotHash(current),
      actorRef: 'staff:reward-publish-race',
      requestId: randomUUID(),
      now: new Date(),
    });
    const scopedHeaders = { ...headers, 'x-tenant-id': raceTenantId };
    const [published, rewardChanged, stockChanged] = await Promise.all([
      server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${prepared.id}/publication`,
        headers: { ...scopedHeaders, 'if-match': `"${reserved.version}"` },
        payload: { confirmed: true },
      }),
      server.inject({
        method: 'PATCH',
        url: `/v1/business/rewards/${current.rewardId}/versions/${current.rewardVersionId}`,
        headers: {
          ...scopedHeaders,
          'if-match': `"version-${revisions.rows[0]!.reward}"`,
          'idempotency-key': 'fid74-reward-publication-race',
        },
        payload: { description: 'Concurrent divergent reward.' },
      }),
      server.inject({
        method: 'PUT',
        url: `/v1/business/rewards/${current.rewardId}/stores/${current.storeId}/stock`,
        headers: {
          ...scopedHeaders,
          'if-match': `"stock-${revisions.rows[0]!.stock}"`,
          'idempotency-key': 'fid74-stock-publication-race',
        },
        payload: { mode: 'BOUNDED', remainingQuantity: '18', reason: 'Concurrent divergence' },
      }),
    ]);
    expect(published.statusCode, published.body).toBe(201);
    for (const refused of [rewardChanged, stockChanged]) {
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'ONBOARDING_PUBLICATION_IN_PROGRESS' });
    }
    const proof = await owner.query<{ description: string; remaining: string; published: string }>(
      `SELECT version.description, stock.remaining_quantity::text remaining, version.status published
       FROM reward_version version JOIN reward_store_stock stock
         ON stock.tenant_id=version.tenant_id AND stock.reward_id=version.reward_id
       WHERE version.tenant_id=$1 AND version.id=$2 AND stock.store_id=$3`,
      [raceTenantId, current.rewardVersionId, current.storeId],
    );
    expect(proof.rows[0]).toEqual({
      description: prepared.draft.reward!.description,
      remaining:
        prepared.draft.reward!.stock.mode === 'BOUNDED'
          ? prepared.draft.reward.stock.quantity
          : null,
      published: 'PUBLISHED',
    });
  }, 30_000);

  it('serializes PATCH against publication reservation without completing a stale draft', async () => {
    const raceTenantId = await createTenant('race');
    const prepared = await prepareOnboarding(raceTenantId, 'race');
    const changedDraft = structuredClone(prepared.draft);
    changedDraft.reward.description = 'Version concurrente du brouillon.';
    const [patched, published] = await Promise.all([
      server.inject({
        method: 'PATCH',
        url: `/v1/business/onboarding/${prepared.id}`,
        headers: { ...headers, 'x-tenant-id': raceTenantId, 'if-match': prepared.etag },
        payload: { currentStep: 'REVIEW', draft: changedDraft },
      }),
      server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${prepared.id}/publication`,
        headers: { ...headers, 'x-tenant-id': raceTenantId, 'if-match': prepared.etag },
        payload: { confirmed: true },
      }),
    ]);
    expect(
      [patched.statusCode, published.statusCode].filter((status) => status < 300),
    ).toHaveLength(1);
    expect(patched.statusCode).toBeOneOf([200, 409, 412]);
    expect(published.statusCode).toBeOneOf([201, 412]);
    const durable = await new PostgresMerchantOnboardingRepository(owner).get(
      raceTenantId,
      prepared.id,
    );
    expect(durable).not.toBeNull();
    if (durable!.status === 'COMPLETED') {
      expect(durable!.draft).toEqual(prepared.draft);
      expect(durable!.publicationSnapshotHash).toBe(
        merchantOnboardingPublicationSnapshotHash(durable!),
      );
    } else {
      expect(durable!.draft).toEqual(changedDraft);
      const publishedResources = await owner.query(
        `SELECT
          (SELECT count(*)::int FROM program_version WHERE tenant_id=$1 AND status='PUBLISHED') programs,
          (SELECT count(*)::int FROM reward_version WHERE tenant_id=$1 AND status='PUBLISHED') rewards`,
        [raceTenantId],
      );
      expect(publishedResources.rows[0]).toEqual({ programs: 0, rewards: 0 });
    }
  }, 30_000);

  it('replays a preallocated Reward across Owners after a crash and under concurrency', async () => {
    const rewardTenantId = await createTenant('reward-replay');
    await addOwner(rewardTenantId, 'onboarding-reward-owner-b', 'Reward Owner B');
    const prepared = await prepareOnboarding(rewardTenantId, 'reward-replay', 'PROGRAM');
    for (const kind of ['store', 'program'] as const) {
      const replay = await server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${prepared.id}/${kind}`,
        headers: {
          authorization: 'Bearer onboarding-reward-owner-b',
          'x-tenant-id': rewardTenantId,
          'if-match': '"1"',
        },
        payload: {},
      });
      expect(replay.statusCode, `${kind} cross-owner replay: ${replay.body}`).toBe(201);
    }
    const repository = new PostgresMerchantOnboardingRepository(owner);
    const before = await repository.get(rewardTenantId, prepared.id);
    expect(before?.programId).toBeTruthy();
    const rewardId = randomUUID();
    const rewardVersionId = randomUUID();
    const reserved = await repository.linkResources({
      tenantId: rewardTenantId,
      onboardingId: prepared.id,
      expectedVersion: before!.version,
      kind: 'REWARD',
      rewardId,
      rewardVersionId,
      actorRef: 'staff:reward-owner-a',
      requestId: randomUUID(),
      now: new Date(),
    });
    await new PostgresRewardCatalogGateway(owner).createOnboarding({
      tenantId: rewardTenantId,
      rewardId,
      rewardVersionId,
      programId: reserved.programId!,
      programVersionId: reserved.programVersionId!,
      name: prepared.draft.reward!.name,
      unit: prepared.draft.program!.mode,
      description: prepared.draft.reward!.description,
      costUnits: BigInt(prepared.draft.reward!.costUnits),
      conditions: prepared.draft.reward!.conditions,
      idempotencyKey: `onboarding:${prepared.id}:reward-create`,
      actorRef: 'staff:reward-owner-a',
      requestId: randomUUID(),
    });

    const resumed = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${prepared.id}/reward`,
      headers: {
        authorization: 'Bearer onboarding-reward-owner-b',
        'x-tenant-id': rewardTenantId,
        'if-match': `"${reserved.version}"`,
      },
      payload: {},
    });
    expect(resumed.statusCode, resumed.body).toBe(201);
    expect(resumed.json()).toMatchObject({
      resources: { rewardId, rewardVersionId },
    });
    const replayCounts = await owner.query(
      `SELECT
        (SELECT count(*)::int FROM reward WHERE tenant_id=$1) rewards,
        (SELECT count(*)::int FROM reward_version WHERE tenant_id=$1) versions,
        (SELECT count(*)::int FROM audit_event WHERE tenant_id=$1 AND action='reward.created') audits,
        (SELECT count(*)::int FROM outbox_event WHERE tenant_id=$1 AND event_type='reward.changed') events`,
      [rewardTenantId],
    );
    expect(replayCounts.rows[0]).toEqual({ rewards: 1, versions: 1, audits: 1, events: 1 });

    const concurrentTenantId = await createTenant('reward-concurrent');
    await addOwner(
      concurrentTenantId,
      'onboarding-reward-concurrent-b',
      'Concurrent Reward Owner B',
    );
    const concurrentPrepared = await prepareOnboarding(
      concurrentTenantId,
      'reward-concurrent',
      'PROGRAM',
    );
    const attempts = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        server.inject({
          method: 'POST',
          url: `/v1/business/onboarding/${concurrentPrepared.id}/reward`,
          headers: {
            authorization:
              index % 2 === 0 ? headers.authorization : 'Bearer onboarding-reward-concurrent-b',
            'x-tenant-id': concurrentTenantId,
            'if-match': concurrentPrepared.etag,
          },
          payload: {},
        }),
      ),
    );
    expect(attempts.every((attempt) => attempt.statusCode < 500)).toBe(true);
    expect(attempts.some((attempt) => attempt.statusCode === 201)).toBe(true);
    const concurrentCounts = await owner.query(
      `SELECT
        (SELECT count(*)::int FROM reward WHERE tenant_id=$1) rewards,
        (SELECT count(*)::int FROM reward_version WHERE tenant_id=$1) versions,
        (SELECT count(*)::int FROM audit_event WHERE tenant_id=$1 AND action='reward.created') audits`,
      [concurrentTenantId],
    );
    expect(concurrentCounts.rows[0]).toEqual({ rewards: 1, versions: 1, audits: 1 });
  }, 60_000);

  it('resumes after Program and Reward publication commits before their checkpoints', async () => {
    const repository = new PostgresMerchantOnboardingRepository(owner);

    const programCrashTenantId = await createTenant('program-crash');
    const programCrash = await prepareOnboarding(programCrashTenantId, 'program-crash');
    const programBefore = await repository.get(programCrashTenantId, programCrash.id);
    const programReserved = await repository.reservePublication({
      tenantId: programCrashTenantId,
      onboardingId: programCrash.id,
      expectedVersion: programBefore!.version,
      snapshotHash: merchantOnboardingPublicationSnapshotHash(programBefore!),
      actorRef: 'staff:program-crash',
      requestId: randomUUID(),
      now: new Date(),
    });
    const programDraftEtag = await previewProgramDraft(
      programCrashTenantId,
      programReserved.programId!,
      programReserved.programVersionId!,
    );
    const programPublished = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programReserved.programId}/versions/${programReserved.programVersionId}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': programCrashTenantId,
        'if-match': '"published-0"',
        'if-draft-match': programDraftEtag,
      },
    });
    expect(programPublished.statusCode, programPublished.body).toBe(200);
    const resumedAfterProgram = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${programCrash.id}/publication`,
      headers: { ...headers, 'x-tenant-id': programCrashTenantId, 'if-match': programCrash.etag },
      payload: { confirmed: true },
    });
    expect(resumedAfterProgram.statusCode, resumedAfterProgram.body).toBe(201);
    expect(resumedAfterProgram.json()).toMatchObject({ status: 'COMPLETED' });

    const rewardCrashTenantId = await createTenant('reward-crash');
    const rewardCrash = await prepareOnboarding(rewardCrashTenantId, 'reward-crash');
    const rewardBefore = await repository.get(rewardCrashTenantId, rewardCrash.id);
    let rewardReserved = await repository.reservePublication({
      tenantId: rewardCrashTenantId,
      onboardingId: rewardCrash.id,
      expectedVersion: rewardBefore!.version,
      snapshotHash: merchantOnboardingPublicationSnapshotHash(rewardBefore!),
      actorRef: 'staff:reward-crash',
      requestId: randomUUID(),
      now: new Date(),
    });
    const rewardProgramDraftEtag = await previewProgramDraft(
      rewardCrashTenantId,
      rewardReserved.programId!,
      rewardReserved.programVersionId!,
    );
    const committedProgram = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${rewardReserved.programId}/versions/${rewardReserved.programVersionId}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': rewardCrashTenantId,
        'if-match': '"published-0"',
        'if-draft-match': rewardProgramDraftEtag,
      },
    });
    expect(committedProgram.statusCode, committedProgram.body).toBe(200);
    rewardReserved = await repository.advancePublication({
      tenantId: rewardCrashTenantId,
      onboardingId: rewardCrash.id,
      expectedVersion: rewardReserved.version,
      from: 'PUBLICATION_RESERVED',
      to: 'PROGRAM_PUBLISHED',
      actorRef: 'staff:reward-crash',
      requestId: randomUUID(),
      now: new Date(),
    });
    const committedReward = await server.inject({
      method: 'POST',
      url: `/v1/business/rewards/${rewardReserved.rewardId}/versions/${rewardReserved.rewardVersionId}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': rewardCrashTenantId,
        'if-match': '"published-0"',
        'idempotency-key': 'fid74-reward-crash-publication',
      },
    });
    expect(committedReward.statusCode, committedReward.body).toBe(201);
    const resumedAfterReward = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${rewardCrash.id}/publication`,
      headers: { ...headers, 'x-tenant-id': rewardCrashTenantId, 'if-match': rewardCrash.etag },
      payload: { confirmed: true },
    });
    expect(resumedAfterReward.statusCode, resumedAfterReward.body).toBe(201);
    expect(resumedAfterReward.json()).toMatchObject({
      status: 'COMPLETED',
      publicationStep: 'COMPLETED',
    });
    const publishedCounts = await owner.query(
      `SELECT
        (SELECT count(*)::int FROM program_version WHERE tenant_id=$1 AND status='PUBLISHED') programs,
        (SELECT count(*)::int FROM reward_version WHERE tenant_id=$1 AND status='PUBLISHED') rewards`,
      [rewardCrashTenantId],
    );
    expect(publishedCounts.rows[0]).toEqual({ programs: 1, rewards: 1 });
  }, 60_000);

  it('refuses publication when the server checklist is incomplete', async () => {
    const started = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': incompleteTenantId },
      payload: {},
    });
    const refused = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${started.json<{ id: string }>().id}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': incompleteTenantId,
        'if-match': started.headers.etag!,
      },
      payload: { confirmed: true },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'ONBOARDING_NOT_READY' });
    expect(
      (
        await owner.query('SELECT count(*)::int count FROM program_version WHERE tenant_id=$1', [
          incompleteTenantId,
        ])
      ).rows[0]?.count,
    ).toBe(0);
  });

  it('fails closed across tenants and allows only the active Owner role', async () => {
    const crossTenant = await server.inject({
      method: 'GET',
      url: `/v1/business/onboarding/${onboardingId}/readiness`,
      headers: { ...headers, 'x-tenant-id': incompleteTenantId },
    });
    expect(crossTenant.statusCode).toBe(404);

    const staffUserId = randomUUID();
    const membershipId = randomUUID();
    const subject = `fid74-manager-${database}`;
    sessions.register('onboarding-manager', subject, 'Manager FID-74');
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'Manager FID-74','ACTIVE',now(),now())`,
      [staffUserId, subject],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at)
       VALUES($1,$2,$3,'MANAGER','ACTIVE',true,now(),now())`,
      [membershipId, incompleteTenantId, staffUserId],
    );
    const denied = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: { authorization: 'Bearer onboarding-manager', 'x-tenant-id': incompleteTenantId },
      payload: {},
    });
    expect(denied.statusCode).toBe(403);

    const secondOwnerUserId = randomUUID();
    const secondOwnerMembershipId = randomUUID();
    const secondOwnerSubject = `fid74-second-owner-${database}`;
    sessions.register('onboarding-second-owner', secondOwnerSubject, 'Second Owner FID-74');
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'Second Owner FID-74','ACTIVE',now(),now())`,
      [secondOwnerUserId, secondOwnerSubject],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at)
       VALUES($1,$2,$3,'OWNER','ACTIVE',true,now(),now())`,
      [secondOwnerMembershipId, tenantId, secondOwnerUserId],
    );
    const shared = await server.inject({
      method: 'GET',
      url: '/v1/business/onboarding',
      headers: {
        authorization: 'Bearer onboarding-second-owner',
        'x-tenant-id': tenantId,
      },
    });
    expect(shared.statusCode).toBe(200);
    expect(shared.json()).toMatchObject({ id: onboardingId, status: 'COMPLETED' });

    const originalOwnerMembership = await owner.query<{ id: string }>(
      `SELECT membership.id
       FROM staff_membership membership
       JOIN staff_user staff ON staff.id=membership.staff_user_id
       WHERE membership.tenant_id=$1 AND staff.subject=$2`,
      [incompleteTenantId, `fid74-owner-${database}`],
    );
    const beforeRevocation = await server.inject({
      method: 'GET',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': incompleteTenantId },
    });
    const incompleteOnboarding = beforeRevocation.json<{ id: string }>();
    const readinessBeforeRevocation = await server.inject({
      method: 'GET',
      url: `/v1/business/onboarding/${incompleteOnboarding.id}/readiness`,
      headers: { ...headers, 'x-tenant-id': incompleteTenantId },
    });
    expect(readinessBeforeRevocation.statusCode).toBe(200);
    await owner.query(
      `UPDATE staff_membership
       SET status='REVOKED',revoked_at=now(),updated_at=now()
       WHERE id=$1`,
      [originalOwnerMembership.rows[0]!.id],
    );
    const revoked = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${incompleteOnboarding.id}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': incompleteTenantId,
        'if-match': beforeRevocation.headers.etag!,
      },
      payload: { confirmed: true },
    });
    expect(revoked.statusCode).toBe(403);
  });
});
