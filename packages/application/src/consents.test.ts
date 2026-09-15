import type {
  ConsentDecision,
  ConsentRepository,
  Customer,
  RecordConsentResult,
} from '@fideleo/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  CanSendMarketingCommunication,
  ListMyCurrentConsents,
  RecordMyConsentDecision,
} from './consents';

const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'provider-subject',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: new Date('2026-09-15T10:00:00.000Z'),
  status: 'ACTIVE',
  createdAt: new Date('2026-09-15T10:00:00.000Z'),
  updatedAt: new Date('2026-09-15T10:00:00.000Z'),
  closedAt: null,
};
const decision: ConsentDecision = {
  id: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
  tenantId: '7755b135-2f6a-448d-a1d9-dff079678913',
  membershipId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
  channel: 'EMAIL',
  decision: 'GRANTED',
  policyVersion: 'email-marketing-v1',
  policyText: 'J’accepte de recevoir par e-mail les communications marketing de ce commerçant.',
  source: 'CUSTOMER_APP',
  decisionSequence: '1',
  recordedAt: new Date('2026-09-15T10:00:00.000Z'),
};

function repository(
  result: RecordConsentResult = { kind: 'RECORDED', decision },
): ConsentRepository {
  return {
    recordForCustomer: vi.fn().mockResolvedValue(result),
    listCurrentForCustomer: vi.fn().mockResolvedValue([decision]),
    findCurrentForTenant: vi.fn().mockResolvedValue(decision),
  };
}

describe('consent application boundary', () => {
  it('derives source and exact policy text server-side', async () => {
    const port = repository();
    await new RecordMyConsentDecision({
      repository: port,
      newId: () => decision.id,
    }).execute(customer, decision.membershipId, {
      channel: 'EMAIL',
      decision: 'GRANTED',
      policyVersion: 'email-marketing-v1',
    });
    expect(port.recordForCustomer).toHaveBeenCalledWith({
      id: decision.id,
      customerId: customer.id,
      membershipId: decision.membershipId,
      channel: 'EMAIL',
      decision: 'GRANTED',
      policyVersion: 'email-marketing-v1',
      policyText: decision.policyText,
      source: 'CUSTOMER_APP',
    });
  });

  it('rejects CLOSED Membership writes and preserves customer-scoped reads', async () => {
    await expect(
      new RecordMyConsentDecision({
        repository: repository({ kind: 'MEMBERSHIP_CLOSED' }),
        newId: () => decision.id,
      }).execute(customer, decision.membershipId, {
        channel: 'EMAIL',
        decision: 'DENIED',
        policyVersion: 'email-marketing-v1',
      }),
    ).rejects.toMatchObject({ code: 'CONSENT_MEMBERSHIP_CLOSED' });

    const port = repository();
    await new ListMyCurrentConsents(port).execute(customer, decision.membershipId);
    expect(port.listCurrentForCustomer).toHaveBeenCalledWith(customer.id, decision.membershipId);
  });

  it('rejects a consent write after the Customer becomes CLOSED', async () => {
    await expect(
      new RecordMyConsentDecision({
        repository: repository({ kind: 'CUSTOMER_CLOSED' }),
        newId: () => decision.id,
      }).execute(customer, decision.membershipId, {
        channel: 'EMAIL',
        decision: 'DENIED',
        policyVersion: 'email-marketing-v1',
      }),
    ).rejects.toMatchObject({ code: 'CUSTOMER_CLOSED' });
  });

  it('rechecks PostgreSQL-backed current state at send time and defaults to denied', async () => {
    const granted = repository();
    await expect(
      new CanSendMarketingCommunication(granted).execute(
        decision.tenantId,
        decision.membershipId,
        'EMAIL',
      ),
    ).resolves.toBe(true);

    const absent = repository();
    absent.findCurrentForTenant = vi.fn().mockResolvedValue(null);
    await expect(
      new CanSendMarketingCommunication(absent).execute(
        decision.tenantId,
        decision.membershipId,
        'EMAIL',
      ),
    ).resolves.toBe(false);
  });
});
