import {
  validateStreakRuleDefinitions,
  type StreakGateway,
  type StreakRuleDefinition,
} from '@fideleo/domain';

export class ListStreakRuleDefinitions {
  constructor(private readonly gateway: StreakGateway) {}
  execute(tenantId: string, programId: string, versionId: string) {
    return this.gateway.listDefinitions(tenantId, programId, versionId);
  }
}

export class ReplaceStreakRuleDefinitions {
  constructor(private readonly gateway: StreakGateway) {}
  execute(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    rules: readonly StreakRuleDefinition[];
  }) {
    validateStreakRuleDefinitions(input.rules);
    return this.gateway.replaceDefinitions(input);
  }
}

export class GetBusinessMembershipStreaks {
  constructor(private readonly gateway: StreakGateway) {}
  execute(tenantId: string, membershipId: string, asOf: Date) {
    return this.gateway.getBusiness(tenantId, membershipId, asOf);
  }
}

export class GetCustomerMembershipStreaks {
  constructor(private readonly gateway: StreakGateway) {}
  execute(customerId: string, membershipId: string, asOf: Date) {
    return this.gateway.getCustomer(customerId, membershipId, asOf);
  }
}
