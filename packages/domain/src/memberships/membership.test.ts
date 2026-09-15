import { describe, expect, it } from 'vitest';
import {
  activateMembership,
  closeMembership,
  createMembership,
  reconstituteMembership,
  rejoinMembership,
  suspendMembership,
} from './membership';

const createdAt = new Date('2026-09-15T10:00:00Z');
const membership = () =>
  createMembership({
    id: '6f80b492-298b-4b27-9179-47ed41389b30',
    tenantId: '3623af8c-703c-4ab7-a769-81e7e4d92140',
    customerId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
    now: createdAt,
  });

describe('Membership lifecycle', () => {
  it('creates one active consented relationship', () => {
    expect(membership()).toMatchObject({
      status: 'ACTIVE',
      createdAt,
      suspendedAt: null,
      closedAt: null,
      reactivatedAt: null,
    });
  });

  it('supports explicit suspension and authorized lifting', () => {
    const suspended = suspendMembership(membership(), new Date('2026-09-15T11:00:00Z'));
    const active = activateMembership(suspended, new Date('2026-09-15T12:00:00Z'));
    expect(suspended.status).toBe('SUSPENDED');
    expect(active).toMatchObject({ status: 'ACTIVE', suspendedAt: suspended.updatedAt });
    expect(active.reactivatedAt).toEqual(active.updatedAt);
  });

  it('keeps the same identifier through voluntary closure and explicit rejoin', () => {
    const closed = closeMembership(membership(), new Date('2026-09-15T13:00:00Z'));
    const rejoined = rejoinMembership(closed, new Date('2026-09-15T14:00:00Z'));
    expect(rejoined.id).toBe(closed.id);
    expect(rejoined.status).toBe('ACTIVE');
    expect(rejoined.closedAt).toEqual(closed.closedAt);
    expect(rejoined.reactivatedAt).toEqual(rejoined.updatedAt);
  });

  it('does not let Business reopen a voluntarily closed Membership', () => {
    const closed = closeMembership(membership(), new Date('2026-09-15T13:00:00Z'));
    expect(() => activateMembership(closed, new Date('2026-09-15T14:00:00Z'))).toThrowError(
      expect.objectContaining({ code: 'MEMBERSHIP_CLOSED' }),
    );
  });

  it('rejects inconsistent persisted lifecycle timestamps', () => {
    expect(() =>
      reconstituteMembership({
        ...membership(),
        status: 'SUSPENDED',
        suspendedAt: null,
      }),
    ).toThrowError(expect.objectContaining({ code: 'MEMBERSHIP_INVALID' }));
  });
});
