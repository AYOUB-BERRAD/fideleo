import { describe, expect, it } from 'vitest';
import {
  activationMessage,
  activationState,
  activationWhatsappUrl,
  needsActivation,
} from './activation';

const now = new Date('2026-12-20T10:00:00.000Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

describe('merchant activation follow-up (FID-93)', () => {
  it('gives a new merchant three days before asking for a first customer', () => {
    const base = { activeMembers: 0, lastActivityAt: null };
    expect(activationState({ ...base, createdAt: daysAgo(2) }, now)).toBe('NEW');
    expect(activationState({ ...base, createdAt: daysAgo(3) }, now)).toBe('NO_CUSTOMER');
  });

  it('flags a merchant with customers but no visit for fourteen days', () => {
    const base = { createdAt: daysAgo(60), activeMembers: 12 };
    expect(activationState({ ...base, lastActivityAt: daysAgo(13) }, now)).toBe('ACTIVE');
    expect(activationState({ ...base, lastActivityAt: daysAgo(14) }, now)).toBe('ASLEEP');
    expect(activationState({ ...base, lastActivityAt: null }, now)).toBe('ASLEEP');
  });

  it('does not flag a merchant that signed up a few days ago with its first customer (FID-99)', () => {
    const base = { activeMembers: 1, lastActivityAt: null };
    expect(activationState({ ...base, createdAt: daysAgo(0) }, now)).toBe('NEW');
    expect(activationState({ ...base, createdAt: daysAgo(5) }, now)).toBe('ACTIVE');
    expect(activationState({ ...base, createdAt: daysAgo(14) }, now)).toBe('ASLEEP');
  });

  it('asks to follow up only merchants without customers or visits', () => {
    expect(
      ['NEW', 'NO_CUSTOMER', 'ASLEEP', 'ACTIVE'].map((state) => needsActivation(state as never)),
    ).toEqual([false, true, true, false]);
  });

  it('prefills a WhatsApp message without any customer data', () => {
    const merchant = { tenantName: 'Pressing Mogador', lastActivityAt: '2026-12-01T10:00:00.000Z' };
    expect(activationMessage(merchant, 'NO_CUSTOMER')).toContain('Affiches QR');
    expect(activationMessage(merchant, 'ASLEEP')).toContain('depuis le 1 décembre');
    const url = new URL(activationWhatsappUrl(merchant, 'NO_CUSTOMER'));
    expect(url.origin).toBe('https://wa.me');
    expect(url.searchParams.get('text')).toContain('Pressing Mogador');
  });
});
