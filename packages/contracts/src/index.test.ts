import { describe, expect, it } from 'vitest';
import {
  apiErrorStatuses,
  domainEventRegistry,
  parseCreateStoreRequest,
  parseCreateTenantRequest,
  parseBusinessQrResolutionRequest,
  parseCustomerCodeExchangeRequest,
  parseCustomerRecoveryRequest,
  parseRecordConsentDecisionRequest,
  parseJoinMembershipRequest,
  parseMembershipListQuery,
  parseDomainEvent,
  parseUpdateStoreRequest,
  problemDetailSchema,
  businessQrResolutionResponseSchema,
  businessOperationContextListResponseSchema,
  customerQrTokenResponseSchema,
  customerDataExportResponseSchema,
  customerExportGrantResponseSchema,
  customerLifecycleResponseSchema,
  parseRecordActivityRequest,
  parseLoyaltyAdjustmentRequest,
  createProgramDraftRequestSchema,
  programVersionResponseSchema,
  updateProgramDraftRequestSchema,
  parseCreateRewardRequest,
  parseUpdateRewardStockRequest,
  parseUpdateRewardVersionRequest,
  customerRewardGrantListResponseSchema,
  customerMerchantListResponseSchema,
  parseCustomerMerchantDirectoryQuery,
  parseCustomerLoyaltyHistoryQuery,
  customerLoyaltyResponseSchema,
  parseUpsertPosMemberMappingRequest,
  parseUpsertPosStoreMappingRequest,
  parsePublishMerchantOnboardingRequest,
  parseUpdateMerchantOnboardingRequest,
  parseReplaceTierDefinitionsRequest,
  parseReplaceChallengeDefinitionsRequest,
  parseReplaceStreakRulesRequest,
  parseEngagementSimulationRequest,
} from './index';

describe('FID-45 engagement simulation contracts', () => {
  it('accepts lossless hypotheses and rejects empty or unknown input', () => {
    expect(
      parseEngagementSimulationRequest({
        tier: { qualifyingUnits: '9223372036854775807' },
        challenge: {
          challengeDefinitionId: '00000000-0000-4000-8000-000000000001',
          occurredAt: '2026-10-25T01:30:00.000+02:00',
          activityCount: '2',
          earnedUnits: '25',
        },
        streak: {
          streakRuleId: '00000000-0000-4000-8000-000000000002',
          periods: [{ periodStartLocal: '2026-10-26', success: true }],
        },
      }),
    ).toBeDefined();
    expect(() => parseEngagementSimulationRequest({})).toThrow();
    expect(() =>
      parseEngagementSimulationRequest({ tier: { qualifyingUnits: '1', mutate: true } }),
    ).toThrow();
  });
});

describe('FID-44 streak contracts', () => {
  it('keeps period, int4, bigint, and strict input bounds lossless', () => {
    expect(
      parseReplaceStreakRulesRequest({
        rules: [
          {
            name: 'Trois jours locaux',
            period: 'DAILY',
            timezone: 'America/New_York',
            targetPeriods: 2_147_483_647,
            bonusUnits: '9223372036854775807',
          },
        ],
      }),
    ).toBeDefined();
    expect(() =>
      parseReplaceStreakRulesRequest({
        rules: [
          {
            name: 'Overflow',
            period: 'WEEKLY',
            timezone: 'Europe/Paris',
            targetPeriods: 2_147_483_648,
            bonusUnits: '0',
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      parseReplaceStreakRulesRequest({
        rules: [
          {
            name: 'Unknown field',
            period: 'DAILY',
            timezone: 'UTC',
            targetPeriods: 1,
            bonusUnits: '0',
            forceSuccess: true,
          },
        ],
      }),
    ).toThrow();
  });
});

describe('FID-43 dated challenge contracts', () => {
  const valid = {
    name: 'Deux visites datées',
    metric: 'ACTIVITY_COUNT',
    target: '2',
    startsAt: '2026-01-01T00:00:00.000Z',
    endsAt: '2026-02-01T00:00:00.000Z',
    bonusUnits: '10',
    rewardVersionId: null,
    rewardExpiresAfterDays: null,
  };

  it('keeps periods strict and bigint values lossless', () => {
    expect(parseReplaceChallengeDefinitionsRequest({ challenges: [valid] })).toBeDefined();
    expect(
      parseReplaceChallengeDefinitionsRequest({
        challenges: [
          {
            ...valid,
            startsAt: '2026-01-01T10:00:00.000+02:00',
            endsAt: '2026-01-01T09:00:00.000Z',
          },
        ],
      }),
    ).toBeDefined();
    expect(() =>
      parseReplaceChallengeDefinitionsRequest({
        challenges: [{ ...valid, target: '9223372036854775808' }],
      }),
    ).toThrow();
    expect(() =>
      parseReplaceChallengeDefinitionsRequest({
        challenges: [{ ...valid, endsAt: valid.startsAt }],
      }),
    ).toThrow();
  });
});

describe('FID-42 tier numeric contracts', () => {
  const tier = (rank: number, threshold: string) => ({
    rank,
    name: 'Bounded tier',
    threshold,
    windowDays: 365,
    benefits: [],
  });

  it('matches PostgreSQL bigint and integer bounds', () => {
    expect(
      parseReplaceTierDefinitionsRequest({
        tiers: [tier(2_147_483_647, '9223372036854775807')],
      }),
    ).toBeDefined();
    expect(() =>
      parseReplaceTierDefinitionsRequest({
        tiers: [tier(1, '9223372036854775808')],
      }),
    ).toThrow();
    expect(() =>
      parseReplaceTierDefinitionsRequest({
        tiers: [tier(2_147_483_648, '1')],
      }),
    ).toThrow();
  });
});

describe('FID-74 merchant onboarding contracts', () => {
  const hours = {
    monday: [],
    tuesday: [],
    wednesday: [],
    thursday: [],
    friday: [],
    saturday: [],
    sunday: [],
  };

  it('keeps POINTS/VISITS drafts strict and does not collect a team email', () => {
    expect(
      parseUpdateMerchantOnboardingRequest({
        currentStep: 'PROGRAM',
        draft: {
          store: { name: 'Centre', code: 'centre', timezone: 'UTC', hours },
          program: { mode: 'POINTS', timezone: 'UTC', pointsPerActivity: 10 },
          teamDeferred: true,
        },
      }).draft.program,
    ).toMatchObject({ mode: 'POINTS', pointsPerActivity: 10 });
    expect(
      parseUpdateMerchantOnboardingRequest({
        currentStep: 'PROGRAM',
        draft: { program: { mode: 'VISITS', timezone: 'UTC' } },
      }).draft.program,
    ).toEqual({ mode: 'VISITS', timezone: 'UTC' });
    expect(() =>
      parseUpdateMerchantOnboardingRequest({
        currentStep: 'TEAM',
        draft: { teamDeferred: true, teamEmail: 'owner@example.test' },
      }),
    ).toThrow();
    expect(() =>
      parseUpdateMerchantOnboardingRequest({
        currentStep: 'PROGRAM',
        draft: { program: { mode: 'POINTS', timezone: 'UTC' } },
      }),
    ).toThrow();
    expect(() =>
      parseUpdateMerchantOnboardingRequest({
        currentStep: 'PROGRAM',
        draft: { program: { mode: 'VISITS', timezone: 'UTC', pointsPerActivity: 1 } },
      }),
    ).toThrow();
  });

  it('requires explicit publication confirmation', () => {
    expect(parsePublishMerchantOnboardingRequest({ confirmed: true })).toEqual({
      confirmed: true,
    });
    expect(() => parsePublishMerchantOnboardingRequest({ confirmed: false })).toThrow();
    expect(() =>
      parsePublishMerchantOnboardingRequest({ confirmed: true, implicit: true }),
    ).toThrow();
  });
});

describe('FID-57 POS mapping contracts', () => {
  const tenantId = '7755b135-2f6a-448d-a1d9-dff079678913';
  const connectionId = '318d3f88-9349-4d8e-aee4-d1514c1431e8';
  const targetId = '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8';

  it('accepts only explicit opaque references and internal targets', () => {
    expect(
      parseUpsertPosStoreMappingRequest({
        tenantId,
        connectionId,
        externalStoreRef: 'sim-store-001',
        storeId: targetId,
      }),
    ).toMatchObject({ externalStoreRef: 'sim-store-001' });
    expect(() =>
      parseUpsertPosMemberMappingRequest({
        tenantId,
        connectionId,
        email: 'customer@example.test',
      }),
    ).toThrow();
  });
});

const envelope = {
  eventId: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
  type: 'tenant.created',
  schemaVersion: 1,
  tenantId: '7755b135-2f6a-448d-a1d9-dff079678913',
  aggregateType: 'tenant',
  aggregateId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
  aggregateVersion: '9007199254740993',
  occurredAt: '2026-09-13T12:00:00Z',
  recordedAt: '2026-09-13T12:00:01Z',
  correlationId: '16abaf83-7a7f-4f1e-a0c4-a09647360eca',
  causationId: null,
  actorRef: 'system:l0-test',
  payload: { name: 'Maison Délice', slug: 'maison-delice', locale: 'fr-FR' },
} as const;

describe('parseDomainEvent', () => {
  it('registers streak.changed v1 without PII or recursive source data', () => {
    const event = {
      ...envelope,
      type: 'streak.changed',
      aggregateType: 'membership-streak',
      payload: {
        streakRuleId: '82e35f7f-4ae7-4687-a22a-837221acac18',
        streakProgressId: envelope.aggregateId,
        streakPeriodId: 'c3a140f2-7c30-4121-a5a5-6ec8582f96c1',
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        programVersionId: '29cc5eab-02da-4161-ab33-5591955fe405',
        periodStartLocal: '2026-03-08',
        success: true,
        consecutiveSuccesses: 3,
        seriesStartedOn: '2026-03-06',
        changedAt: '2026-03-08T08:00:00Z',
        bonusLedgerEntryId: null,
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/email|phone|subject|source/iu);
  });

  it('registers challenge.completed v1 with lossless effects and no PII', () => {
    const event = {
      ...envelope,
      type: 'challenge.completed',
      aggregateType: 'challenge-progress',
      payload: {
        challengeId: '82e35f7f-4ae7-4687-a22a-837221acac18',
        challengeProgressId: envelope.aggregateId,
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        programVersionId: '29cc5eab-02da-4161-ab33-5591955fe405',
        progress: '9007199254740993',
        target: '2',
        completedAt: '2026-09-20T10:00:00Z',
        bonusUnits: '10',
        bonusLedgerEntryId: 'c3a140f2-7c30-4121-a5a5-6ec8582f96c1',
        rewardGrantId: null,
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/email|phone|subject|source/iu);
  });

  it('registers reward.granted v1 without source references or PII', () => {
    const event = {
      ...envelope,
      type: 'reward.granted',
      aggregateType: 'reward-grant',
      payload: {
        grantId: envelope.aggregateId,
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        rewardVersionId: '29cc5eab-02da-4161-ab33-5591955fe405',
        grantedAt: '2026-09-20T10:00:00Z',
        expiresAt: null,
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/source|email|phone|subject/iu);
  });

  it('registers reward events without conditions or audit text', () => {
    const event = {
      ...envelope,
      type: 'reward.stock-updated',
      aggregateType: 'reward-stock',
      payload: {
        rewardId: envelope.aggregateId,
        stockId: '82e35f7f-4ae7-4687-a22a-837221acac18',
        storeId: 'c3a140f2-7c30-4121-a5a5-6ec8582f96c1',
        mode: 'BOUNDED',
        remainingQuantity: '9007199254740993',
        reservedQuantity: '3',
        availableQuantity: '9007199254740990',
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/reason|email|conditions/iu);
  });
  it('registers loyalty.expired v1 with decimal strings and no PII', () => {
    const event = {
      ...envelope,
      type: 'loyalty.expired',
      aggregateType: 'point-lot',
      payload: {
        lotId: envelope.aggregateId,
        accountId: '82e35f7f-4ae7-4687-a22a-837221acac18',
        ledgerEntryId: 'c3a140f2-7c30-4121-a5a5-6ec8582f96c1',
        quantity: '6',
        balance: '4',
        available: '0',
        debt: '0',
        expiredAt: '2026-09-18T12:00:00Z',
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/email|phone|subject/iu);
  });

  it('accepts a known type, version, and valid payload', () => {
    expect(parseDomainEvent(envelope)).toEqual(envelope);
    expect(
      parseDomainEvent({
        ...envelope,
        type: 'store.created',
        aggregateType: 'store',
        payload: { name: 'Boutique Centre', code: 'centre', timezone: 'Africa/Nouakchott' },
      }),
    ).toMatchObject({ type: 'store.created', schemaVersion: 1 });
    expect(domainEventRegistry['tenant.created'][1].payloadSchema.parse(envelope.payload)).toEqual(
      envelope.payload,
    );
  });

  it('registers MembershipJoined v1 without coordinates or transport claims', () => {
    const event = {
      ...envelope,
      type: 'membership.joined',
      aggregateType: 'membership',
      payload: { customerId: '1d84350f-8923-43c7-a05a-fc74ef579ac9' },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/email|phone/iu);
  });

  it('registers the logical consent decision event without PII or publication claims', () => {
    const event = {
      ...envelope,
      type: 'consent.decision-recorded',
      aggregateType: 'membership-consent',
      payload: {
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        channel: 'EMAIL',
        decision: 'DENIED',
        policyVersion: 'email-marketing-v1',
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/emailAddress|phone|subject/iu);
  });

  it('registers ActivityAccepted v1 with lossless units and no raw POS payload', () => {
    const event = {
      ...envelope,
      type: 'activity.accepted',
      aggregateType: 'activity',
      payload: {
        activityId: envelope.aggregateId,
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        storeId: 'b55d8ceb-5e67-423c-8eff-6ba4b0904a1f',
        programVersionId: '29cc5eab-02da-4161-ab33-5591955fe405',
        unit: 'POINTS',
        earnedQuantity: '9007199254740993',
        accountId: '82e35f7f-4ae7-4687-a22a-837221acac18',
        ledgerEntryId: 'c3a140f2-7c30-4121-a5a5-6ec8582f96c1',
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/observed|currency|email|phone/iu);
  });

  it('registers loyalty.adjusted v1 without the free-text reason', () => {
    const event = {
      ...envelope,
      type: 'loyalty.adjusted',
      aggregateType: 'activity-reversal',
      payload: {
        adjustmentId: envelope.aggregateId,
        activityId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        accountId: '82e35f7f-4ae7-4687-a22a-837221acac18',
        ledgerEntryId: 'c3a140f2-7c30-4121-a5a5-6ec8582f96c1',
        kind: 'RETURN',
        unit: 'POINTS',
        quantity: '7',
        balance: '-5',
        available: '0',
        debt: '5',
      },
    } as const;
    expect(parseDomainEvent(event)).toEqual(event);
    expect(JSON.stringify(event.payload)).not.toMatch(/reason|email|phone/iu);
  });

  it('rejects unknown event types and schema versions', () => {
    expect(() => parseDomainEvent({ ...envelope, type: 'tenant.renamed' })).toThrow(
      'Unknown domain event type',
    );
    expect(() => parseDomainEvent({ ...envelope, schemaVersion: 2 })).toThrow(
      'Unknown schema version 2',
    );
  });

  it('rejects invalid and unexpected payload fields', () => {
    expect(() => parseDomainEvent({ ...envelope, payload: { slug: 'missing-fields' } })).toThrow();
    expect(() =>
      parseDomainEvent({ ...envelope, payload: { ...envelope.payload, unexpected: true } }),
    ).toThrow();
  });

  it('rejects unexpected envelope fields', () => {
    expect(() =>
      parseDomainEvent({ ...envelope, transport: 'not-part-of-the-contract' }),
    ).toThrow();
  });

  it('round-trips an integer above Number.MAX_SAFE_INTEGER without precision loss', () => {
    const serialized = JSON.stringify(envelope);
    const parsed = parseDomainEvent(JSON.parse(serialized));

    expect(envelope.aggregateVersion).toBe('9007199254740993');
    expect(serialized).toContain('"aggregateVersion":"9007199254740993"');
    expect(serialized).not.toContain('9.007199254740993e+15');
    expect(parsed.aggregateVersion).toBe(envelope.aggregateVersion);
  });

  it('rejects an unsafe numeric representation for a potentially large integer', () => {
    expect(() =>
      parseDomainEvent({ ...envelope, aggregateVersion: Number(envelope.aggregateVersion) }),
    ).toThrow();
  });
});

describe('Customer reward grants contract', () => {
  it('preserves bigint cost strings and validates the explicit validity state', () => {
    const response = {
      items: [
        {
          grantId: envelope.aggregateId,
          rewardId: '82e35f7f-4ae7-4687-a22a-837221acac18',
          rewardVersionId: '29cc5eab-02da-4161-ab33-5591955fe405',
          rewardVersion: 2,
          name: 'Café',
          description: 'Description historique',
          unit: 'POINTS',
          costUnits: '9007199254740993',
          conditions: { kind: 'ALWAYS' },
          grantedAt: '2026-09-20T10:00:00Z',
          expiresAt: null,
          validity: 'VALID',
          consumed: false,
        },
      ],
      nextCursor: null,
    };
    expect(customerRewardGrantListResponseSchema.parse(response)).toEqual(response);
    expect(() =>
      customerRewardGrantListResponseSchema.parse({
        ...response,
        items: [{ ...response.items[0], costUnits: Number.MAX_SAFE_INTEGER }],
      }),
    ).toThrow();
  });
});

describe('reward contracts', () => {
  const programId = '7755b135-2f6a-448d-a1d9-dff079678913';
  const base = {
    programId,
    name: 'Café offert',
    unit: 'POINTS',
    description: 'Un café de la carte.',
    costUnits: '0',
    conditions: { kind: 'ALWAYS' },
  } as const;

  it('keeps all quantities as decimal strings and accepts zero plus bigint maximum', () => {
    expect(parseCreateRewardRequest(base).costUnits).toBe('0');
    expect(parseCreateRewardRequest({ ...base, costUnits: '9223372036854775807' }).costUnits).toBe(
      '9223372036854775807',
    );
  });

  it.each(['-1', '1.5', 4, '9223372036854775808', 'not-a-number'])(
    'rejects malformed or out-of-range cost %s',
    (costUnits) => expect(() => parseCreateRewardRequest({ ...base, costUnits })).toThrow(),
  );

  it('accepts a closed display-only condition union and partial DRAFT edits', () => {
    expect(
      parseUpdateRewardVersionRequest({
        conditions: { kind: 'TERMS', summary: 'Dans les magasins participants.' },
      }),
    ).toEqual({ conditions: { kind: 'TERMS', summary: 'Dans les magasins participants.' } });
    expect(() => parseUpdateRewardVersionRequest({})).toThrow();
    expect(() =>
      parseCreateRewardRequest({
        ...base,
        conditions: { kind: 'SCRIPT', source: 'return true' },
      }),
    ).toThrow();
  });

  it('distinguishes bounded zero and unlimited stock without a negative sentinel', () => {
    expect(parseUpdateRewardStockRequest({ mode: 'BOUNDED', remainingQuantity: '0' })).toEqual({
      mode: 'BOUNDED',
      remainingQuantity: '0',
    });
    expect(parseUpdateRewardStockRequest({ mode: 'UNLIMITED' })).toEqual({ mode: 'UNLIMITED' });
    expect(() =>
      parseUpdateRewardStockRequest({ mode: 'UNLIMITED', remainingQuantity: '0' }),
    ).toThrow();
    expect(() =>
      parseUpdateRewardStockRequest({ mode: 'BOUNDED', remainingQuantity: '-1' }),
    ).toThrow();
  });
});

describe('API problem contract', () => {
  it('accepts a declared stable code with its actual HTTP status', () => {
    const value = {
      type: 'https://fideleo.dev/problems/store-version-conflict',
      title: 'Store version conflict',
      status: 412,
      code: 'STORE_VERSION_CONFLICT',
      detail: 'The supplied store version is stale.',
      instance: '/v1/tenants/tenant-id/stores/store-id',
      requestId: '16abaf83-7a7f-4f1e-a0c4-a09647360eca',
    };

    expect(problemDetailSchema.parse(value)).toEqual(value);
    expect(apiErrorStatuses.STORE_VERSION_CONFLICT).toEqual([412]);
  });

  it('rejects an undeclared code or mismatched status', () => {
    const base = {
      type: 'https://fideleo.dev/problems/validation-failed',
      title: 'Validation failed',
      detail: 'Invalid request.',
      instance: '/v1/tenants',
      requestId: '16abaf83-7a7f-4f1e-a0c4-a09647360eca',
    };

    expect(() =>
      problemDetailSchema.parse({ ...base, code: 'UNKNOWN_CODE', status: 422 }),
    ).toThrow();
    expect(() =>
      problemDetailSchema.parse({ ...base, code: 'VALIDATION_FAILED', status: 409 }),
    ).toThrow();
  });
});

describe('Activity request contracts', () => {
  it('normalizes a recognized POS currency while preserving a bigint amount as text', () => {
    expect(
      parseRecordActivityRequest({
        source: 'POS',
        kind: 'PURCHASE',
        sourceRef: 'pos:receipt:42',
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        storeId: 'b55d8ceb-5e67-423c-8eff-6ba4b0904a1f',
        occurredAt: '2026-09-16T10:00:00Z',
        observedMinor: '9007199254740993',
        currency: 'mru',
      }),
    ).toMatchObject({ observedMinor: '9007199254740993', currency: 'MRU' });
  });

  it.each(['0', '-1', '1.5', '9223372036854775808'])('rejects POS amount %s', (amount) => {
    expect(() =>
      parseRecordActivityRequest({
        source: 'POS',
        kind: 'PURCHASE',
        sourceRef: 'pos:invalid',
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        storeId: 'b55d8ceb-5e67-423c-8eff-6ba4b0904a1f',
        occurredAt: '2026-09-16T10:00:00Z',
        observedMinor: amount,
        currency: 'EUR',
      }),
    ).toThrow();
  });

  it.each([undefined, 'EU', 'ZZZ'])('rejects POS currency %s', (currency) => {
    expect(() =>
      parseRecordActivityRequest({
        source: 'POS',
        kind: 'PURCHASE',
        sourceRef: 'pos:invalid-currency',
        membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        storeId: 'b55d8ceb-5e67-423c-8eff-6ba4b0904a1f',
        occurredAt: '2026-09-16T10:00:00Z',
        observedMinor: '1',
        ...(currency === undefined ? {} : { currency }),
      }),
    ).toThrow();
  });
});

describe('Loyalty adjustment request contracts', () => {
  const valid = {
    activityId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
    kind: 'RETURN',
    sourceRef: 'return:receipt:42',
    quantity: '7',
    reason: 'Qualifying purchase returned.',
  } as const;

  it('accepts the strict lossless compensation body', () => {
    expect(parseLoyaltyAdjustmentRequest(valid)).toEqual(valid);
  });

  it.each([
    { quantity: '0' },
    { quantity: '-1' },
    { quantity: '9223372036854775808' },
    { reason: '' },
    { reason: ' reason ' },
    { reason: 'line\nbreak' },
    { reason: 'x'.repeat(501) },
  ])('rejects invalid adjustment content %#', (override) => {
    expect(() => parseLoyaltyAdjustmentRequest({ ...valid, ...override })).toThrow();
  });
});

describe('Customer authentication contracts', () => {
  it('accepts an RFC 7636 verifier and normalized recovery address', () => {
    expect(
      parseCustomerCodeExchangeRequest({
        code: 'authorization-code',
        codeVerifier: 'a'.repeat(43),
      }),
    ).toEqual({ code: 'authorization-code', codeVerifier: 'a'.repeat(43) });
    expect(parseCustomerRecoveryRequest({ email: ' customer@example.test ' })).toEqual({
      email: 'customer@example.test',
    });
  });

  it('rejects missing or undersized PKCE material', () => {
    expect(() =>
      parseCustomerCodeExchangeRequest({ code: 'authorization-code', codeVerifier: 'short' }),
    ).toThrow();
  });
});

describe('Customer data rights contracts', () => {
  it('accepts the short grant and minimal lifecycle response', () => {
    expect(
      customerExportGrantResponseSchema.parse({
        exportId: 'cbba852b-57e1-4ad0-b995-554d2a87db7a',
        downloadUrl: '/v1/me/exports/cbba852b-57e1-4ad0-b995-554d2a87db7a',
        expiresAt: '2026-09-15T12:10:00.000Z',
      }),
    ).toBeDefined();
    expect(customerLifecycleResponseSchema.parse({ status: 'CLOSED' })).toEqual({
      status: 'CLOSED',
    });
  });

  it('accepts only the PII-minimized export shape without provider identity or QR secrets', () => {
    const payload = {
      schemaVersion: 1,
      exportedAt: '2026-09-15T12:00:00.000Z',
      customer: {
        id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        verifiedEmail: 'customer@example.test',
        emailVerifiedAt: '2026-09-15T11:00:00.000Z',
        status: 'ACTIVE',
        createdAt: '2026-09-15T11:00:00.000Z',
        updatedAt: '2026-09-15T11:00:00.000Z',
        closedAt: null,
      },
      memberships: [],
    };
    expect(customerDataExportResponseSchema.parse(payload)).toEqual(payload);
    for (const forbidden of [
      { provider: 'workos' },
      { subject: 'workos-user' },
      { tokenHash: 'secret' },
    ]) {
      expect(() =>
        customerDataExportResponseSchema.parse({
          ...payload,
          customer: { ...payload.customer, ...forbidden },
        }),
      ).toThrow();
    }
  });
});

describe('parseCreateTenantRequest', () => {
  const request = {
    name: 'Maison Délice',
    slug: 'maison-delice',
    locale: 'fr-FR',
    brandConfiguration: { primaryColor: '#1a2b3c', logoUrl: 'https://cdn.example/logo.png' },
  };

  it('validates and normalizes the strictly typed brand payload', () => {
    expect(parseCreateTenantRequest(request).brandConfiguration.primaryColor).toBe('#1A2B3C');
  });

  it('rejects unknown fields and unsafe logo URLs', () => {
    expect(() => parseCreateTenantRequest({ ...request, unexpected: true })).toThrow();
    expect(() =>
      parseCreateTenantRequest({
        ...request,
        brandConfiguration: { primaryColor: '#1A2B3C', logoUrl: 'http://example.com/logo.png' },
      }),
    ).toThrow();
  });
});

const hours = {
  monday: [{ opensAt: '09:00', closesAt: '18:00' }],
  tuesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  wednesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  thursday: [{ opensAt: '09:00', closesAt: '18:00' }],
  friday: [{ opensAt: '09:00', closesAt: '18:00' }],
  saturday: [],
  sunday: [],
};

describe('store request contracts', () => {
  const request = {
    name: 'Boutique Centre',
    code: 'centre',
    timezone: 'Africa/Nouakchott',
    hours,
  };

  it('accepts structured hours and defaults to tenant brand inheritance', () => {
    expect(parseCreateStoreRequest(request)).toMatchObject({
      timezone: 'Africa/Nouakchott',
      brandConfiguration: null,
    });
    expect(
      parseCreateStoreRequest({
        ...request,
        brandConfiguration: { primaryColor: '#abcdef' },
      }).brandConfiguration,
    ).toEqual({ primaryColor: '#ABCDEF' });
  });

  it('rejects invalid timezones, overlapping hours, and unknown fields', () => {
    expect(() => parseCreateStoreRequest({ ...request, timezone: 'Mars/Olympus' })).toThrow();
    expect(() =>
      parseCreateStoreRequest({
        ...request,
        hours: {
          ...hours,
          monday: [
            { opensAt: '09:00', closesAt: '12:00' },
            { opensAt: '11:00', closesAt: '14:00' },
          ],
        },
      }),
    ).toThrow();
    expect(() => parseCreateStoreRequest({ ...request, secret: true })).toThrow();
  });

  it('accepts explicit override removal and rejects empty or unknown updates', () => {
    expect(parseUpdateStoreRequest({ brandConfiguration: null })).toEqual({
      brandConfiguration: null,
    });
    expect(() => parseUpdateStoreRequest({})).toThrow();
    expect(() => parseUpdateStoreRequest({ managerRole: 'CASHIER' })).toThrow();
  });
});

describe('Membership request contracts', () => {
  it('accepts an empty voluntary join and rejects every caller-supplied identity', () => {
    expect(parseJoinMembershipRequest(undefined)).toEqual({});
    expect(parseJoinMembershipRequest({})).toEqual({});
    for (const body of [
      { customerId: '1d84350f-8923-43c7-a05a-fc74ef579ac9' },
      { subject: 'workos-user' },
      { provider: 'workos' },
      { email: 'customer@example.test' },
    ]) {
      expect(() => parseJoinMembershipRequest(body)).toThrow();
    }
  });

  it('defaults list pages to 25 and caps them at 100', () => {
    expect(parseMembershipListQuery({})).toEqual({ limit: 25 });
    expect(parseMembershipListQuery({ limit: '100' })).toEqual({ limit: 100 });
    expect(() => parseMembershipListQuery({ limit: '101' })).toThrow();
  });
});

describe('Program expiration policy contracts', () => {
  const base = {
    mode: 'POINTS',
    timezone: 'UTC',
    effectiveFrom: '2026-10-01T00:00:00.000Z',
  } as const;

  it('accepts omitted and explicit NEVER policies', () => {
    expect(createProgramDraftRequestSchema.parse(base)).toEqual(base);
    expect(
      createProgramDraftRequestSchema.parse({
        ...base,
        expirationPolicy: { kind: 'NEVER' },
      }).expirationPolicy,
    ).toEqual({ kind: 'NEVER' });
  });

  it('accepts bounded AFTER_DAYS and rejects zero, negative, or excessive values', () => {
    expect(
      updateProgramDraftRequestSchema.parse({
        expirationPolicy: { kind: 'AFTER_DAYS', days: 30 },
      }),
    ).toEqual({ expirationPolicy: { kind: 'AFTER_DAYS', days: 30 } });
    for (const days of [0, -1, 36_501]) {
      expect(() =>
        createProgramDraftRequestSchema.parse({
          ...base,
          expirationPolicy: { kind: 'AFTER_DAYS', days },
        }),
      ).toThrow();
    }
  });

  it('keeps the v1 placeholder null while exposing the additive policy', () => {
    const response = programVersionResponseSchema.parse({
      id: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
      programId: '7755b135-2f6a-448d-a1d9-dff079678913',
      version: 1,
      mode: 'POINTS',
      status: 'DRAFT',
      timezone: 'UTC',
      effectiveFrom: '2026-10-01T00:00:00.000Z',
      expiresAfterDays: null,
      expirationPolicy: { kind: 'AFTER_DAYS', days: 30 },
      createdAt: '2026-09-18T00:00:00.000Z',
      updatedAt: '2026-09-18T00:00:00.000Z',
      publishedAt: null,
      retiredAt: null,
      rules: [],
    });
    expect(response.expiresAfterDays).toBeNull();
    expect(response.expirationPolicy).toEqual({ kind: 'AFTER_DAYS', days: 30 });
  });
});

describe('Customer QR contracts', () => {
  const tenantId = '7755b135-2f6a-448d-a1d9-dff079678913';
  const storeId = '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8';
  const qrValue = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';

  it('accepts only the compact opaque token plus explicit tenant/store selection', () => {
    expect(parseBusinessQrResolutionRequest({ token: qrValue, tenantId, storeId })).toEqual({
      token: qrValue,
      tenantId,
      storeId,
    });
    expect(() =>
      parseBusinessQrResolutionRequest({
        token: qrValue,
        tenantId,
        storeId,
        customerId: tenantId,
      }),
    ).toThrow();
    expect(() => parseBusinessQrResolutionRequest({ token: 'short', tenantId, storeId })).toThrow();
    expect(
      customerQrTokenResponseSchema.parse({
        token: qrValue,
        expiresAt: '2026-09-15T10:01:00Z',
      }),
    ).toEqual({
      token: qrValue,
      expiresAt: '2026-09-15T10:01:00Z',
    });
  });

  it('forbids Customer global data and membership fields in MEMBERSHIP_REQUIRED responses', () => {
    const required = {
      resolutionId: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
      status: 'MEMBERSHIP_REQUIRED',
      expiresAt: '2026-09-15T10:03:00Z',
    } as const;
    expect(businessQrResolutionResponseSchema.parse(required)).toEqual(required);
    for (const forbidden of [
      { customerId: tenantId },
      { membershipId: storeId },
      { email: 'customer@example.test' },
    ]) {
      expect(() =>
        businessQrResolutionResponseSchema.parse({ ...required, ...forbidden }),
      ).toThrow();
    }
  });
});

describe('Business operation context contracts', () => {
  it('exposes only store labels, role and the three existing operational capabilities', () => {
    const response = {
      contexts: [
        {
          tenantId: '7755b135-2f6a-448d-a1d9-dff079678913',
          tenantName: 'Maison Délice',
          staffMembershipId: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
          role: 'CASHIER',
          stores: [
            {
              storeId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
              storeName: 'Centre',
              canResolveQr: true,
              canEarn: true,
              canFulfill: true,
            },
          ],
        },
      ],
    } as const;
    expect(businessOperationContextListResponseSchema.parse(response)).toEqual(response);
    expect(() =>
      businessOperationContextListResponseSchema.parse({
        ...response,
        contexts: [{ ...response.contexts[0], customerEmail: 'forbidden@example.test' }],
      }),
    ).toThrow();
  });
});

describe('Customer merchant directory contracts', () => {
  it('bounds search/pagination and exposes only the narrow Customer projection', () => {
    expect(parseCustomerMerchantDirectoryQuery({ query: ' Café ', limit: '20' })).toEqual({
      query: 'Café',
      limit: 20,
    });
    expect(() => parseCustomerMerchantDirectoryQuery({ query: 'x'.repeat(121) })).toThrow();
    expect(
      customerMerchantListResponseSchema.parse({
        items: [
          {
            tenantId: '7755b135-2f6a-448d-a1d9-dff079678913',
            name: 'Maison Délice',
            programId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
            programName: 'Mes points',
            unit: 'POINTS',
            stores: [
              {
                storeId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
                name: 'Centre',
              },
            ],
            membershipId: null,
            membershipStatus: null,
          },
        ],
        nextCursor: null,
      }),
    ).toMatchObject({ items: [{ name: 'Maison Délice' }] });
    expect(() =>
      customerMerchantListResponseSchema.parse({
        items: [
          {
            tenantId: '7755b135-2f6a-448d-a1d9-dff079678913',
            name: 'Maison Délice',
            programId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
            programName: 'Mes points',
            unit: 'POINTS',
            stores: [],
            membershipId: null,
            membershipStatus: null,
            brandConfiguration: { primaryColor: '#123ABC' },
          },
        ],
        nextCursor: null,
      }),
    ).toThrow();
  });
});

describe('Customer loyalty contracts', () => {
  it('keeps bigint values as decimal strings and validates structured adjustment provenance', () => {
    expect(parseCustomerLoyaltyHistoryQuery({ limit: '100', cursor: 'opaque' })).toEqual({
      limit: 100,
      cursor: 'opaque',
    });
    expect(() => parseCustomerLoyaltyHistoryQuery({ limit: 101 })).toThrow();
    const response = {
      membershipId: '7755b135-2f6a-448d-a1d9-dff079678913',
      membershipStatus: 'ACTIVE' as const,
      programName: 'Mes points',
      programStatus: 'ACTIVE' as const,
      unit: 'POINTS' as const,
      balance: '9007199254740993',
      available: '9007199254740990',
      debt: '0',
      activeHolds: '3',
      asOf: '2026-09-24T10:00:00.000Z',
      tier: {
        membershipId: '7755b135-2f6a-448d-a1d9-dff079678913',
        programId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
        programVersionId: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
        qualifyingUnits: '7',
        windowDays: 365 as const,
        current: null,
        next: null,
        unitsToNext: null,
        history: [],
      },
      history: {
        items: [
          {
            ledgerEntryId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
            entryKind: 'DEBIT' as const,
            quantity: '-3',
            occurredAt: '2026-09-24T09:30:00.000Z',
            recordedAt: '2026-09-24T09:30:01.000Z',
            source: {
              kind: 'ADJUSTMENT' as const,
              adjustmentId: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
              adjustmentKind: 'RETURN' as const,
              activityId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
              activityKind: 'PURCHASE' as const,
              activityOccurredAt: '2026-09-24T09:00:00.000Z',
              originalQuantity: '10',
              storeId: '43e15a49-dcb1-45db-9938-fbf39f355b29',
              storeName: 'Centre',
            },
          },
        ],
        nextCursor: null,
      },
    };
    expect(customerLoyaltyResponseSchema.parse(response)).toEqual(response);
    expect(() =>
      customerLoyaltyResponseSchema.parse({ ...response, balance: Number(response.balance) }),
    ).toThrow();
    expect(JSON.stringify(response)).not.toContain('sourceKey');
  });
});

describe('consent request contracts', () => {
  it('exposes the current policy text and version as a closed Customer-safe contract', async () => {
    const { consentPolicyListResponseSchema } = await import('./index');
    expect(
      consentPolicyListResponseSchema.parse({
        items: [
          {
            channel: 'EMAIL',
            version: 'email-marketing-v1',
            text: 'Texte présenté',
          },
        ],
      }),
    ).toEqual({
      items: [{ channel: 'EMAIL', version: 'email-marketing-v1', text: 'Texte présenté' }],
    });
  });

  it('accepts only an explicit decision and presented policy version', () => {
    expect(
      parseRecordConsentDecisionRequest({
        decision: 'DENIED',
        policyVersion: 'email-marketing-v1',
      }),
    ).toEqual({ decision: 'DENIED', policyVersion: 'email-marketing-v1' });
    for (const unexpected of [
      { source: 'BUSINESS_ASSISTED' },
      { tenantId: '7755b135-2f6a-448d-a1d9-dff079678913' },
      { customerId: '1d84350f-8923-43c7-a05a-fc74ef579ac9' },
      { recordedAt: '2026-09-15T12:00:00.000Z' },
      { policyText: 'caller-controlled' },
    ]) {
      expect(() =>
        parseRecordConsentDecisionRequest({
          decision: 'GRANTED',
          policyVersion: 'email-marketing-v1',
          ...unexpected,
        }),
      ).toThrow();
    }
  });
});
