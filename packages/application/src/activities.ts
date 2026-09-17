import type {
  ActivityCommandGateway,
  ActivityResult,
  LoyaltyUnit,
  RecordActivityCommand,
} from '@fideleo/domain';

export type {
  ActivityCommandGateway,
  ActivityResult,
  RecordActivityCommand,
} from '@fideleo/domain';

export class RecordActivity {
  constructor(private readonly gateway: ActivityCommandGateway) {}

  execute(command: RecordActivityCommand): Promise<{ replayed: boolean; result: ActivityResult }> {
    return this.gateway.record(command);
  }
}

export class ExplainHistoricalActivityEarning {
  constructor(private readonly gateway: ActivityCommandGateway) {}

  execute(
    tenantId: string,
    activityId: string,
  ): Promise<{ unit: LoyaltyUnit; earnedQuantity: string }> {
    return this.gateway.explainHistorical(tenantId, activityId);
  }
}
