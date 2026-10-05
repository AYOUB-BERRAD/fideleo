import { describe, it, expect } from 'vitest';
import { saveCampaignSchema, campaignActionSchema, campaignSchema } from './campaigns';
const draft = {
  name: ' Campagne ',
  channel: 'EMAIL',
  content: { subject: 'Bonjour', body: 'Ligne 1\nLigne 2' },
  segmentId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
  segmentVersion: 1,
  scheduledAt: '2026-10-06T12:00:00+02:00',
};
describe('FID-49 contract boundaries', () => {
  it('normalizes IDs/date and preserves plain text without an HTML renderer', () => {
    expect(saveCampaignSchema.parse(draft)).toMatchObject({
      name: 'Campagne',
      segmentId: draft.segmentId.toLowerCase(),
      scheduledAt: '2026-10-06T10:00:00.000Z',
    });
    expect(
      saveCampaignSchema.parse({
        ...draft,
        content: { subject: 'Preview', body: '<script>alert(1)</script>' },
      }).content.body,
    ).toBe('<script>alert(1)</script>');
  });
  it('rejects delivery, recipient and provider options and arbitrary channels', () => {
    for (const change of [
      { channel: 'SMS' },
      { provider: 'any' },
      { recipientIds: [] },
      { send: true },
      { idempotencyKey: 'inline' },
    ])
      expect(saveCampaignSchema.safeParse({ ...draft, ...change }).success).toBe(false);
    expect(campaignActionSchema.safeParse({ send: true }).success).toBe(false);
  });
  it('bounds content, version and supported instants', () => {
    for (const change of [
      { name: '' },
      { name: 'name\nsecret' },
      { segmentVersion: 0 },
      { segmentVersion: 2147483648 },
      { scheduledAt: 'not-date' },
      { scheduledAt: '0000-01-01T00:00:00Z' },
      { content: { subject: 'a'.repeat(161), body: 'ok' } },
      { content: { subject: 'x', body: 'a'.repeat(10001) } },
      { content: { subject: 'x', body: 'hidden\u0000text' } },
      { content: { subject: 'x', body: 'hidden\u0085text' } },
      { content: { subject: 'x', body: 'hidden\u200btext' } },
    ])
      expect(saveCampaignSchema.safeParse({ ...draft, ...change }).success).toBe(false);
  });
  it('never accepts a sent/delivered status as an internal campaign result', () => {
    const prepared = {
      ...saveCampaignSchema.parse(draft),
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      accessContext: 'a'.repeat(64),
      revision: 4,
      version: 1,
      status: 'PREPARED',
      definition: { version: 1, storeIds: null, rules: [] },
      delivery: 'NOT_CONFIGURED',
      approvedAt: '2026-10-05T09:00:00.000Z',
      audienceAsOf: '2026-10-05T09:00:00.000Z',
      audienceCount: 0,
      preparedAt: '2026-10-06T10:00:00.000Z',
      createdAt: '2026-10-05T08:00:00.000Z',
      updatedAt: '2026-10-06T10:00:00.000Z',
    };
    expect(campaignSchema.safeParse(prepared).success).toBe(true);
    for (const status of ['SENT', 'DELIVERED'])
      expect(campaignSchema.safeParse({ ...prepared, status }).success).toBe(false);
  });
});
