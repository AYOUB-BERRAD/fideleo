import type {
  CorrectableActivity,
  LoyaltyAdjustmentCommandGateway,
  LoyaltyAdjustmentResult,
  RecordLoyaltyAdjustmentCommand,
} from '@fideleo/domain';

export type {
  CorrectableActivity,
  LoyaltyAdjustmentCommandGateway,
  LoyaltyAdjustmentResult,
  RecordLoyaltyAdjustmentCommand,
} from '@fideleo/domain';

export class RecordLoyaltyAdjustment {
  constructor(private readonly gateway: LoyaltyAdjustmentCommandGateway) {}

  execute(
    command: RecordLoyaltyAdjustmentCommand,
  ): Promise<{ replayed: boolean; result: LoyaltyAdjustmentResult }> {
    return this.gateway.record(command);
  }

  listCorrectableActivities(
    tenantId: string,
    membershipId: string,
    storeIds: readonly string[] | null,
  ): Promise<readonly CorrectableActivity[] | null> {
    return this.gateway.listCorrectableActivities(tenantId, membershipId, storeIds);
  }

  findActivityStore(tenantId: string, activityId: string): Promise<string | null> {
    return this.gateway.findActivityStore(tenantId, activityId);
  }
}
