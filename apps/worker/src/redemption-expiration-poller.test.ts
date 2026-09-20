import { describe, expect, it, vi } from 'vitest';
import { RedemptionExpirationPoller } from './redemption-expiration-poller';

describe('RedemptionExpirationPoller', () => {
  it('delegates a bounded PostgreSQL-first batch', async () => {
    const processDue = vi.fn().mockResolvedValue({ claimed: 3, expired: 4 });
    const poller = new RedemptionExpirationPoller({ processDue }, 25);
    await expect(poller.processOnce()).resolves.toEqual({ claimed: 3, expired: 4 });
    expect(processDue).toHaveBeenCalledWith(25);
  });
});
