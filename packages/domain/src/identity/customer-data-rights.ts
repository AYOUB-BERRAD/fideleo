import type { ConsentDecision } from '../consents/consent';
import type { Customer } from './customer';
import type { Membership } from '../memberships/membership';

export const CUSTOMER_EXPORT_TTL_MS = 10 * 60 * 1_000;
export const CUSTOMER_ERASURE_VERSION = 1 as const;
export const CUSTOMER_ERASURE_PROVIDER = 'erased';

export type CustomerDataRightsErrorCode =
  | 'CUSTOMER_CLOSED'
  | 'CUSTOMER_ERASURE_INVALID'
  | 'CUSTOMER_EXPORT_INVALID'
  | 'CUSTOMER_EXPORT_UNAVAILABLE';

export class CustomerDataRightsError extends Error {
  constructor(
    readonly code: CustomerDataRightsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CustomerDataRightsError';
  }
}

export interface CustomerExportGrant {
  id: string;
  customerId: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface CustomerExportMembership {
  membership: Membership;
  consentHistory: ConsentDecision[];
}

export interface CustomerDataExport {
  schemaVersion: 1;
  exportedAt: Date;
  customer: Omit<Customer, 'provider' | 'subject'>;
  memberships: CustomerExportMembership[];
}

export interface CustomerErasureTombstone {
  schemaVersion: 1;
  customerId: string;
  erasedAt: Date;
}

export type CustomerErasureReplayResult =
  | { customerId: string; kind: 'APPLIED' }
  | { customerId: string; kind: 'MISSING' };

export interface CustomerDataRightsRepository {
  createExportGrant(grant: CustomerExportGrant): Promise<CustomerExportGrant | null>;
  downloadExport(input: {
    customerId: string;
    exportId: string;
    now: Date;
  }): Promise<CustomerDataExport | null>;
  closeCustomer(customerId: string, now: Date): Promise<Customer | null>;
  requestErasure(input: {
    id: string;
    customerId: string;
    requestedAt: Date;
  }): Promise<CustomerErasureTombstone | null>;
  applyErasure(input: { id: string; customerId: string }): Promise<Customer | null>;
}

export interface CustomerErasureJournalRepository {
  listAppliedErasures(): Promise<CustomerErasureTombstone[]>;
  replayErasure(
    tombstone: CustomerErasureTombstone,
    ids: { requested: string; applied: string },
  ): Promise<CustomerErasureReplayResult>;
}

export interface PendingCustomerErasureIdentity {
  customerId: string;
  provider: string;
  subject: string;
}

export interface CustomerErasureRecoveryRepository {
  listPendingCustomerErasureIds(): Promise<string[]>;
  resumePendingCustomerErasure(
    input: { customerId: string; appliedEventId: string },
    eraseProviderIdentity: (identity: PendingCustomerErasureIdentity) => Promise<void>,
  ): Promise<'APPLIED' | 'NOT_PENDING'>;
  countPendingCustomerErasures(): Promise<number>;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function erasedCustomerSubject(customerId: string): string {
  if (!uuidPattern.test(customerId)) {
    throw new CustomerDataRightsError(
      'CUSTOMER_ERASURE_INVALID',
      'Customer erasure identifier must be a UUID.',
    );
  }
  return `erased:${customerId.toLowerCase()}`;
}

export function erasedCustomerEmail(customerId: string): string {
  return `erased+${erasedCustomerSubject(customerId).slice('erased:'.length)}@example.invalid`;
}

export function createCustomerExportGrant(input: {
  id: string;
  customer: Customer;
  issuedAt: Date;
}): CustomerExportGrant {
  if (input.customer.status !== 'ACTIVE') {
    throw new CustomerDataRightsError(
      'CUSTOMER_CLOSED',
      'A closed Customer cannot request a new export.',
    );
  }
  if (!uuidPattern.test(input.id) || Number.isNaN(input.issuedAt.getTime())) {
    throw new CustomerDataRightsError(
      'CUSTOMER_EXPORT_INVALID',
      'Customer export grant is invalid.',
    );
  }
  const issuedAt = new Date(input.issuedAt);
  return {
    id: input.id,
    customerId: input.customer.id,
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + CUSTOMER_EXPORT_TTL_MS),
  };
}

export function reconstituteCustomerErasureTombstone(
  value: CustomerErasureTombstone,
): CustomerErasureTombstone {
  if (
    value.schemaVersion !== CUSTOMER_ERASURE_VERSION ||
    !uuidPattern.test(value.customerId) ||
    Number.isNaN(value.erasedAt.getTime())
  ) {
    throw new CustomerDataRightsError(
      'CUSTOMER_ERASURE_INVALID',
      'Customer erasure tombstone is invalid.',
    );
  }
  return {
    schemaVersion: CUSTOMER_ERASURE_VERSION,
    customerId: value.customerId.toLowerCase(),
    erasedAt: new Date(value.erasedAt),
  };
}
