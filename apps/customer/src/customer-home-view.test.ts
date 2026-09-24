import { describe, expect, it } from 'vitest';
import { mergeMembershipPage, mergeMerchantPage, qrTokenIsUsable } from './customer-home-view';

describe('Customer home projections', () => {
  it('deduplicates Membership and merchant pages while preserving the server cursor', () => {
    const membership = {
      membershipId: '00000000-0000-4000-8000-000000000001',
      tenantId: '10000000-0000-4000-8000-000000000001',
      status: 'ACTIVE' as const,
      createdAt: '2026-09-24T08:00:00.000Z',
      updatedAt: '2026-09-24T08:00:00.000Z',
      suspendedAt: null,
      closedAt: null,
      reactivatedAt: null,
    };
    expect(
      mergeMembershipPage(
        { items: [membership], nextCursor: 'old' },
        {
          items: [
            membership,
            { ...membership, membershipId: membership.membershipId.replace(/1$/u, '2') },
          ],
          nextCursor: null,
        },
        true,
      ).items,
    ).toHaveLength(2);

    const merchant = {
      tenantId: membership.tenantId,
      name: 'Atelier',
      programId: '20000000-0000-4000-8000-000000000001',
      programName: 'Fidélité',
      unit: 'POINTS' as const,
      stores: [],
      membershipId: null,
      membershipStatus: null,
    };
    expect(
      mergeMerchantPage(
        { items: [merchant], nextCursor: 'old' },
        { items: [merchant], nextCursor: null },
        true,
      ),
    ).toEqual({ items: [merchant], nextCursor: null });
  });

  it('treats a QR token as invalid exactly at its server expiry', () => {
    const token = {
      token: ['0123456789', 'abcdefghijklmnopqrstuv'].join(''),
      expiresAt: '2026-09-24T08:01:00.000Z',
    };
    expect(qrTokenIsUsable(token, Date.parse('2026-09-24T08:00:59.999Z'))).toBe(true);
    expect(qrTokenIsUsable(token, Date.parse(token.expiresAt))).toBe(false);
    expect(qrTokenIsUsable(null, Date.now())).toBe(false);
  });
});
