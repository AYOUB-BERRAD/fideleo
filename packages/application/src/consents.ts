import {
  ConsentError,
  CustomerError,
  currentConsentPolicy,
  type ConsentChannel,
  type ConsentDecision,
  type ConsentDecisionValue,
  type ConsentRepository,
  type CurrentConsent,
  type Customer,
} from '@fideleo/domain';

export interface ConsentUseCaseDependencies {
  repository: ConsentRepository;
  newId: () => string;
}

function notFound(): ConsentError {
  return new ConsentError('CONSENT_NOT_FOUND', 'Membership was not found in this Customer scope.');
}

export class RecordMyConsentDecision {
  constructor(private readonly dependencies: ConsentUseCaseDependencies) {}

  async execute(
    customer: Customer,
    membershipId: string,
    command: {
      channel: ConsentChannel;
      decision: ConsentDecisionValue;
      policyVersion: string;
    },
  ): Promise<ConsentDecision> {
    const policy = currentConsentPolicy(command.channel, command.policyVersion);
    const result = await this.dependencies.repository.recordForCustomer({
      id: this.dependencies.newId(),
      customerId: customer.id,
      membershipId,
      channel: command.channel,
      decision: command.decision,
      policyVersion: policy.version,
      policyText: policy.text,
      source: 'CUSTOMER_APP',
    });
    if (result.kind === 'MEMBERSHIP_NOT_FOUND') throw notFound();
    if (result.kind === 'CUSTOMER_CLOSED') {
      throw new CustomerError('CUSTOMER_CLOSED', 'The Customer account is closed.');
    }
    if (result.kind === 'MEMBERSHIP_CLOSED') {
      throw new ConsentError(
        'CONSENT_MEMBERSHIP_CLOSED',
        'A closed Membership cannot receive a new marketing consent decision until rejoin.',
      );
    }
    return result.decision;
  }
}

export class ListMyCurrentConsents {
  constructor(private readonly repository: ConsentRepository) {}

  async execute(customer: Customer, membershipId: string): Promise<CurrentConsent[]> {
    const consents = await this.repository.listCurrentForCustomer(customer.id, membershipId);
    if (!consents) throw notFound();
    return consents;
  }
}

/**
 * FID-9 and campaign senders must call this port immediately before enqueue/send.
 * A missing decision, a non-ACTIVE Membership, or an explicit denial all return false.
 */
export class CanSendMarketingCommunication {
  constructor(private readonly repository: ConsentRepository) {}

  async execute(tenantId: string, membershipId: string, channel: ConsentChannel): Promise<boolean> {
    const current = await this.repository.findCurrentForTenant(tenantId, membershipId, channel);
    return current?.decision === 'GRANTED';
  }
}
