import {
  MembershipError,
  type BusinessMembershipProfile,
  type Customer,
  type Membership,
  type MembershipCursor,
  type MembershipPage,
  type MembershipRepository,
} from '@fideleo/domain';

export interface MembershipUseCaseDependencies {
  repository: MembershipRepository;
  newId: () => string;
  now: () => Date;
}

function notFound(): MembershipError {
  return new MembershipError('MEMBERSHIP_NOT_FOUND', 'Membership was not found in this scope.');
}

export class JoinMembership {
  constructor(private readonly dependencies: MembershipUseCaseDependencies) {}

  async execute(tenantId: string, customer: Customer): Promise<Membership> {
    if (customer.status !== 'ACTIVE') {
      throw new MembershipError(
        'MEMBERSHIP_JOIN_UNAVAILABLE',
        'A closed Customer cannot create or reactivate a Membership.',
      );
    }
    const membership = await this.dependencies.repository.join({
      id: this.dependencies.newId(),
      tenantId,
      customerId: customer.id,
      now: this.dependencies.now(),
    });
    if (!membership) {
      throw new MembershipError(
        'MEMBERSHIP_JOIN_UNAVAILABLE',
        'The selected tenant does not currently accept Membership joins.',
      );
    }
    return membership;
  }
}

export class ListMyMemberships {
  constructor(private readonly repository: MembershipRepository) {}

  execute(
    customer: Customer,
    page: { limit: number; cursor: MembershipCursor | null },
  ): Promise<MembershipPage> {
    return this.repository.listForCustomer(customer.id, page);
  }
}

export class CloseMyMembership {
  constructor(private readonly dependencies: MembershipUseCaseDependencies) {}

  async execute(customer: Customer, membershipId: string): Promise<Membership> {
    const membership = await this.dependencies.repository.closeForCustomer(
      customer.id,
      membershipId,
      this.dependencies.now(),
    );
    if (!membership) throw notFound();
    return membership;
  }
}

export class GetBusinessMembership {
  constructor(private readonly repository: MembershipRepository) {}

  async execute(tenantId: string, membershipId: string): Promise<BusinessMembershipProfile> {
    const profile = await this.repository.findForTenant(tenantId, membershipId);
    if (!profile) throw notFound();
    return profile;
  }
}

export class SuspendBusinessMembership {
  constructor(private readonly dependencies: MembershipUseCaseDependencies) {}

  async execute(tenantId: string, membershipId: string): Promise<Membership> {
    const membership = await this.dependencies.repository.suspendForTenant(
      tenantId,
      membershipId,
      this.dependencies.now(),
    );
    if (!membership) throw notFound();
    if (membership.status === 'CLOSED') {
      throw new MembershipError(
        'MEMBERSHIP_CLOSED',
        'Business cannot modify a voluntarily closed Membership.',
      );
    }
    return membership;
  }
}

export class ActivateBusinessMembership {
  constructor(private readonly dependencies: MembershipUseCaseDependencies) {}

  async execute(tenantId: string, membershipId: string): Promise<Membership> {
    const membership = await this.dependencies.repository.activateForTenant(
      tenantId,
      membershipId,
      this.dependencies.now(),
    );
    if (!membership) throw notFound();
    if (membership.status === 'CLOSED') {
      throw new MembershipError(
        'MEMBERSHIP_CLOSED',
        'Only the Customer can rejoin a voluntarily closed Membership.',
      );
    }
    return membership;
  }
}

export function decodeMembershipCursor(value: string | undefined): MembershipCursor | null {
  if (value === undefined) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('createdAt' in decoded) ||
      typeof decoded.createdAt !== 'string' ||
      !('id' in decoded) ||
      typeof decoded.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        decoded.id,
      )
    ) {
      throw new Error();
    }
    const createdAt = new Date(decoded.createdAt);
    if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== decoded.createdAt) {
      throw new Error();
    }
    return { createdAt, id: decoded.id };
  } catch {
    throw new MembershipError('MEMBERSHIP_INVALID', 'Membership cursor is invalid.');
  }
}
