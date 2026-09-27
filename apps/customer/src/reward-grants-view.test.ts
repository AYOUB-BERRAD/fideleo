import { describe, expect, it } from 'vitest';
import { mergeRewardGrantPage, rewardGrantValidityLabel } from './reward-grants-view';

const item = {
  grantId: '00000000-0000-4000-8000-000000000001',
  rewardId: '00000000-0000-4000-8000-000000000002',
  rewardVersionId: '00000000-0000-4000-8000-000000000003',
  rewardVersion: 1,
  name: 'Café',
  description: 'Un café',
  unit: 'POINTS' as const,
  costUnits: '9007199254740993',
  conditions: { kind: 'ALWAYS' as const },
  grantedAt: '2026-09-20T10:00:00Z',
  expiresAt: null,
  validity: 'VALID' as const,
  consumed: false,
};

describe('C10 reward grant view model', () => {
  it('appends the real second page and replaces it on a fresh reload', () => {
    const first = { items: [item], nextCursor: 'page-2' };
    const second = {
      items: [{ ...item, grantId: '00000000-0000-4000-8000-000000000004' }],
      nextCursor: null,
    };
    expect(mergeRewardGrantPage(first, second, true)).toEqual({
      items: [first.items[0], second.items[0]],
      nextCursor: null,
    });
    expect(mergeRewardGrantPage(first, { items: [], nextCursor: null }, false)).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('does not duplicate a grant repeated across two pages', () => {
    const current = { items: [item], nextCursor: 'page-2' };
    const repeated = { items: [item], nextCursor: null };
    expect(mergeRewardGrantPage(current, repeated, true)).toEqual({
      items: [item],
      nextCursor: null,
    });
  });

  it.each([
    ['VALID', 'Droit valide'],
    ['EXPIRED', 'Droit expiré'],
    ['NOT_YET_VALID', 'Droit pas encore valide'],
  ] as const)('renders %s explicitly', (validity, label) => {
    expect(rewardGrantValidityLabel(validity)).toBe(label);
  });

  it('renders a revoked challenge right without widening the stable validity enum', () => {
    expect(rewardGrantValidityLabel('VALID', true)).toBe('Droit révoqué');
  });
});
