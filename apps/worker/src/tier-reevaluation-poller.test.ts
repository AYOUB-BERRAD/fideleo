import { describe, expect, it, vi } from 'vitest';
import { TierReevaluationPoller } from './tier-reevaluation-poller';

describe('TierReevaluationPoller', () => {
  it('processes a bounded batch at the supplied time', async () => {
    const processDue = vi.fn().mockResolvedValue({ claimed: 2, changed: 1 });
    const now = new Date('2026-09-26T12:00:00.000Z');
    const poller = new TierReevaluationPoller({ processDue }, 25, () => now);

    await expect(poller.processOnce()).resolves.toEqual({ claimed: 2, changed: 1 });
    expect(processDue).toHaveBeenCalledOnce();
    expect(processDue).toHaveBeenCalledWith(now, 25);
  });
});
