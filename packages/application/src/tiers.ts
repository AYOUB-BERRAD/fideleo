import { validateTierDefinitions, type TierDefinition, type TierGateway } from '@fideleo/domain';

export class ListTierDefinitions {
  constructor(private readonly gateway: TierGateway) {}
  execute(tenantId: string, programId: string, versionId: string) {
    return this.gateway.listDefinitions(tenantId, programId, versionId);
  }
}

export class ReplaceTierDefinitions {
  constructor(private readonly gateway: TierGateway) {}
  execute(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    definitions: readonly TierDefinition[];
  }) {
    validateTierDefinitions(input.definitions);
    return this.gateway.replaceDefinitions(input);
  }
}

export class ReevaluateMembershipTier {
  constructor(private readonly gateway: TierGateway) {}
  execute(input: {
    tenantId: string;
    membershipId: string;
    asOf: Date;
    actorRef: string;
    requestId: string;
  }) {
    return this.gateway.reevaluate(input);
  }
}

export class GetBusinessMembershipTier {
  constructor(private readonly gateway: TierGateway) {}
  execute(tenantId: string, membershipId: string, asOf: Date) {
    return this.gateway.getBusiness(tenantId, membershipId, asOf);
  }
}

export class GetCustomerMembershipTier {
  constructor(private readonly gateway: TierGateway) {}
  execute(customerId: string, membershipId: string, asOf: Date) {
    return this.gateway.getCustomer(customerId, membershipId, asOf);
  }
}
