import type { LoyaltyExpirationProcessor } from '@fideleo/domain';
import { describe, expect, it, vi } from 'vitest';
import { LoyaltyExpirationPoller } from './expiration-poller';

describe('LoyaltyExpirationPoller', () => {
  it('delegates one bounded PostgreSQL-first pass with the captured timestamp', async () => {
    const now = new Date('2030-01-02T03:04:05.000Z');
    const processDue = vi.fn().mockResolvedValue({ claimedAccounts: 2, expirationTranches: 3 });
    const processor: LoyaltyExpirationProcessor = { processDue };
    const poller = new LoyaltyExpirationPoller(processor, 25, () => now);

    await expect(poller.processOnce()).resolves.toEqual({
      claimedAccounts: 2,
      expirationTranches: 3,
    });
    expect(processDue).toHaveBeenCalledOnce();
    expect(processDue).toHaveBeenCalledWith(now, 25);
  });
});
