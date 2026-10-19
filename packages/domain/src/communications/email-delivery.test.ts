import { describe, expect, it } from 'vitest';
import {
  DeterministicEmailDeliverySimulator,
  DisabledEmailDeliveryProvider,
  type EmailDeliveryCommand,
} from './email-delivery';

const command: EmailDeliveryCommand = {
  attemptId: 'attempt',
  providerKey: 'delivery:tenant:campaign:1:membership',
  tenantId: 'tenant',
  campaignId: 'campaign',
  campaignVersion: 1,
  membershipId: 'membership',
};

describe('email delivery provider port', () => {
  it('reconciles an accepted-but-ambiguous send without sending twice', async () => {
    const provider = new DeterministicEmailDeliverySimulator('ACCEPT_THEN_TIMEOUT');
    await expect(provider.send(command)).resolves.toEqual({
      outcome: 'UNKNOWN',
      code: 'SIMULATED_AMBIGUOUS_TIMEOUT',
    });
    await expect(provider.lookup(command)).resolves.toMatchObject({
      outcome: 'OBSERVED',
      status: 'ACCEPTED',
    });
    await expect(provider.send(command)).resolves.toMatchObject({
      outcome: 'OBSERVED',
      status: 'ACCEPTED',
    });
    expect(provider.sendCount(command.providerKey)).toBe(1);
  });

  it('fails closed when no delivery provider is configured', async () => {
    const provider = new DisabledEmailDeliveryProvider();
    await expect(provider.send(command)).resolves.toEqual({
      outcome: 'REJECTED',
      retryable: false,
      code: 'DELIVERY_NOT_CONFIGURED',
    });
  });
});
