import { TierReevaluationConflictError } from '@fideleo/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TierReevaluationPoller } from './tier-reevaluation-poller';

describe('TierReevaluationPoller', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('processes a bounded batch at the supplied time', async () => {
    const processDue = vi.fn().mockResolvedValue({ claimed: 2, changed: 1 });
    const now = new Date('2026-09-26T12:00:00.000Z');
    const poller = new TierReevaluationPoller({ processDue }, 25, { now: () => now });

    await expect(poller.processOnce()).resolves.toEqual({ claimed: 2, changed: 1 });
    expect(processDue).toHaveBeenCalledOnce();
    expect(processDue).toHaveBeenCalledWith(now, 25);
  });

  it('waits after each rolled-back batch and resumes on a later poll with a fresh clock', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const processDue = vi
      .fn()
      .mockRejectedValueOnce(new TierReevaluationConflictError())
      .mockRejectedValueOnce(new TierReevaluationConflictError())
      .mockResolvedValue({ claimed: 2, changed: 1 });
    const poller = new TierReevaluationPoller({ processDue }, 25, { retryDelayMs: 250 });
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let finished = false;
      const pending = poller.processOnce().then((result) => {
        finished = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(249);
      expect(finished).toBe(false);
      expect(processDue).toHaveBeenCalledTimes(attempt);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ claimed: 0, changed: 0 });
    }
    await expect(poller.processOnce()).resolves.toEqual({ claimed: 2, changed: 1 });
    expect(processDue).toHaveBeenCalledTimes(3);
    expect(processDue.mock.calls[2]![0].getTime() - processDue.mock.calls[0]![0].getTime()).toBe(
      500,
    );
    expect(warn.mock.calls).toEqual([
      ['{"code":"TIER_REEVALUATION_CONFLICT","status":"retry_pending"}'],
      ['{"code":"TIER_REEVALUATION_CONFLICT","status":"retry_pending"}'],
    ]);
  });

  it('propagates non-transient failures instead of hiding them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failure = new Error('permanent failure');
    const poller = new TierReevaluationPoller(
      { processDue: vi.fn().mockRejectedValue(failure) },
      25,
    );
    await expect(poller.processOnce()).rejects.toBe(failure);
    expect(warn).not.toHaveBeenCalled();
  });
});
