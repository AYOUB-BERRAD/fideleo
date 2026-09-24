import { describe, expect, it } from 'vitest';
import { decodeCustomerLoyaltyCursor, encodeCustomerLoyaltyCursor } from './customer-loyalty';

describe('Customer loyalty history cursor', () => {
  it('round-trips the stable occurredAt and UUID tuple', () => {
    const value = {
      occurredAt: new Date('2026-09-24T10:00:00.000Z'),
      ledgerEntryId: '00000000-0000-4000-8000-000000000001',
    };
    expect(decodeCustomerLoyaltyCursor(encodeCustomerLoyaltyCursor(value))).toEqual(value);
  });

  it('rejects malformed, incomplete and non-canonical cursors', () => {
    for (const cursor of [
      'not-base64-json',
      Buffer.from(JSON.stringify({ occurredAt: '2026-09-24', ledgerEntryId: 'bad' })).toString(
        'base64url',
      ),
    ]) {
      expect(() => decodeCustomerLoyaltyCursor(cursor)).toThrowError(
        expect.objectContaining({ code: 'CUSTOMER_LOYALTY_INVALID' }),
      );
    }
  });
});
