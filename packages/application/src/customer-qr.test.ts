import type { Customer, CustomerQrRepository, QrResolution } from '@fideleo/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  CUSTOMER_QR_TOKEN_LENGTH,
  CUSTOMER_QR_TOKEN_TTL_MS,
  IssueCustomerQrToken,
  generateCustomerQrToken,
  QR_OPERATION_CONTEXT_TTL_MS,
  ResolveCustomerQrToken,
} from './customer-qr';

const now = new Date('2026-09-15T10:00:00.000Z');
const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'customer-subject',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: now,
  status: 'ACTIVE',
  createdAt: now,
  updatedAt: now,
  closedAt: null,
};
const qrValue = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';
const resolution: QrResolution = {
  resolutionId: '6f80b492-298b-4b27-9179-47ed41389b30',
  status: 'MEMBERSHIP_REQUIRED',
  membershipId: null,
  membershipStatus: null,
  expiresAt: new Date(now.getTime() + QR_OPERATION_CONTEXT_TTL_MS),
};

function repository(): CustomerQrRepository {
  return {
    issueForCustomer: vi.fn().mockResolvedValue(undefined),
    revokeForCustomer: vi.fn().mockResolvedValue(1),
    consumeForResolution: vi.fn().mockResolvedValue(resolution),
  };
}

describe('Customer QR application boundary', () => {
  it('generates distinct base64url tokens from 24 CSPRNG bytes', () => {
    const tokens = Array.from({ length: 32 }, generateCustomerQrToken);
    expect(new Set(tokens)).toHaveLength(32);
    expect(tokens.every((value) => value.length === 32 && /^[A-Za-z0-9_-]+$/u.test(value))).toBe(
      true,
    );
  });

  it('issues a compact 192-bit token, persists only its hash, and fixes TTL at 60 seconds', async () => {
    const port = repository();
    const result = await new IssueCustomerQrToken({
      repository: port,
      newId: () => '6f80b492-298b-4b27-9179-47ed41389b30',
      now: () => now,
      generateToken: () => qrValue,
    }).execute(customer);

    expect(qrValue).toHaveLength(CUSTOMER_QR_TOKEN_LENGTH);
    expect(qrValue).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(result).toEqual({
      token: qrValue,
      expiresAt: new Date(now.getTime() + CUSTOMER_QR_TOKEN_TTL_MS),
    });
    expect(port.issueForCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: customer.id,
        tokenHash: '0814df9c69d92e6bb986aa220274c463b9a739a8c6c7a715c68a3298fec10a39',
        issuedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      }),
    );
    expect(
      JSON.stringify((port.issueForCustomer as ReturnType<typeof vi.fn>).mock.calls),
    ).not.toContain(qrValue);
  });

  it('hashes the presented token and creates a separately bounded context', async () => {
    const port = repository();
    await expect(
      new ResolveCustomerQrToken({
        repository: port,
        newId: () => resolution.resolutionId,
        now: () => now,
        generateToken: () => qrValue,
      }).execute({
        token: qrValue,
        tenantId: '3623af8c-703c-4ab7-a769-81e7e4d92140',
        storeId: '18a57075-5e7a-4d50-8f68-233f840fd608',
        staffMembershipId: 'b4ba684d-f36e-499b-8d39-21b85367f235',
      }),
    ).resolves.toEqual(resolution);
    expect(port.consumeForResolution).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenHash: '0814df9c69d92e6bb986aa220274c463b9a739a8c6c7a715c68a3298fec10a39',
        now,
        expiresAt: new Date(now.getTime() + 180_000),
      }),
    );
  });

  it('uses one generic error for unknown, expired, revoked, or consumed tokens', async () => {
    const port = repository();
    (port.consumeForResolution as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(
      new ResolveCustomerQrToken({
        repository: port,
        newId: () => resolution.resolutionId,
        now: () => now,
        generateToken: () => qrValue,
      }).execute({
        token: qrValue,
        tenantId: '3623af8c-703c-4ab7-a769-81e7e4d92140',
        storeId: '18a57075-5e7a-4d50-8f68-233f840fd608',
        staffMembershipId: 'b4ba684d-f36e-499b-8d39-21b85367f235',
      }),
    ).rejects.toMatchObject({ code: 'QR_TOKEN_INVALID' });
  });
});
