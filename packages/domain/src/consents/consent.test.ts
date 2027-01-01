import { describe, expect, it } from 'vitest';
import {
  currentConsentPolicies,
  currentConsentPolicy,
  reconstituteConsentDecision,
} from './consent';

describe('marketing consent decisions', () => {
  it('publishes the current policy without requiring a caller-owned version', () => {
    expect(currentConsentPolicies()).toEqual([
      {
        channel: 'EMAIL',
        version: 'email-marketing-v1',
        text: 'J’accepte de recevoir par e-mail les communications marketing de ce commerçant.',
      },
      {
        channel: 'WALLET',
        version: 'wallet-marketing-v1',
        text: 'J’accepte de recevoir sur ma carte Wallet les messages de ce commerçant, dont un message pour mon anniversaire.',
      },
    ]);
  });

  it('uses the single justified V1 EMAIL policy and rejects a stale presented version', () => {
    expect(currentConsentPolicy('EMAIL', 'email-marketing-v1')).toMatchObject({
      channel: 'EMAIL',
      version: 'email-marketing-v1',
    });
    expect(() => currentConsentPolicy('EMAIL', 'email-marketing-v0')).toThrowError(
      expect.objectContaining({ code: 'CONSENT_POLICY_VERSION_MISMATCH' }),
    );
  });

  it('accepts the Arabic WALLET text as its own version, only on the WALLET channel', () => {
    expect(currentConsentPolicy('WALLET', 'wallet-marketing-v1-ar')).toEqual({
      channel: 'WALLET',
      version: 'wallet-marketing-v1-ar',
      text: 'أوافق على تلقي رسائل هذا التاجر على بطاقتي في Wallet، ومنها رسالة بمناسبة عيد ميلادي.',
    });
    expect(() => currentConsentPolicy('EMAIL', 'wallet-marketing-v1-ar')).toThrowError(
      expect.objectContaining({ code: 'CONSENT_POLICY_VERSION_MISMATCH' }),
    );
  });

  it('accepts the darija WALLET text as its own version (FID-106)', () => {
    expect(currentConsentPolicy('WALLET', 'wallet-marketing-v1-ary')).toEqual({
      channel: 'WALLET',
      version: 'wallet-marketing-v1-ary',
      text: 'كنقبل توصلني على الكارط ديالي فـ Wallet الميساجات ديال هاد المحل، ومنها ميساج فعيد الميلاد ديالي.',
    });
    expect(() => currentConsentPolicy('EMAIL', 'wallet-marketing-v1-ary')).toThrowError(
      expect.objectContaining({ code: 'CONSENT_POLICY_VERSION_MISMATCH' }),
    );
  });

  it('reconstitutes an explicit append-only decision with auditable text and sequence', () => {
    const decision = reconstituteConsentDecision({
      id: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
      tenantId: '7755b135-2f6a-448d-a1d9-dff079678913',
      membershipId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
      channel: 'EMAIL',
      decision: 'DENIED',
      policyVersion: 'email-marketing-v1',
      policyText: 'Texte présenté.',
      source: 'CUSTOMER_APP',
      decisionSequence: '2',
      recordedAt: new Date('2026-09-15T12:00:00.000Z'),
    });
    expect(decision).toMatchObject({ decision: 'DENIED', decisionSequence: '2' });
  });
});
