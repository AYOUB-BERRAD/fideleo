import type { Customer } from './customer';
import type { MembershipStatus } from '../memberships/membership';

export const qrResolutionStatuses = ['MEMBERSHIP_FOUND', 'MEMBERSHIP_REQUIRED'] as const;
export type QrResolutionStatus = (typeof qrResolutionStatuses)[number];

export class CustomerQrError extends Error {
  constructor(
    readonly code: 'QR_TOKEN_INVALID' | 'QR_STATE_INVALID' | 'QR_SCOPE_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'CustomerQrError';
  }
}

export interface CustomerQrToken {
  id: string;
  customerId: string;
  tokenHash: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface QrResolution {
  resolutionId: string;
  status: QrResolutionStatus;
  membershipId: string | null;
  membershipStatus: MembershipStatus | null;
  expiresAt: Date;
}

export interface CustomerQrRepository {
  issueForCustomer(token: CustomerQrToken): Promise<void>;
  revokeForCustomer(customerId: string, now: Date): Promise<number>;
  consumeForResolution(input: {
    tokenHash: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
    resolutionId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<QrResolution | null>;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function invalid(message: string): never {
  throw new CustomerQrError('QR_STATE_INVALID', message);
}

function uuid(value: string, field: string): string {
  if (!uuidPattern.test(value)) invalid(`${field} must be a UUID.`);
  return value;
}

function date(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) invalid(`${field} must be a valid timestamp.`);
  return new Date(value);
}

export function createCustomerQrToken(input: {
  id: string;
  customer: Customer;
  tokenHash: string;
  issuedAt: Date;
  expiresAt: Date;
}): CustomerQrToken {
  if (input.customer.status !== 'ACTIVE') invalid('A closed Customer cannot issue a QR token.');
  if (!/^[0-9a-f]{64}$/u.test(input.tokenHash)) invalid('QR token hash must be SHA-256 hex.');
  const issuedAt = date(input.issuedAt, 'QR issue timestamp');
  const expiresAt = date(input.expiresAt, 'QR expiry timestamp');
  if (expiresAt <= issuedAt) invalid('QR token expiry must follow issuance.');
  return {
    id: uuid(input.id, 'QR token identifier'),
    customerId: uuid(input.customer.id, 'QR Customer identifier'),
    tokenHash: input.tokenHash,
    issuedAt,
    expiresAt,
  };
}
