import { randomUUID } from 'node:crypto';
import { PostgresRewardCatalogGateway, PostgresRewardGrantGateway } from '@fideleo/database';
import type { Customer } from '@fideleo/domain';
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
const prefix = `fid35-api-${randomUUID().slice(0, 8)}`;
const at = new Date('2025-01-01T00:00:00.000Z');

describe('Customer reward grants API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const sessions = new FakeSessionAuthenticator();
  const customers = new Map<string, Customer>();
  const customerSessions: CustomerSessions = {
    current: async (identity) => {
      await sessions.assertActive(identity);
      const customer = customers.get(identity.subject);
      if (!customer) throw new Error('Unknown Customer fixture.');
      return customer;
    },
    exchangeCode: async () => {
      throw new Error('not used');
    },
    refresh: async () => {
      throw new Error('not used');
    },
    recover: async () => undefined,
    eraseIdentity: async () => undefined,
  };
  const tenantId = randomUUID();
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const membershipId = randomUUID();
  const otherMembershipId = randomUUID();
  const programId = randomUUID();
  const programVersionId = randomUUID();
  const actorRef = `internal-producer:${randomUUID()}`;
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let grantId: string;

  async function startApplication() {
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions,
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    await ownerPool.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID-35 API',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, at],
    );
    for (const [id, subject, token] of [
      [customerId, `${prefix}-customer`, 'grant-customer'],
      [otherCustomerId, `${prefix}-other`, 'grant-other'],
    ] as const) {
      const customer: Customer = {
        id,
        provider: 'workos',
        subject,
        verifiedEmail: `${subject}@example.test`,
        emailVerifiedAt: at,
        status: 'ACTIVE',
        createdAt: at,
        updatedAt: at,
        closedAt: null,
      };
      customers.set(subject, customer);
      sessions.register(token, subject, 'Customer', 'customer');
      await ownerPool.query(
        `INSERT INTO customer(
           id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
         ) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [id, subject, customer.verifiedEmail, at],
      );
    }
    for (const [id, customer] of [
      [membershipId, customerId],
      [otherMembershipId, otherCustomerId],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO membership(
           id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at
         ) VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [id, tenantId, customer, at],
      );
    }
    await ownerPool.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'API points','ACTIVE',$3,$3)`,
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
    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      await client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        programVersionId,
        at,
      ]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const rewards = new PostgresRewardCatalogGateway(runtimePool, () => at, randomUUID);
    const created = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
      programId,
      name: 'Droit café',
      unit: 'POINTS',
      description: 'Description historique C10',
      costUnits: 12n,
      conditions: { kind: 'TERMS', summary: 'Valable une fois.' },
    });
    const rewardVersionId = created.result.versions[0]!.id;
    await rewards.publish({
      tenantId,
      rewardId: created.result.reward.id,
      versionId: rewardVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    const grants = new PostgresRewardGrantGateway(runtimePool, () => at, randomUUID);
    grantId = (
      await grants.grant({
        tenantId,
        membershipId,
        rewardVersionId,
        sourceType: 'TIER',
        sourceRef: `${prefix}:tier`,
        grantedAt: new Date('2025-02-01T00:00:00.000Z'),
        expiresAt: new Date('2026-02-01T00:00:00.000Z'),
        idempotencyKey: randomUUID(),
        actorRef,
        requestId: randomUUID(),
      })
    ).result.id;
    await grants.grant({
      tenantId,
      membershipId,
      rewardVersionId,
      sourceType: 'TIER',
      sourceRef: `${prefix}:tier-2`,
      grantedAt: new Date('2025-01-31T00:00:00.000Z'),
      expiresAt: null,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    const secondDraft = await rewards.createDraft({
      tenantId,
      rewardId: created.result.reward.id,
      unit: 'POINTS',
      description: 'Version courante distincte',
      costUnits: 1n,
      conditions: { kind: 'ALWAYS' },
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });
    await rewards.publish({
      tenantId,
      rewardId: created.result.reward.id,
      versionId: secondDraft.result.versions.find(({ status }) => status === 'DRAFT')!.id,
      expectedPublishedVersion: 1,
      idempotencyKey: randomUUID(),
      actorRef,
      requestId: randomUUID(),
    });

    await startApplication();
  });

  afterAll(async () => {
    await closeApplication?.();
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('reads persisted C10 data, preserves bigint strings and exposes a real second page', async () => {
    const first = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/reward-grants?limit=1`,
      headers: { authorization: 'Bearer grant-customer' },
    });
    expect(first.statusCode).toBe(200);
    const firstPage = first.json<{
      items: Array<{
        grantId: string;
        name: string;
        costUnits: string;
        conditions: unknown;
        validity: string;
        consumed: boolean;
      }>;
      nextCursor: string | null;
    }>();
    expect(firstPage.items[0]).toMatchObject({
      grantId,
      name: 'Droit café',
      costUnits: '12',
      conditions: { kind: 'TERMS', summary: 'Valable une fois.' },
      validity: 'EXPIRED',
      consumed: false,
    });
    expect(firstPage.nextCursor).not.toBeNull();
    const second = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/reward-grants?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      headers: { authorization: 'Bearer grant-customer' },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json<{ items: unknown[] }>().items).toHaveLength(1);

    await closeApplication();
    await startApplication();
    const afterReload = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/reward-grants?limit=1`,
      headers: { authorization: 'Bearer grant-customer' },
    });
    expect(afterReload.statusCode).toBe(200);
    expect(afterReload.json<{ items: Array<{ grantId: string }> }>().items[0]?.grantId).toBe(
      grantId,
    );
  });

  it('does not let another Customer enumerate the Membership', async () => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/reward-grants`,
      headers: { authorization: 'Bearer grant-other' },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe('REWARD_GRANT_NOT_FOUND');
  });
});
