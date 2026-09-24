import type { Customer } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { CustomerAuthenticationResult, CustomerSessions } from './customer-sessions';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid38-api-${randomUUID().slice(0, 8)}`;

class MerchantCustomerSessions implements CustomerSessions {
  constructor(
    private readonly sessions: FakeSessionAuthenticator,
    private readonly customers: Map<string, Customer>,
  ) {}

  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Authentication exchange is outside this test.'));
  }

  exchangeCode(): Promise<CustomerAuthenticationResult> {
    return this.unavailable();
  }

  refresh(): Promise<CustomerAuthenticationResult> {
    return this.unavailable();
  }

  async current(identity: Parameters<CustomerSessions['current']>[0]): Promise<Customer> {
    await this.sessions.assertActive(identity);
    const customer = this.customers.get(identity.subject);
    if (!customer) throw new Error('Unknown test Customer.');
    return customer;
  }

  recover(): Promise<void> {
    return Promise.resolve();
  }

  eraseIdentity(): Promise<void> {
    return Promise.resolve();
  }
}

describe('FID-38 Customer merchant discovery and join API', () => {
  const owner = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const customers = new Map<string, Customer>();
  const customerA = randomUUID();
  const customerB = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantDraft = randomUUID();
  const tenantSuspended = randomUUID();
  const programIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const tenantNameA = `Atelier Alpha ${prefix}`;
  const tenantNameB = `Boutique Bêta ${prefix}`;
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const now = new Date('2026-09-24T08:00:00.000Z');
    for (const [index, [id, name, status]] of [
      [tenantA, tenantNameA, 'ACTIVE'],
      [tenantB, tenantNameB, 'ACTIVE'],
      [tenantDraft, `Commerce Brouillon ${prefix}`, 'ACTIVE'],
      [tenantSuspended, `Commerce Suspendu ${prefix}`, 'SUSPENDED'],
    ].entries()) {
      await owner.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1,$2,$3,$4,'fr-FR',$5,$6,$6,$7)`,
        [
          id,
          name,
          `${prefix}-${index + 1}`,
          status,
          { primaryColor: '#123ABC', logoUrl: 'https://private.example/logo.png' },
          now,
          status === 'SUSPENDED' ? now : null,
        ],
      );
    }

    for (const [index, tenantId] of [tenantA, tenantB, tenantDraft, tenantSuspended].entries()) {
      const programId = programIds[index]!;
      const versionId = randomUUID();
      await owner.query(
        `INSERT INTO loyalty_program (id,tenant_id,name,status,created_at,updated_at)
         VALUES ($1,$2,$3,'ACTIVE',$4,$4)`,
        [programId, tenantId, `Programme ${index + 1}`, now],
      );
      await owner.query(
        `INSERT INTO program_version (
           id,tenant_id,program_id,version,mode,status,timezone,effective_from,
           expires_after_days,created_at,updated_at,published_at,retired_at
         ) VALUES ($1,$2,$3,1,$4,'DRAFT','UTC',$5,NULL,$5,$5,NULL,NULL)`,
        [versionId, tenantId, programId, index === 1 ? 'VISITS' : 'POINTS', now],
      );
      if (tenantId !== tenantDraft) {
        await owner.query(
          `UPDATE program_version
              SET status='PUBLISHED', published_at=$2, updated_at=$2
            WHERE id=$1`,
          [versionId, now],
        );
      }
    }

    const hours = {
      monday: [],
      tuesday: [],
      wednesday: [],
      thursday: [],
      friday: [],
      saturday: [],
      sunday: [],
    };
    for (const [tenantId, name, code, status] of [
      [tenantA, 'Alpha Centre', 'alpha-centre', 'ACTIVE'],
      [tenantA, 'Alpha Fermé', 'alpha-ferme', 'SUSPENDED'],
      [tenantB, 'Bêta Centre', 'beta-centre', 'ACTIVE'],
    ] as const) {
      await owner.query(
        `INSERT INTO store (
           id,tenant_id,name,code,timezone,status,hours,brand_config,version,
           created_at,updated_at,suspended_at
         ) VALUES ($1,$2,$3,$4,'UTC',$5,$6,NULL,1,$7,$7,$8)`,
        [
          randomUUID(),
          tenantId,
          name,
          `${prefix}-${code}`,
          status,
          hours,
          now,
          status === 'SUSPENDED' ? now : null,
        ],
      );
    }

    for (const [id, token] of [
      [customerA, 'customer-a'],
      [customerB, 'customer-b'],
    ] as const) {
      const subject = `${prefix}-${token}`;
      const customer: Customer = {
        id,
        provider: 'workos',
        subject,
        verifiedEmail: `${token}@example.test`,
        emailVerifiedAt: now,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
        closedAt: null,
      };
      customers.set(subject, customer);
      sessions.register(token, subject, token, 'customer');
      await owner.query(
        `INSERT INTO customer (
           id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
         ) VALUES ($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [id, subject, customer.verifiedEmail, now],
      );
    }

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new MerchantCustomerSessions(sessions, customers),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication?.();
    await owner.end();
  });

  it('returns only active published merchants and public active stores', async () => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/me/merchants?query=${encodeURIComponent(prefix)}`,
      headers: auth('customer-a'),
    });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<{
      items: Array<Record<string, unknown>>;
      nextCursor: string | null;
    }>();
    expect(body.items.map((item) => item.name)).toEqual([tenantNameA, tenantNameB]);
    expect(body.items[0]).toMatchObject({
      name: tenantNameA,
      unit: 'POINTS',
      membershipId: null,
      stores: [{ name: 'Alpha Centre' }],
    });
    expect(response.body).not.toContain('Alpha Fermé');
    expect(response.body).not.toContain('private.example');
    expect(response.body).not.toContain('Commerce Brouillon');
    expect(response.body).not.toContain('Commerce Suspendu');
  });

  it('supports search and stable pagination without leaking another Customer Membership', async () => {
    const first = await server.inject({
      method: 'GET',
      url: `/v1/me/merchants?limit=1&query=${encodeURIComponent(prefix)}`,
      headers: auth('customer-a'),
    });
    const page = first.json<{ items: Array<{ name: string }>; nextCursor: string }>();
    expect(page.items.map((item) => item.name)).toEqual([tenantNameA]);
    const second = await server.inject({
      method: 'GET',
      url: `/v1/me/merchants?limit=1&query=${encodeURIComponent(prefix)}&cursor=${encodeURIComponent(page.nextCursor)}`,
      headers: auth('customer-a'),
    });
    expect(
      second.json<{ items: Array<{ name: string }> }>().items.map((item) => item.name),
    ).toEqual([tenantNameB]);
    const searched = await server.inject({
      method: 'GET',
      url: `/v1/me/merchants?query=${encodeURIComponent(tenantNameB)}`,
      headers: auth('customer-b'),
    });
    expect(searched.json()).toMatchObject({
      items: [{ name: tenantNameB, membershipId: null, membershipStatus: null }],
    });
  });

  it('replays a join after a lost response as one durable Membership', async () => {
    const first = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-a'),
      payload: {},
    });
    const replay = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-a'),
      payload: {},
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());
    const count = await owner.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM membership WHERE tenant_id=$1 AND customer_id=$2',
      [tenantA, customerA],
    );
    expect(count.rows).toEqual([{ count: '1' }]);

    const directoryA = await server.inject({
      method: 'GET',
      url: `/v1/me/merchants?query=${encodeURIComponent(prefix)}`,
      headers: auth('customer-a'),
    });
    const directoryB = await server.inject({
      method: 'GET',
      url: `/v1/me/merchants?query=${encodeURIComponent(prefix)}`,
      headers: auth('customer-b'),
    });
    const merchantA = directoryA
      .json<{
        items: Array<{
          tenantId: string;
          membershipId: string | null;
          membershipStatus: string | null;
        }>;
      }>()
      .items.find((item) => item.tenantId === tenantA);
    const merchantB = directoryB
      .json<{
        items: Array<{
          tenantId: string;
          membershipId: string | null;
          membershipStatus: string | null;
        }>;
      }>()
      .items.find((item) => item.tenantId === tenantA);
    expect(merchantA).toMatchObject({
      membershipId: first.json<{ membershipId: string }>().membershipId,
      membershipStatus: 'ACTIVE',
    });
    expect(merchantB).toMatchObject({ membershipId: null, membershipStatus: null });
  });
});
