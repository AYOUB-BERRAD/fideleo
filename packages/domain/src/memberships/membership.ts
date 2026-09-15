export const membershipStatuses = ['ACTIVE', 'SUSPENDED', 'CLOSED'] as const;
export type MembershipStatus = (typeof membershipStatuses)[number];

export type MembershipErrorCode =
  | 'MEMBERSHIP_CLOSED'
  | 'MEMBERSHIP_INVALID'
  | 'MEMBERSHIP_JOIN_UNAVAILABLE'
  | 'MEMBERSHIP_NOT_FOUND';

export class MembershipError extends Error {
  constructor(
    readonly code: MembershipErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MembershipError';
  }
}

export interface Membership {
  id: string;
  tenantId: string;
  customerId: string;
  status: MembershipStatus;
  createdAt: Date;
  updatedAt: Date;
  suspendedAt: Date | null;
  closedAt: Date | null;
  reactivatedAt: Date | null;
}

export interface MembershipPage {
  items: Membership[];
  nextCursor: string | null;
}

export interface MembershipCursor {
  createdAt: Date;
  id: string;
}

export interface BusinessMembershipProfile {
  membership: Membership;
  verifiedEmail: string | null;
}

function uuid(value: string, field: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    invalid(`${field} must be a UUID.`);
  }
  return value;
}

export interface MembershipRepository {
  join(input: {
    id: string;
    tenantId: string;
    customerId: string;
    now: Date;
  }): Promise<Membership | null>;
  listForCustomer(
    customerId: string,
    page: { limit: number; cursor: MembershipCursor | null },
  ): Promise<MembershipPage>;
  closeForCustomer(customerId: string, membershipId: string, now: Date): Promise<Membership | null>;
  findForTenant(tenantId: string, membershipId: string): Promise<BusinessMembershipProfile | null>;
  suspendForTenant(tenantId: string, membershipId: string, now: Date): Promise<Membership | null>;
  activateForTenant(tenantId: string, membershipId: string, now: Date): Promise<Membership | null>;
}

function invalid(message: string): never {
  throw new MembershipError('MEMBERSHIP_INVALID', message);
}

function validDate(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) invalid(`${field} is invalid.`);
  return new Date(value);
}

function optionalDate(value: Date | null, field: string): Date | null {
  return value === null ? null : validDate(value, field);
}

export function createMembership(input: {
  id: string;
  tenantId: string;
  customerId: string;
  now: Date;
}): Membership {
  const now = validDate(input.now, 'Membership timestamp');
  return {
    id: uuid(input.id, 'Membership identifier'),
    tenantId: uuid(input.tenantId, 'Membership tenant identifier'),
    customerId: uuid(input.customerId, 'Membership Customer identifier'),
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    suspendedAt: null,
    closedAt: null,
    reactivatedAt: null,
  };
}

export function reconstituteMembership(value: Membership): Membership {
  if (!membershipStatuses.includes(value.status)) invalid('Stored Membership status is invalid.');
  const createdAt = validDate(value.createdAt, 'Membership creation timestamp');
  const updatedAt = validDate(value.updatedAt, 'Membership update timestamp');
  const suspendedAt = optionalDate(value.suspendedAt, 'Membership suspension timestamp');
  const closedAt = optionalDate(value.closedAt, 'Membership closure timestamp');
  const reactivatedAt = optionalDate(value.reactivatedAt, 'Membership reactivation timestamp');
  const latestPriorTransition = Math.max(
    createdAt.getTime(),
    suspendedAt?.getTime() ?? 0,
    closedAt?.getTime() ?? 0,
  );

  if (
    updatedAt < createdAt ||
    [suspendedAt, closedAt, reactivatedAt].some((date) => date !== null && date < createdAt) ||
    (value.status === 'SUSPENDED' &&
      (suspendedAt === null || suspendedAt < (reactivatedAt ?? createdAt))) ||
    (value.status === 'CLOSED' && (closedAt === null || closedAt < (reactivatedAt ?? createdAt))) ||
    (value.status === 'ACTIVE' &&
      latestPriorTransition > createdAt.getTime() &&
      (reactivatedAt === null || reactivatedAt.getTime() < latestPriorTransition)) ||
    updatedAt.getTime() < latestPriorTransition ||
    (reactivatedAt !== null && updatedAt < reactivatedAt)
  ) {
    invalid('Stored Membership lifecycle is inconsistent.');
  }

  return {
    ...value,
    id: uuid(value.id, 'Membership identifier'),
    tenantId: uuid(value.tenantId, 'Membership tenant identifier'),
    customerId: uuid(value.customerId, 'Membership Customer identifier'),
    createdAt,
    updatedAt,
    suspendedAt,
    closedAt,
    reactivatedAt,
  };
}

function transitionTime(membership: Membership, now: Date): Date {
  const timestamp = validDate(now, 'Membership transition timestamp');
  if (timestamp < membership.updatedAt)
    invalid('Membership transition precedes its current state.');
  return timestamp;
}

export function suspendMembership(membership: Membership, now: Date): Membership {
  if (membership.status === 'SUSPENDED') return membership;
  if (membership.status === 'CLOSED') {
    throw new MembershipError('MEMBERSHIP_CLOSED', 'A closed Membership cannot be suspended.');
  }
  const timestamp = transitionTime(membership, now);
  return { ...membership, status: 'SUSPENDED', updatedAt: timestamp, suspendedAt: timestamp };
}

export function activateMembership(membership: Membership, now: Date): Membership {
  if (membership.status === 'ACTIVE') return membership;
  if (membership.status === 'CLOSED') {
    throw new MembershipError(
      'MEMBERSHIP_CLOSED',
      'Only the Customer can rejoin a closed Membership.',
    );
  }
  const timestamp = transitionTime(membership, now);
  return { ...membership, status: 'ACTIVE', updatedAt: timestamp, reactivatedAt: timestamp };
}

export function closeMembership(membership: Membership, now: Date): Membership {
  if (membership.status === 'CLOSED') return membership;
  const timestamp = transitionTime(membership, now);
  return { ...membership, status: 'CLOSED', updatedAt: timestamp, closedAt: timestamp };
}

export function rejoinMembership(membership: Membership, now: Date): Membership {
  if (membership.status !== 'CLOSED') return membership;
  const timestamp = transitionTime(membership, now);
  return { ...membership, status: 'ACTIVE', updatedAt: timestamp, reactivatedAt: timestamp };
}
