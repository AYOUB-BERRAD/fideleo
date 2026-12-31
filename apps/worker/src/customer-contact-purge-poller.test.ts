import { describe, expect, it, vi } from 'vitest';
import { CustomerContactPurgePoller } from './customer-contact-purge-poller';

describe('Imported contact purge (FID-107)', () => {
  it('scans every 15 minutes, and again at once after a full batch', async () => {
    let at = Date.parse('2027-01-01T00:00:00.000Z');
    const purgeExpired = vi.fn().mockResolvedValueOnce(1_000).mockResolvedValue(3);
    const poller = new CustomerContactPurgePoller({ purgeExpired }, () => new Date(at));
    await expect(poller.processOnce()).resolves.toBe(1_000);
    await expect(poller.processOnce()).resolves.toBe(3);
    await expect(poller.processOnce()).resolves.toBe(0);
    expect(purgeExpired).toHaveBeenCalledTimes(2);
    at += 15 * 60_000;
    await poller.processOnce();
    expect(purgeExpired).toHaveBeenCalledTimes(3);
  });

  it('retries on the next iteration after a failure', async () => {
    const purgeExpired = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(0);
    const poller = new CustomerContactPurgePoller({ purgeExpired });
    await expect(poller.processOnce()).rejects.toThrow('down');
    await poller.processOnce();
    expect(purgeExpired).toHaveBeenCalledTimes(2);
  });
});
