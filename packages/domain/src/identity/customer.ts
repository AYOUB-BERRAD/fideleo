export const customerStatuses = ['ACTIVE', 'CLOSED'] as const;
export type CustomerStatus = (typeof customerStatuses)[number];

export type CustomerErrorCode =
  | 'CUSTOMER_CLOSED'
  | 'CUSTOMER_IDENTITY_UNVERIFIED'
  | 'CUSTOMER_STATE_INVALID';

export class CustomerError extends Error {
  constructor(
    readonly code: CustomerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CustomerError';
  }
}

export interface Customer {
  id: string;
  provider: string;
  subject: string;
  verifiedEmail: string;
  emailVerifiedAt: Date;
  status: CustomerStatus;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
}

export interface VerifiedCustomerIdentity {
  provider: string;
  subject: string;
  email: string;
  emailVerified: true;
  verifiedAt: Date;
}

function invalid(message: string): never {
  throw new CustomerError('CUSTOMER_STATE_INVALID', message);
}

function required(value: string, field: string, maximum: number): string {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maximum) invalid(`${field} is invalid.`);
  return normalized;
}

function verifiedEmail(identity: VerifiedCustomerIdentity): string {
  if (identity.emailVerified !== true) {
    throw new CustomerError(
      'CUSTOMER_IDENTITY_UNVERIFIED',
      'The customer email was not verified by the identity provider.',
    );
  }
  const email = required(identity.email, 'Customer verified email', 320).toLowerCase();
  if (!email.includes('@') || Number.isNaN(identity.verifiedAt.getTime())) {
    throw new CustomerError(
      'CUSTOMER_IDENTITY_UNVERIFIED',
      'The customer email verification fact is invalid.',
    );
  }
  return email;
}

function customerId(value: string): string {
  const id = required(value, 'Customer identifier', 36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) {
    return invalid('Customer identifier must be a UUID.');
  }
  return id;
}

export function createCustomer(input: {
  id: string;
  identity: VerifiedCustomerIdentity;
  now: Date;
}): Customer {
  if (Number.isNaN(input.now.getTime())) invalid('Customer timestamp is invalid.');
  return {
    id: customerId(input.id),
    provider: required(input.identity.provider, 'Customer identity provider', 80).toLowerCase(),
    subject: required(input.identity.subject, 'Customer identity subject', 200),
    verifiedEmail: verifiedEmail(input.identity),
    emailVerifiedAt: new Date(input.identity.verifiedAt),
    status: 'ACTIVE',
    createdAt: new Date(input.now),
    updatedAt: new Date(input.now),
    closedAt: null,
  };
}

export function reconstituteCustomer(customer: Customer): Customer {
  const base = createCustomer({
    id: customer.id,
    identity: {
      provider: customer.provider,
      subject: customer.subject,
      email: customer.verifiedEmail,
      emailVerified: true,
      verifiedAt: customer.emailVerifiedAt,
    },
    now: customer.createdAt,
  });
  if (
    !customerStatuses.includes(customer.status) ||
    Number.isNaN(customer.updatedAt.getTime()) ||
    (customer.closedAt !== null && Number.isNaN(customer.closedAt.getTime())) ||
    customer.updatedAt < customer.createdAt ||
    customer.emailVerifiedAt > customer.updatedAt ||
    (customer.status === 'CLOSED') !== Boolean(customer.closedAt) ||
    (customer.closedAt !== null && customer.closedAt < customer.createdAt)
  ) {
    return invalid('Stored customer state is invalid.');
  }
  return {
    ...base,
    status: customer.status,
    updatedAt: new Date(customer.updatedAt),
    closedAt: customer.closedAt ? new Date(customer.closedAt) : null,
  };
}

export interface CustomerRepository {
  resolve(candidate: Customer): Promise<Customer>;
  findByExternalIdentity(provider: string, subject: string): Promise<Customer | null>;
}
