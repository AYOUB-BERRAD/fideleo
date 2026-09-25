import { describe, expect, it, vi } from 'vitest';
import { PosInboxPoller } from './pos-inbox-poller';

describe('PosInboxPoller', () => {
  it('delegates one bounded durable-inbox drain to the processor', async () => {
    const processOnce = vi
      .fn()
      .mockResolvedValue({ claimed: 1, processed: 1, waiting: 0, retried: 0 });
    const poller = new PosInboxPoller({ processOnce });
    await expect(poller.processOnce()).resolves.toEqual({
      claimed: 1,
      processed: 1,
      waiting: 0,
      retried: 0,
    });
    expect(processOnce).toHaveBeenCalledOnce();
  });
});
