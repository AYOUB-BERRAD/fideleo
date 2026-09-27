import {
  validateChallengeDefinitions,
  type ChallengeDefinition,
  type ChallengeGateway,
} from '@fideleo/domain';

export class ListChallengeDefinitions {
  constructor(private readonly gateway: ChallengeGateway) {}
  execute(tenantId: string, programId: string, versionId: string) {
    return this.gateway.listDefinitions(tenantId, programId, versionId);
  }
}

export class ReplaceChallengeDefinitions {
  constructor(private readonly gateway: ChallengeGateway) {}
  execute(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    challenges: readonly ChallengeDefinition[];
  }) {
    validateChallengeDefinitions(input.challenges);
    return this.gateway.replaceDefinitions(input);
  }
}

export class GetBusinessMembershipChallenges {
  constructor(private readonly gateway: ChallengeGateway) {}
  execute(tenantId: string, membershipId: string, asOf: Date) {
    return this.gateway.getBusiness(tenantId, membershipId, asOf);
  }
}

export class GetCustomerMembershipChallenges {
  constructor(private readonly gateway: ChallengeGateway) {}
  execute(customerId: string, membershipId: string, asOf: Date) {
    return this.gateway.getCustomer(customerId, membershipId, asOf);
  }
}
