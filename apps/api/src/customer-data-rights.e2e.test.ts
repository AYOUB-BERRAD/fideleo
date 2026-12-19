import type {
  ConsentDecision,
  Customer,
  CustomerDataExport,
  CustomerExportGrant,
  Membership,
} from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { AuthenticatedIdentity } from './authentication';
import type { CustomerAuthenticationResult, CustomerSessions } from './customer-sessions';
import type { CustomerDataRightsOperations } from './customer-data-rights.controller';

const timestamp = new Date('2026-09-15T12:00:00.000Z');
const customerX: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'provider-subject-x',
  verifiedEmail: 'customer-x@example.test',
  emailVerifiedAt: timestamp,
  status: 'ACTIVE',
  createdAt: timestamp,
  updatedAt: timestamp,
  closedAt: null,
};
const customerY = {
  id: '9921a02f-9dc6-49de-b4d4-64c9005f30f9',
  email: 'customer-y@example.test',
  subject: 'provider-subject-y',
  membershipId: '8cb5f0f8-f9d5-4682-a311-b79d0ea8082c',
  consentId: '2af0f74e-96d0-4b0e-a957-a4abef2cb647',
};
const exportId = 'cbba852b-57e1-4ad0-b995-554d2a87db7a';
const tenantA = '7755b135-2f6a-448d-a1d9-dff079678913';
const tenantB = '66fa6de1-cdbe-4349-a97d-935e8ccad54a';

function membership(id: string, tenantId: string): Membership {
  return {
    id,
    tenantId,
    customerId: customerX.id,
    status: 'ACTIVE',
    createdAt: timestamp,
    updatedAt: timestamp,
    suspendedAt: null,
    closedAt: null,
    reactivatedAt: null,
  };
}

function decision(id: string, tenantId: string, membershipId: string): ConsentDecision {
  return {
    id,
    tenantId,
    membershipId,
    channel: 'EMAIL',
    decision: 'GRANTED',
    policyVersion: 'email-marketing-v1',
    policyText: 'Texte canonique sans coordonnée personnelle.',
    source: 'CUSTOMER_APP',
    decisionSequence: '1',
    recordedAt: timestamp,
  };
}

const membershipA = membership('c1e44e07-c0c4-4614-a3ce-f272c1c20b9d', tenantA);
const membershipB = membership('af68d247-4d7b-40c9-a577-eeeb2620a5fe', tenantB);
const exported: CustomerDataExport = {
  schemaVersion: 1,
  exportedAt: timestamp,
  customer: {
    id: customerX.id,
    verifiedEmail: customerX.verifiedEmail,
    emailVerifiedAt: customerX.emailVerifiedAt,
    status: customerX.status,
    createdAt: customerX.createdAt,
    updatedAt: customerX.updatedAt,
    closedAt: customerX.closedAt,
  },
  memberships: [
    {
      membership: membershipA,
      consentHistory: [
        decision('36e7963c-9609-4487-8ec2-4dedabe7a838', tenantA, membershipA.id),
        {
          ...decision('5b0e2f43-8d7a-4c61-9e2b-3f4a5c6d7e81', tenantA, membershipA.id),
          channel: 'WALLET',
          policyVersion: 'wallet-marketing-v1',
          decisionSequence: '1',
        },
      ],
    },
    {
      membership: membershipB,
      consentHistory: [decision('c8f81d30-6979-48bd-b1e1-989326279c9a', tenantB, membershipB.id)],
    },
  ],
};

class DataRightsCustomerSessions implements CustomerSessions {
  constructor(private readonly sessions: FakeSessionAuthenticator) {}

  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Authentication exchange is outside this test.'));
  }

  exchangeCode(): Promise<CustomerAuthenticationResult> {
    return this.unavailable();
  }

  refresh(): Promise<CustomerAuthenticationResult> {
    return this.unavailable();
  }

  async current(identity: AuthenticatedIdentity): Promise<Customer> {
    await this.sessions.assertActive(identity);
    return customerX;
  }

  recover(): Promise<void> {
    return Promise.resolve();
  }

  eraseIdentity(): Promise<void> {
    return Promise.resolve();
  }
}

describe('Customer data rights API', () => {
  const sessions = new FakeSessionAuthenticator();
  const operations: CustomerDataRightsOperations = {
    requestExport: vi.fn(
      async (): Promise<CustomerExportGrant> => ({
        id: exportId,
        customerId: customerX.id,
        issuedAt: timestamp,
        expiresAt: new Date(timestamp.getTime() + 600_000),
      }),
    ),
    downloadExport: vi.fn(async () => exported),
    close: vi.fn(async () => ({
      ...customerX,
      status: 'CLOSED' as const,
      closedAt: timestamp,
    })),
    erase: vi.fn(async () => ({
      ...customerX,
      provider: 'erased',
      subject: `erased:${customerX.id}`,
      verifiedEmail: `erased+${customerX.id}@example.invalid`,
      status: 'CLOSED' as const,
      closedAt: timestamp,
    })),
  };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('customer-x', customerX.subject, 'Customer X', 'customer');
    sessions.register('staff', 'staff-subject', 'Staff', 'staff');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new DataRightsCustomerSessions(sessions),
      customerDataRightsOperations: operations,
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => closeApplication());

  it('creates an authenticated ten-minute grant with no caller-selected Customer', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/me/exports',
      headers: { authorization: 'Bearer customer-x' },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toEqual({
      exportId,
      downloadUrl: `/v1/me/exports/${exportId}`,
      expiresAt: new Date(timestamp.getTime() + 600_000).toISOString(),
    });
    expect(operations.requestExport).toHaveBeenCalledWith(customerX);
  });

  it('returns the exact X payload and recursively excludes Y and all provider or QR secrets', async () => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/me/exports/${exportId}`,
      headers: { authorization: 'Bearer customer-x' },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      schemaVersion: 1,
      exportedAt: timestamp.toISOString(),
      customer: {
        id: customerX.id,
        verifiedEmail: customerX.verifiedEmail,
        emailVerifiedAt: timestamp.toISOString(),
        status: 'ACTIVE',
        createdAt: timestamp.toISOString(),
        updatedAt: timestamp.toISOString(),
        closedAt: null,
      },
      memberships: expect.arrayContaining([
        expect.objectContaining({
          membershipId: membershipA.id,
          tenantId: tenantA,
          // Contrat v1 : EMAIL dans consentHistory, WALLET (FID-88) dans walletConsentHistory.
          consentHistory: [
            expect.objectContaining({
              decisionId: '36e7963c-9609-4487-8ec2-4dedabe7a838',
              channel: 'EMAIL',
            }),
          ],
          walletConsentHistory: [
            {
              decisionId: '5b0e2f43-8d7a-4c61-9e2b-3f4a5c6d7e81',
              decision: 'GRANTED',
              policyVersion: 'wallet-marketing-v1',
              policyText: 'Texte canonique sans coordonnée personnelle.',
              source: 'CUSTOMER_APP',
              sequence: '1',
              recordedAt: timestamp.toISOString(),
            },
          ],
        }),
        expect.objectContaining({ membershipId: membershipB.id, tenantId: tenantB }),
      ]),
    });
    for (const forbidden of [
      customerY.id,
      customerY.email,
      customerY.subject,
      customerY.membershipId,
      customerY.consentId,
      customerX.subject,
      'provider',
      'tokenHash',
      'token_hash',
    ]) {
      expect(response.body).not.toContain(forbidden);
    }
  });

  it('keeps export, closure, and erasure Customer-only and returns minimal lifecycle responses', async () => {
    for (const url of ['/v1/me/exports', '/v1/me/closure', '/v1/me/erasure']) {
      const staff = await server.inject({
        method: 'POST',
        url,
        headers: { authorization: 'Bearer staff' },
      });
      expect(staff.statusCode, staff.body).toBe(401);
    }
    for (const url of ['/v1/me/closure', '/v1/me/erasure']) {
      const response = await server.inject({
        method: 'POST',
        url,
        headers: { authorization: 'Bearer customer-x' },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ status: 'CLOSED' });
      expect(response.body).not.toContain(customerX.verifiedEmail);
    }
  });
});
