import { describe, expect, it } from 'vitest';
import { isoDateTime } from './scalars';

describe('isoDateTime', () => {
  it.each([
    '2026-01-01T10:00Z',
    '2026-01-01T10:00:00Z',
    '2026-01-01T10:00:00.123Z',
    '2026-01-01T10:00:00+02:00',
    '2026-01-01T10:00:00+0200',
    '2024-02-29T00:00:00Z',
  ])('keeps accepting %s with offsets', (value) =>
    expect(isoDateTime().safeParse(value).success).toBe(true),
  );

  it.each(['2026-01-01', '2026-01-01T10Z', '2025-02-29T00:00:00Z', '2026-01-01T24:00:00Z', ''])(
    'rejects %s',
    (value) => expect(isoDateTime().safeParse(value).success).toBe(false),
  );

  it('accepts only Z when offsets are disabled', () => {
    expect(isoDateTime({ offset: false }).safeParse('2026-01-01T10:00:00Z').success).toBe(true);
    expect(isoDateTime({ offset: false }).safeParse('2026-01-01T10:00:00+01:00').success).toBe(
      false,
    );
  });
});
