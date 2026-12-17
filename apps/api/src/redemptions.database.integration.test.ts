import { randomUUID } from 'node:crypto';
import {
  CancelRedemption,
  FulfillRedemption,
  GetCustomerRedemption,
  ListCustomerRedemptions,
  ReserveReward,
} from '@fideleo/application';
import {
  PostgresLoyaltyLedgerRepository,
  PostgresRedemptionGateway,
  PostgresRewardCatalogGateway,
  PostgresRewardGrantGateway,
  withTenantTransaction,
} from '@fideleo/database';
import { createLedgerEntry, type Customer } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { CustomerSessions } from './customer-sessions';
import type { RedemptionOperations } from './redemptions.controller';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';

describe('Customer Redemptions API with PostgreSQL', () => {
  const runtime = new Pool({ connectionString: runtimeUrl });
  const owner = new Pool({ connectionString: ownerUrl });
  const rewards = new PostgresRewardCatalogGateway(runtime);
  const grants = new PostgresRewardGrantGateway(runtime);
  const ledger = new PostgresLoyaltyLedgerRepository(runtime);
  const gateway = new PostgresRedemptionGateway(runtime);
  const sessions = new FakeSessionAuthenticator();
  const prefix = `fid36-api-${randomUUID().slice(0, 8)}`;
  const at = new Date(Date.now() - 60_000);
  const tenantId = randomUUID();
  const customerId = randomUUID();
  const membershipId = randomUUID();
  const accountId = randomUUID();
  const programId = randomUUID();
  const programVersionId = randomUUID();
  const storeId = randomUUID();
  const otherStoreId = randomUUID();
  const staffUserId = randomUUID();
  const staffMembershipId = randomUUID();
  const staffSubject = `${prefix}-staff`;
  let rewardId: string;
  let rewardVersionId: string;
  let grantId: string;
  let server: FastifyInstance;
  let close: () => Promise<void> = async () => undefined;

  const customer: Customer = {
    id: customerId,
    provider: 'workos',
    subject: `${prefix}-subject`,
    verifiedEmail: `${prefix}@example.test`,
    emailVerifiedAt: at,
    status: 'ACTIVE',
    createdAt: at,
    updatedAt: at,
    closedAt: null,
  };

  beforeAll(async () => {
    process.env.DATABASE_URL ??= runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID-36 API',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, at],
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,
        brand_config,version,created_at,updated_at,suspended_at)
       VALUES($1,$2,'Centre',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        storeId,
        tenantId,
        prefix,
        {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
        at,
      ],
    );
    await owner.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,google_review_url,hours,
        brand_config,version,created_at,updated_at,suspended_at)
       VALUES($1,$2,'Autre',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        otherStoreId,
        tenantId,
        `${prefix}-other`,
        {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
        at,
      ],
    );
    await owner.query(
      `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
       VALUES($1,'workos',$2,'Cashier API','ACTIVE',$3,$3)`,
      [staffUserId, staffSubject, at],
    );
    await owner.query(
      `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,
        created_at,updated_at,revoked_at)
       VALUES($1,$2,$3,'CASHIER','ACTIVE',false,$4,$4,NULL)`,
      [staffMembershipId, tenantId, staffUserId, at],
    );
    await owner.query(
      `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at)
       VALUES($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, staffMembershipId, storeId, at],
    );
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Points','ACTIVE',$3,$3)`,
      [programId, tenantId, at],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,
        effective_from,expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [programVersionId, tenantId, programId, at],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,
        created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenantId, programVersionId, { type: 'FIXED_POINTS', units: 1 }, at],
    );
    await withTenantTransaction(runtime, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        programVersionId,
        at,
      ]),
    );
    await owner.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,
        created_at,updated_at,closed_at)
       VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [customerId, customer.subject, customer.verifiedEmail, at],
    );
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at,
        suspended_at,closed_at,reactivated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [membershipId, tenantId, customerId, at],
    );
    await owner.query(
      `INSERT INTO loyalty_account(id,tenant_id,membership_id,program_id,unit,balance,version,
        created_at,updated_at)
       VALUES($1,$2,$3,$4,'POINTS',0,0,$5,$5)`,
      [accountId, tenantId, membershipId, programId, at],
    );
    await ledger.transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId,
          entryKind: 'CREDIT',
          quantity: 5n,
          sourceKey: `${prefix}:credit`,
          occurredAt: at,
          recordedAt: at,
        }),
      ),
    );
    const created = await rewards.create({
      tenantId,
      idempotencyKey: randomUUID(),
      actorRef: 'staff:test',
      requestId: randomUUID(),
      programId,
      name: 'Café API',
      unit: 'POINTS',
      description: 'Parcours réel contrôleur vers PostgreSQL',
      costUnits: 5n,
      conditions: { kind: 'ALWAYS' },
    });
    rewardId = created.result.reward.id;
    rewardVersionId = created.result.versions[0]!.id;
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
      reason: 'API integration fixture',
    });
    const grantedAt = new Date();
    grantId = (
      await grants.grant({
        tenantId,
        membershipId,
        rewardVersionId,
        sourceType: 'FID37_API_CONSUMPTION',
        sourceRef: randomUUID(),
        grantedAt,
        expiresAt: new Date(grantedAt.getTime() + 60 * 60 * 1000),
        idempotencyKey: randomUUID(),
        actorRef: 'internal:test',
        requestId: randomUUID(),
      })
    ).result.id;

    const reserve = new ReserveReward(gateway);
    const cancel = new CancelRedemption(gateway);
    const fulfill = new FulfillRedemption(gateway);
    const get = new GetCustomerRedemption(gateway);
    const list = new ListCustomerRedemptions(gateway);
    const operations: RedemptionOperations = {
      reserve: (command) => reserve.execute(command),
      cancel: (command) => cancel.execute(command),
      fulfill: (command) => fulfill.execute(command),
      redeemAtCounter: (command) => gateway.redeemAtCounter(command),
      get: (currentCustomerId, currentMembershipId, id) =>
        get.execute(currentCustomerId, currentMembershipId, id),
      list: (currentCustomerId, currentMembershipId, page) =>
        list.execute(currentCustomerId, currentMembershipId, page),
    };
    const customerSessions: CustomerSessions = {
      current: async (identity) => {
        await sessions.assertActive(identity);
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
    sessions.register('fid36-real-token', customer.subject, 'Customer', 'customer');
    sessions.register('fid37-staff-token', staffSubject, 'Cashier API', 'staff');
    const app = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions,
      redemptionOperations: operations,
    });
    await app.init();
    server = app.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    close = () => app.close();
  });

  afterAll(async () => {
    await close();
    await Promise.all([runtime.end(), owner.end()]);
  });

  it('creates, replays, reads and cancels through the real use cases and PostgreSQL', async () => {
    const intentKey = randomUUID();
    const idempotencyKey = randomUUID();
    const request = {
      method: 'POST' as const,
      url: `/v1/me/memberships/${membershipId}/redemptions`,
      headers: {
        authorization: 'Bearer fid36-real-token',
        'idempotency-key': idempotencyKey,
      },
      payload: { rewardVersionId, storeId, intentKey },
    };
    const created = await server.inject(request);
    expect(created.statusCode).toBe(201);
    const createdBody = created.json<{ redemptionId: string; intentKey: string }>();
    expect(createdBody.intentKey).toBe(intentKey);

    const replay = await server.inject(request);
    expect(replay.statusCode).toBe(201);
    expect(replay.json<{ redemptionId: string }>().redemptionId).toBe(createdBody.redemptionId);

    const list = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/redemptions`,
      headers: { authorization: 'Bearer fid36-real-token' },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json<{ items: { redemptionId: string }[] }>().items).toEqual([
      expect.objectContaining({ redemptionId: createdBody.redemptionId }),
    ]);

    const detail = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/redemptions/${createdBody.redemptionId}`,
      headers: { authorization: 'Bearer fid36-real-token' },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      redemptionId: createdBody.redemptionId,
      status: 'RESERVED',
      costUnits: '5',
    });

    const cancelled = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipId}/redemptions/${createdBody.redemptionId}/cancellation`,
      headers: {
        authorization: 'Bearer fid36-real-token',
        'idempotency-key': randomUUID(),
      },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({
      redemptionId: createdBody.redemptionId,
      status: 'CANCELLED',
    });

    const proof = await owner.query<{
      redemptions: string;
      holds: string;
      stock: string;
      reserved_events: string;
      cancelled_events: string;
    }>(
      `SELECT
        (SELECT count(*)::text FROM redemption WHERE id=$1) redemptions,
        (SELECT count(*)::text FROM loyalty_hold h JOIN redemption r ON r.hold_id=h.id
          WHERE r.id=$1 AND h.status='RELEASED') holds,
        (SELECT reserved_quantity::text FROM reward_store_stock
          WHERE tenant_id=$2 AND reward_id=$3 AND store_id=$4) stock,
        (SELECT count(*)::text FROM outbox_event
          WHERE aggregate_id=$1 AND event_type='redemption.reserved') reserved_events,
        (SELECT count(*)::text FROM outbox_event
          WHERE aggregate_id=$1 AND event_type='redemption.cancelled') cancelled_events`,
      [createdBody.redemptionId, tenantId, rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({
      redemptions: '1',
      holds: '1',
      stock: '0',
      reserved_events: '1',
      cancelled_events: '1',
    });
  });

  it('authorizes Staff by store and fulfills through controller, use case and PostgreSQL', async () => {
    const reserved = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipId}/redemptions`,
      headers: {
        authorization: 'Bearer fid36-real-token',
        'idempotency-key': randomUUID(),
      },
      payload: { rewardVersionId, storeId, grantId, intentKey: randomUUID() },
    });
    expect(reserved.statusCode).toBe(201);
    const body = reserved.json<{ redemptionId: string; fulfillmentNonce: string }>();
    expect(body.fulfillmentNonce).toMatch(/^[A-Za-z0-9_-]{32}$/u);

    const forbidden = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/stores/${otherStoreId}/redemptions/fulfillment`,
      headers: {
        authorization: 'Bearer fid37-staff-token',
        'idempotency-key': randomUUID(),
      },
      payload: { nonce: body.fulfillmentNonce },
    });
    expect(forbidden.statusCode).toBe(403);

    const request = {
      method: 'POST' as const,
      url: `/v1/tenants/${tenantId}/stores/${storeId}/redemptions/fulfillment`,
      headers: {
        authorization: 'Bearer fid37-staff-token',
        'idempotency-key': randomUUID(),
      },
      payload: { nonce: body.fulfillmentNonce },
    };
    const fulfilled = await server.inject(request);
    expect(fulfilled.statusCode).toBe(200);
    expect(fulfilled.json()).toMatchObject({
      redemptionId: body.redemptionId,
      status: 'EXPIRED',
      redemptionState: 'FULFILLED',
      fulfillmentNonce: null,
    });
    const proof = await owner.query<{ debits: string; events: string; stock: string }>(
      `SELECT
       (SELECT count(*)::text FROM ledger_entry
         WHERE tenant_id=$1 AND source_key='redemption:'||$2::text) debits,
       (SELECT count(*)::text FROM outbox_event
         WHERE aggregate_id=$2::uuid AND event_type='redemption.fulfilled') events,
       (SELECT reserved_quantity::text||':'||remaining_quantity::text
         FROM reward_store_stock WHERE tenant_id=$1 AND reward_id=$3 AND store_id=$4) stock`,
      [tenantId, body.redemptionId, rewardId, storeId],
    );
    expect(proof.rows[0]).toEqual({ debits: '1', events: '1', stock: '0:0' });

    const customerGrants = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipId}/reward-grants`,
      headers: { authorization: 'Bearer fid36-real-token' },
    });
    expect(customerGrants.statusCode).toBe(200);
    expect(
      customerGrants.json<{ items: Array<{ grantId: string; consumed?: boolean }> }>(),
    ).toMatchObject({
      items: [expect.objectContaining({ grantId, consumed: true })],
    });
  });
});
