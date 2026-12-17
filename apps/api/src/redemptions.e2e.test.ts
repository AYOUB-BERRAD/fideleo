import type { Customer } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { CustomerSessions } from './customer-sessions';
import type { RedemptionOperations } from './redemptions.controller';

const customerId = '10000000-0000-4000-8000-000000000001';
const membershipId = '10000000-0000-4000-8000-000000000002';
const versionId = '10000000-0000-4000-8000-000000000003';
const storeId = '10000000-0000-4000-8000-000000000004';
const redemptionId = '10000000-0000-4000-8000-000000000005';
const intentKey = '10000000-0000-4000-8000-000000000006';
const at = new Date('2030-01-01T00:00:00.000Z');

describe('Customer Redemptions API', () => {
  const sessions = new FakeSessionAuthenticator();
  const customer: Customer = {
    id: customerId,
    provider: 'workos',
    subject: 'fid36-customer',
    verifiedEmail: 'fid36@example.test',
    emailVerifiedAt: at,
    status: 'ACTIVE',
    createdAt: at,
    updatedAt: at,
    closedAt: null,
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
  const result = {
    id: redemptionId,
    tenantId: '10000000-0000-4000-8000-000000000010',
    membershipId,
    accountId: '10000000-0000-4000-8000-000000000011',
    rewardId: '10000000-0000-4000-8000-000000000012',
    rewardVersionId: versionId,
    stockId: '10000000-0000-4000-8000-000000000013',
    storeId,
    grantId: null,
    holdId: '10000000-0000-4000-8000-000000000014',
    intentKey,
    unit: 'POINTS' as const,
    costUnits: 5n,
    status: 'RESERVED' as const,
    reservedAt: at,
    expiresAt: new Date(at.getTime() + 600_000),
    cancelledAt: null,
    expiredAt: null,
    fulfilledAt: null,
    fulfillmentNonce: '0123456789abcdefghijklmnopqrstuv',
    revision: 1n,
    rewardName: 'Café',
    rewardVersion: 1,
    description: 'Un café',
    conditions: { kind: 'ALWAYS' as const },
    storeName: 'Centre',
  };
  const operations: RedemptionOperations = {
    reserve: vi.fn().mockResolvedValue({ replayed: false, result }),
    cancel: vi.fn().mockResolvedValue({
      replayed: false,
      result: { ...result, status: 'CANCELLED', cancelledAt: at, revision: 2n },
    }),
    fulfill: vi.fn().mockResolvedValue({
      replayed: false,
      result: {
        ...result,
        status: 'FULFILLED',
        fulfilledAt: at,
        fulfillmentNonce: null,
        revision: 2n,
      },
    }),
    redeemAtCounter: vi.fn(),
    get: vi.fn().mockResolvedValue(result),
    list: vi.fn().mockResolvedValue({ items: [result], nextCursor: null }),
  };
  let server: FastifyInstance;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('customer-token', customer.subject, 'Customer', 'customer');
    sessions.register('staff-token', 'fid85-cashier', 'Caisse', 'staff');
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
  afterAll(async () => close());

  it('accepts a server-derived reservation and returns decimal units and the authoritative TTL', async () => {
    const response = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipId}/redemptions`,
      headers: { authorization: 'Bearer customer-token', 'idempotency-key': intentKey },
      payload: { rewardVersionId: versionId, storeId, intentKey },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      redemptionId,
      costUnits: '5',
      status: 'RESERVED',
      reservedAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + 600_000).toISOString(),
    });
    expect(operations.reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId,
        membershipId,
        rewardVersionId: versionId,
        storeId,
        intentKey,
        grantId: null,
      }),
    );
  });

  it('does not accept cost or expiry supplied by the Customer', async () => {
    const response = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipId}/redemptions`,
      headers: { authorization: 'Bearer customer-token', 'idempotency-key': intentKey },
      payload: { rewardVersionId: versionId, storeId, intentKey, costUnits: '0' },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().code).toBe('VALIDATION_FAILED');
  });

  it('validates a counter withdrawal before any store authorization (FID-85)', async () => {
    const tenantId = '10000000-0000-4000-8000-000000000010';
    const url = `/v1/tenants/${tenantId}/stores/${storeId}/redemptions/counter`;
    const unauthenticated = await server.inject({
      method: 'POST',
      url,
      headers: { 'idempotency-key': intentKey },
      payload: { resolutionId: redemptionId, withdrawalCode: '0427' },
    });
    expect(unauthenticated.statusCode).toBe(401);
    for (const payload of [
      { resolutionId: redemptionId, withdrawalCode: '427' },
      { resolutionId: redemptionId, withdrawalCode: '04a7' },
      { resolutionId: redemptionId, withdrawalCode: '0427', rewardVersionId: versionId },
    ]) {
      const response = await server.inject({
        method: 'POST',
        url,
        headers: { authorization: 'Bearer staff-token', 'idempotency-key': intentKey },
        payload,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json().code).toBe('VALIDATION_FAILED');
    }
    expect(operations.redeemAtCounter).not.toHaveBeenCalled();
  });
});
