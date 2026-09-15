import {
  createCustomerQrToken,
  CustomerQrError,
  type Customer,
  type CustomerQrRepository,
  type QrResolution,
} from '@fideleo/domain';
import { createHash, randomBytes } from 'node:crypto';

export const CUSTOMER_QR_TOKEN_BYTES = 24;
export const CUSTOMER_QR_TOKEN_LENGTH = 32;
export const CUSTOMER_QR_TOKEN_TTL_MS = 60_000;
export const QR_OPERATION_CONTEXT_TTL_MS = 180_000;
export const customerQrTokenPattern = /^[A-Za-z0-9_-]{32}$/u;

export interface CustomerQrDependencies {
  repository: CustomerQrRepository;
  newId: () => string;
  now: () => Date;
  generateToken?: () => string;
  hashToken?: (token: string) => string;
}

function sha256(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateCustomerQrToken(): string {
  return randomBytes(CUSTOMER_QR_TOKEN_BYTES).toString('base64url');
}

export interface IssuedCustomerQrToken {
  token: string;
  expiresAt: Date;
}

export class IssueCustomerQrToken {
  constructor(private readonly dependencies: CustomerQrDependencies) {}

  async execute(customer: Customer): Promise<IssuedCustomerQrToken> {
    const issuedAt = this.dependencies.now();
    const expiresAt = new Date(issuedAt.getTime() + CUSTOMER_QR_TOKEN_TTL_MS);
    const token = (this.dependencies.generateToken ?? generateCustomerQrToken)();
    if (!customerQrTokenPattern.test(token)) {
      throw new CustomerQrError(
        'QR_STATE_INVALID',
        'QR token generator returned an invalid token.',
      );
    }
    const record = createCustomerQrToken({
      id: this.dependencies.newId(),
      customer,
      tokenHash: (this.dependencies.hashToken ?? sha256)(token),
      issuedAt,
      expiresAt,
    });
    await this.dependencies.repository.issueForCustomer(record);
    return { token, expiresAt };
  }
}

export class RevokeCustomerQrTokens {
  constructor(private readonly dependencies: Pick<CustomerQrDependencies, 'repository' | 'now'>) {}

  execute(customer: Customer): Promise<number> {
    return this.dependencies.repository.revokeForCustomer(customer.id, this.dependencies.now());
  }
}

export class ResolveCustomerQrToken {
  constructor(private readonly dependencies: CustomerQrDependencies) {}

  async execute(input: {
    token: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
  }): Promise<QrResolution> {
    if (!customerQrTokenPattern.test(input.token)) {
      throw new CustomerQrError('QR_TOKEN_INVALID', 'The QR token is invalid.');
    }
    const now = this.dependencies.now();
    const resolution = await this.dependencies.repository.consumeForResolution({
      tokenHash: (this.dependencies.hashToken ?? sha256)(input.token),
      tenantId: input.tenantId,
      storeId: input.storeId,
      staffMembershipId: input.staffMembershipId,
      resolutionId: this.dependencies.newId(),
      now,
      expiresAt: new Date(now.getTime() + QR_OPERATION_CONTEXT_TTL_MS),
    });
    if (!resolution) {
      throw new CustomerQrError('QR_TOKEN_INVALID', 'The QR token is invalid.');
    }
    return resolution;
  }
}
