import type {
  LoyaltyAdjustmentCommandGateway,
  LoyaltyAdjustmentResult,
  RecordLoyaltyAdjustmentCommand,
} from '@fideleo/domain';

export type {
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

  findActivityStore(tenantId: string, activityId: string): Promise<string | null> {
    return this.gateway.findActivityStore(tenantId, activityId);
  }
}
