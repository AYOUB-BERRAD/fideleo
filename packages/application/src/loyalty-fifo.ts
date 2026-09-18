import type {
  CreateLoyaltyHoldInput,
  HeldLoyaltyPosition,
  LoyaltyHold,
  LoyaltyHoldGateway,
} from '@fideleo/domain';

export class ReserveLoyaltyUnits {
  constructor(private readonly gateway: LoyaltyHoldGateway) {}

  execute(input: CreateLoyaltyHoldInput): Promise<LoyaltyHold> {
    return this.gateway.create(input);
  }
}

export class ReleaseLoyaltyUnits {
  constructor(private readonly gateway: LoyaltyHoldGateway) {}

  execute(tenantId: string, holdId: string): Promise<LoyaltyHold> {
    return this.gateway.release(tenantId, holdId);
  }
}

export class GetLoyaltyPosition {
  constructor(private readonly gateway: LoyaltyHoldGateway) {}

  execute(tenantId: string, accountId: string, at?: Date): Promise<HeldLoyaltyPosition> {
    return this.gateway.position(tenantId, accountId, at);
  }
}
