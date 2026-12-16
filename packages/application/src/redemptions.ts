import {
  isWithdrawalCode,
  RedemptionError,
  type CancelRedemptionCommand,
  type CounterRedemptionCommand,
  type CounterRedemptionGateway,
  type FulfillRedemptionCommand,
  type RedemptionGateway,
  type ReserveRewardCommand,
} from '@fideleo/domain';

export class ReserveReward {
  constructor(private readonly gateway: RedemptionGateway) {}
  execute(command: ReserveRewardCommand) {
    return this.gateway.reserve(command);
  }
}

export class CancelRedemption {
  constructor(private readonly gateway: RedemptionGateway) {}
  execute(command: CancelRedemptionCommand) {
    return this.gateway.cancel(command);
  }
}

export class FulfillRedemption {
  constructor(private readonly gateway: RedemptionGateway) {}
  execute(command: FulfillRedemptionCommand) {
    return this.gateway.fulfill(command);
  }
}

/** Retrait en caisse avec la carte Wallet et le code de retrait (FID-85, ADR-018 proposé). */
export class RedeemAtCounter {
  constructor(private readonly gateway: CounterRedemptionGateway) {}
  execute(command: CounterRedemptionCommand) {
    if (!isWithdrawalCode(command.withdrawalCode))
      throw new RedemptionError('REDEMPTION_INVALID', 'The withdrawal code must be 4 digits.');
    return this.gateway.redeemAtCounter(command);
  }
}

export class GetCustomerRedemption {
  constructor(private readonly gateway: RedemptionGateway) {}
  execute(customerId: string, membershipId: string, redemptionId: string) {
    return this.gateway.getCustomer(customerId, membershipId, redemptionId);
  }
}

export class ListCustomerRedemptions {
  constructor(private readonly gateway: RedemptionGateway) {}
  execute(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: { reservedAt: Date; id: string } | null },
  ) {
    return this.gateway.listCustomer(customerId, membershipId, page);
  }
}

export function decodeRedemptionCursor(
  value: string | undefined,
): { reservedAt: Date; id: string } | null {
  if (value === undefined) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as {
      reservedAt?: unknown;
      id?: unknown;
    };
    if (typeof decoded.reservedAt !== 'string' || typeof decoded.id !== 'string') throw new Error();
    const reservedAt = new Date(decoded.reservedAt);
    if (Number.isNaN(reservedAt.getTime()) || reservedAt.toISOString() !== decoded.reservedAt) {
      throw new Error();
    }
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/iu.test(decoded.id)) throw new Error();
    return { reservedAt, id: decoded.id };
  } catch {
    throw new Error('Redemption cursor is invalid.');
  }
}
