import type { Customer } from '@fideleo/domain';
import { createLedgerEntry } from '@fideleo/domain';
import {
  PostgresActivityCommandGateway,
  PostgresLoyaltyAdjustmentCommandGateway,
  PostgresLoyaltyHoldGateway,
  PostgresLoyaltyLedgerRepository,
  PostgresRedemptionGateway,
  PostgresRewardCatalogGateway,
  withTenantTransaction,
} from '@fideleo/database';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { CustomerAuthenticationResult, CustomerSessions } from './customer-sessions';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid39-api-${randomUUID().slice(0, 8)}`;

class LoyaltyCustomerSessions implements CustomerSessions {
  constructor(
    private readonly sessions: FakeSessionAuthenticator,
    private readonly customers: Map<string, Customer>,
  ) {}

  exchangeCode(): Promise<CustomerAuthenticationResult> {
    return Promise.reject(new Error('Outside this test.'));
  }
  refresh(): Promise<CustomerAuthenticationResult> {
    return Promise.reject(new Error('Outside this test.'));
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

describe('FID-39 Customer loyalty API backed by PostgreSQL', () => {
  const owner = new Pool({ connectionString: ownerUrl });
  const runtime = new Pool({ connectionString: runtimeUrl });
  const sessions = new FakeSessionAuthenticator();
  const customers = new Map<string, Customer>();
  const activities = new PostgresActivityCommandGateway(runtime);
  const adjustments = new PostgresLoyaltyAdjustmentCommandGateway(runtime);
  const ledger = new PostgresLoyaltyLedgerRepository(runtime);
  const holds = new PostgresLoyaltyHoldGateway(runtime);
  const rewards = new PostgresRewardCatalogGateway(runtime);
  const redemptions = new PostgresRedemptionGateway(runtime);
  const tenantId = randomUUID();
  const storeId = randomUUID();
  const programId = randomUUID();
  const versionId = randomUUID();
  const customerA = randomUUID();
  const customerB = randomUUID();
  const membershipA = randomUUID();
  const membershipB = randomUUID();
  const staffUserId = randomUUID();
  const staffMembershipId = randomUUID();
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;
  let accountId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const now = new Date();
    const effective = new Date(now.getTime() - 60_000);
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,$2,$3,'ACTIVE','fr-FR',$4,$5,$5,NULL)`,
      [tenantId, `Maison ${prefix}`, prefix, { primaryColor: '#123ABC' }, effective],
    );
    const hours = Object.fromEntries(
      ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
        day,
        [],
      ]),
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,brand_config,version,created_at,updated_at,suspended_at)
       VALUES($1,$2,'Centre',$3,'UTC','ACTIVE',$4,NULL,1,$5,$5,NULL)`,
      [storeId, tenantId, prefix, hours, effective],
    );
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'Cashier FID-39','ACTIVE',$3,$3)`,
      [staffUserId, `${prefix}-staff`, effective],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at,revoked_at)
       VALUES($1,$2,$3,'CASHIER','ACTIVE',false,$4,$4,NULL)`,
      [staffMembershipId, tenantId, staffUserId, effective],
    );
    await owner.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, staffMembershipId, storeId, effective],
    );
    for (const [id, membershipId, token] of [
      [customerA, membershipA, 'customer-a'],
      [customerB, membershipB, 'customer-b'],
    ] as const) {
      const subject = `${prefix}-${token}`;
      const customer: Customer = {
        id,
        provider: 'workos',
        subject,
        verifiedEmail: `${token}@example.test`,
        emailVerifiedAt: effective,
        status: 'ACTIVE',
        createdAt: effective,
        updatedAt: effective,
        closedAt: null,
      };
      customers.set(subject, customer);
      sessions.register(token, subject, token, 'customer');
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at)
         VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
        [id, subject, customer.verifiedEmail, effective],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at)
         VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
        [membershipId, tenantId, id, effective],
      );
    }
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Programme points','ACTIVE',$3,$3)`,
      [programId, tenantId, effective],
    );
    await owner.query(
      `INSERT INTO program_version(
         id,tenant_id,program_id,version,mode,status,timezone,effective_from,expires_after_days,
         created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [versionId, tenantId, programId, effective],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_POINTS', units: 10 }, effective],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        versionId,
        effective,
      ]),
    );
    const activity = await activities.record({
      tenantId,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef: `staff-membership:${randomUUID()}`,
      membershipId: membershipA,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:visit`,
      occurredAt: now,
      observedMinor: null,
      currency: null,
    });
    accountId = activity.result.accountId;
    await adjustments.record({
      tenantId,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef: `staff-membership:${randomUUID()}`,
      activityId: activity.result.activityId,
      kind: 'RETURN',
      sourceRef: `${prefix}:return`,
      quantity: 3n,
      reason: 'Retour de test FID-39.',
    });
    await ledger.transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId,
          entryKind: 'CREDIT',
          quantity: 9_007_199_254_740_993n,
          sourceKey: `${prefix}:bigint`,
          occurredAt: new Date(now.getTime() + 1_000),
          recordedAt: new Date(now.getTime() + 1_000),
        }),
      ),
    );
    await holds.create({
      tenantId,
      accountId,
      sourceKey: `${prefix}:hold`,
      quantity: 2n,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const createdReward = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      programId,
      name: 'Café FID-39',
      unit: 'POINTS',
      description: 'Récompense de preuve FID-39',
      costUnits: 4n,
      conditions: { kind: 'ALWAYS' },
    });
    const rewardId = createdReward.result.reward.id;
    const rewardVersionId = createdReward.result.versions[0]!.id;
    await rewards.publish({
      tenantId,
      rewardId,
      versionId: rewardVersionId,
      expectedPublishedVersion: 0,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
    });
    await rewards.updateStock({
      tenantId,
      rewardId,
      storeId,
      expectedRevision: 0n,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      mode: 'BOUNDED',
      remainingQuantity: 1n,
      reason: 'FID-39 history proof',
    });
    const reserved = await redemptions.reserve({
      customerId: customerA,
      membershipId: membershipA,
      rewardVersionId,
      storeId,
      grantId: null,
      intentKey: randomUUID(),
      idempotencyKey: randomUUID(),
      actorRef: `customer:${customerA}`,
      requestId: randomUUID(),
    });
    await redemptions.fulfill({
      tenantId,
      storeId,
      staffMembershipId,
      nonce: reserved.result.fulfillmentNonce!,
      idempotencyKey: randomUUID(),
      actorRef: `staff-membership:${staffMembershipId}`,
      requestId: randomUUID(),
    });

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new LoyaltyCustomerSessions(sessions, customers),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  }, 30_000);

  afterAll(async () => {
    await closeApplication?.();
    await Promise.all([runtime.end(), owner.end()]);
  });

  it('returns canonical bigint position and paginated relational provenance', async () => {
    const first = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipA}/loyalty?limit=2`,
      headers: { authorization: 'Bearer customer-a' },
    });
    expect(first.statusCode, first.body).toBe(200);
    const body = first.json<{
      balance: string;
      available: string;
      debt: string;
      activeHolds: string;
      history: { items: Array<Record<string, unknown>>; nextCursor: string | null };
    }>();
    expect(body).toMatchObject({
      balance: '9007199254740996',
      available: '9007199254740994',
      debt: '0',
      activeHolds: '2',
    });
    expect(body.history.nextCursor).not.toBeNull();
    const second = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipA}/loyalty?limit=2&cursor=${encodeURIComponent(body.history.nextCursor!)}`,
      headers: { authorization: 'Bearer customer-a' },
    });
    expect(second.statusCode, second.body).toBe(200);
    const all = [...body.history.items, ...second.json<typeof body>().history.items];
    expect(all).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: expect.objectContaining({ kind: 'ACTIVITY' }) }),
        expect.objectContaining({
          quantity: '-4',
          source: expect.objectContaining({
            kind: 'REWARD_FULFILLMENT',
            rewardName: 'Café FID-39',
            storeName: 'Centre',
          }),
        }),
        expect.objectContaining({
          quantity: '-3',
          source: expect.objectContaining({
            kind: 'ADJUSTMENT',
            adjustmentKind: 'RETURN',
            activityId: expect.any(String),
            originalQuantity: '10',
            storeName: 'Centre',
          }),
        }),
      ]),
    );
    expect(JSON.stringify(all)).not.toContain('sourceKey');
  });

  it('does not expose another Customer Membership', async () => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipA}/loyalty`,
      headers: { authorization: 'Bearer customer-b' },
    });
    expect(response.statusCode, response.body).toBe(404);
    expect(response.body).not.toContain(accountId);
    expect(response.body).not.toContain('Programme points');
  });
});
