export type CustomerRequestKind =
  | 'memberships'
  | 'merchants'
  | 'qr'
  | 'catalogue'
  | 'benefits'
  | 'redemptions'
  | 'loyalty'
  | 'engagement'
  | 'mutation'
  | 'profile'
  | 'consents'
  | 'data-rights'
  | 'deeplink';

export interface CustomerRequestToken {
  customerId: string | null;
  kind: CustomerRequestKind;
  membershipGeneration: number;
  membershipId: string;
  requestId: number;
  sessionGeneration: number;
}

export interface CustomerSessionToken {
  customerId: string | null;
  sessionGeneration: number;
}

export class CustomerRequestContext {
  private customerId: string | null = null;
  private membershipGeneration = 0;
  private membershipId = '';
  private requestId = 0;
  private sessionGeneration = 0;

  changeCustomer(customerId: string | null): void {
    this.customerId = customerId;
    this.membershipId = '';
    this.sessionGeneration += 1;
    this.membershipGeneration += 1;
    this.requestId += 1;
  }

  selectMembership(membershipId: string): void {
    this.membershipId = membershipId;
    this.membershipGeneration += 1;
    this.requestId += 1;
  }

  start(kind: CustomerRequestKind): CustomerRequestToken {
    this.requestId += 1;
    return {
      customerId: this.customerId,
      kind,
      membershipGeneration: this.membershipGeneration,
      membershipId: this.membershipId,
      requestId: this.requestId,
      sessionGeneration: this.sessionGeneration,
    };
  }

  snapshotSession(): CustomerSessionToken {
    return {
      customerId: this.customerId,
      sessionGeneration: this.sessionGeneration,
    };
  }

  isSameSession(context: CustomerSessionToken): boolean {
    return (
      context.customerId === this.customerId && context.sessionGeneration === this.sessionGeneration
    );
  }

  isCurrent(context: CustomerRequestToken): boolean {
    return (
      context.customerId === this.customerId &&
      context.membershipId === this.membershipId &&
      context.membershipGeneration === this.membershipGeneration &&
      context.requestId === this.requestId &&
      context.sessionGeneration === this.sessionGeneration
    );
  }
}
