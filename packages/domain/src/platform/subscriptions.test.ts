import { describe, expect, it } from 'vitest';
import {
  addUtcMonths,
  assignTenantSubscription,
  cancelSubscriptionPayment,
  createSubscriptionPlan,
  effectiveSubscriptionStatus,
  periodPriceMad,
  recordSubscriptionPayment,
  updateSubscriptionPlan,
  updateSubscriptionSettings,
  type SubscriptionPlan,
  type SubscriptionSettings,
  type TenantSubscription,
} from './subscriptions';

const now = new Date('2026-12-16T10:00:00Z');
const settings: SubscriptionSettings = {
  trialDays: 30,
  semiannualDiscountPercent: 10,
  annualDiscountPercent: 20,
  postTrialPlanId: null,
  version: 1,
  updatedAt: now,
};

function plan(overrides: Partial<SubscriptionPlan> = {}): SubscriptionPlan {
  return {
    ...createSubscriptionPlan({
      id: 'plan-1',
      code: 'commerce',
      name: 'Commerce',
      monthlyPriceMad: 199,
      maxCustomers: null,
      maxStores: 1,
      features: ['Clients illimités'],
      status: 'PUBLISHED',
      now,
    }),
    ...overrides,
  };
}

function subscription(overrides: Partial<TenantSubscription> = {}): TenantSubscription {
  const assigned = assignTenantSubscription(null, {
    tenantId: 'tenant-1',
    plan: plan(),
    billingPeriod: 'MONTHLY',
    status: 'ACTIVE',
    trialEndsAt: null,
    settings,
    now,
  });
  return { ...assigned, ...overrides };
}

describe('FID-83 offres', () => {
  it('refuse de publier une offre sans prix', () => {
    expect(() => updateSubscriptionPlan(plan(), { ...plan(), monthlyPriceMad: null }, now)).toThrow(
      /published plan needs a monthly price/u,
    );
  });

  it('garde une offre sans prix en brouillon et incrémente la version', () => {
    const draft = updateSubscriptionPlan(
      plan(),
      { ...plan(), monthlyPriceMad: null, status: 'DRAFT' },
      now,
    );
    expect(draft).toMatchObject({ monthlyPriceMad: null, status: 'DRAFT', version: 2 });
  });

  it('refuse un code illisible', () => {
    expect(() => createSubscriptionPlan({ ...plan(), id: 'x', code: 'Mon Offre', now })).toThrow(
      /code/u,
    );
  });

  it("n'accepte comme offre après l'essai qu'une offre publiée", () => {
    expect(() =>
      updateSubscriptionSettings(
        settings,
        { ...settings, postTrialPlanId: 'plan-1' },
        [plan({ status: 'DRAFT', monthlyPriceMad: null })],
        now,
      ),
    ).toThrow(/postTrialPlanId/u);
    expect(
      updateSubscriptionSettings(
        settings,
        { ...settings, postTrialPlanId: 'plan-1' },
        [plan()],
        now,
      ),
    ).toMatchObject({ postTrialPlanId: 'plan-1', version: 2 });
  });

  it('calcule le prix de la période avec la remise de la durée', () => {
    expect(periodPriceMad(199, 'MONTHLY', settings)).toBe(199);
    expect(periodPriceMad(199, 'SEMIANNUAL', settings)).toBe(1075);
    expect(periodPriceMad(199, 'ANNUAL', settings)).toBe(1910);
    expect(periodPriceMad(null, 'ANNUAL', settings)).toBeNull();
  });
});

describe('FID-83 abonnements', () => {
  it("lit l'essai d'une enseigne sans abonnement depuis sa création", () => {
    const created = new Date('2026-12-01T00:00:00Z');
    expect(
      effectiveSubscriptionStatus({
        subscription: null,
        tenantCreatedAt: created,
        trialDays: 30,
        now,
      }),
    ).toEqual({ status: 'TRIAL', trialEndsAt: new Date('2026-12-31T00:00:00Z') });
    expect(
      effectiveSubscriptionStatus({
        subscription: null,
        tenantCreatedAt: created,
        trialDays: 10,
        now,
      }).status,
    ).toBe('PAST_DUE');
    expect(
      effectiveSubscriptionStatus({
        subscription: null,
        tenantCreatedAt: created,
        trialDays: null,
        now,
      }),
    ).toEqual({ status: 'TRIAL', trialEndsAt: null });
  });

  it('lit PAST_DUE une offre payante sans période couverte, jamais une offre gratuite', () => {
    const paying = subscription();
    expect(
      effectiveSubscriptionStatus({
        subscription: paying,
        tenantCreatedAt: now,
        trialDays: 30,
        now,
      }).status,
    ).toBe('PAST_DUE');
    expect(
      effectiveSubscriptionStatus({
        subscription: { ...paying, priceMad: 0 },
        tenantCreatedAt: now,
        trialDays: 30,
        now,
      }).status,
    ).toBe('ACTIVE');
  });

  it('fige le prix et le garde quand seul le statut change', () => {
    const current = subscription();
    expect(current.priceMad).toBe(199);
    const repriced = plan({ monthlyPriceMad: 299 });
    const suspended = assignTenantSubscription(current, {
      tenantId: 'tenant-1',
      plan: repriced,
      billingPeriod: 'MONTHLY',
      status: 'SUSPENDED',
      trialEndsAt: null,
      settings,
      now,
    });
    expect(suspended).toMatchObject({ priceMad: 199, status: 'SUSPENDED', version: 2 });
    const annual = assignTenantSubscription(current, {
      tenantId: 'tenant-1',
      plan: repriced,
      billingPeriod: 'ANNUAL',
      status: 'ACTIVE',
      trialEndsAt: null,
      settings,
      now,
    });
    expect(annual.priceMad).toBe(2870);
  });

  it("refuse de souscrire une offre qui n'est pas publiée", () => {
    expect(() =>
      assignTenantSubscription(null, {
        tenantId: 'tenant-1',
        plan: plan({ status: 'DRAFT' }),
        billingPeriod: 'MONTHLY',
        status: 'ACTIVE',
        trialEndsAt: null,
        settings,
        now,
      }),
    ).toThrow(/published plan/u);
  });
});

describe('FID-83 règlements suivis à la main', () => {
  it('passe ACTIVE et prolonge depuis la fin payée qui court encore', () => {
    const current = subscription({ status: 'TRIAL', paidUntil: new Date('2027-01-10T00:00:00Z') });
    const result = recordSubscriptionPayment(current, {
      id: 'payment-1',
      amountMad: 199,
      method: 'VIREMENT',
      reference: ' VIR 123 ',
      receivedAt: now,
      recordedBy: 'platform-operator:user_1',
      now,
    });
    expect(result.subscription).toMatchObject({ status: 'ACTIVE', version: 2 });
    expect(result.payment.coveredUntil).toEqual(new Date('2027-02-10T00:00:00Z'));
    expect(result.payment.reference).toBe('VIR 123');
  });

  it('refuse un montant nul, une date future et un abonnement résilié', () => {
    const base = {
      id: 'payment-1',
      amountMad: 199,
      method: 'ESPECES',
      reference: null,
      receivedAt: now,
      recordedBy: 'op',
      now,
    };
    expect(() => recordSubscriptionPayment(subscription(), { ...base, amountMad: 0 })).toThrow(
      /amountMad/u,
    );
    expect(() =>
      recordSubscriptionPayment(subscription(), {
        ...base,
        receivedAt: new Date('2026-12-17T00:00:00Z'),
      }),
    ).toThrow(/future/u);
    expect(() => recordSubscriptionPayment(subscription({ status: 'CANCELLED' }), base)).toThrow(
      /cancelled/u,
    );
  });

  it('annule un règlement et ramène la période payée au dernier règlement valide', () => {
    const first = recordSubscriptionPayment(subscription(), {
      id: 'payment-1',
      amountMad: 199,
      method: 'VIREMENT',
      reference: null,
      receivedAt: now,
      recordedBy: 'op',
      now,
    });
    const second = recordSubscriptionPayment(first.subscription, {
      id: 'payment-2',
      amountMad: 199,
      method: 'VIREMENT',
      reference: null,
      receivedAt: now,
      recordedBy: 'op',
      now,
    });
    const cancelled = cancelSubscriptionPayment(
      second.subscription,
      [first.payment, second.payment],
      'payment-2',
      'op',
      now,
    );
    expect(cancelled.payment).toMatchObject({ cancelledAt: now, cancelledBy: 'op' });
    expect(cancelled.subscription.paidUntil).toEqual(first.payment.coveredUntil);
    expect(() =>
      cancelSubscriptionPayment(
        cancelled.subscription,
        [first.payment, cancelled.payment],
        'payment-2',
        'op',
        now,
      ),
    ).toThrow(/already cancelled/u);
  });

  it('ajoute des mois sans déborder sur le mois suivant', () => {
    expect(addUtcMonths(new Date('2027-01-31T08:00:00Z'), 1)).toEqual(
      new Date('2027-02-28T08:00:00Z'),
    );
    expect(addUtcMonths(new Date('2026-12-16T00:00:00Z'), 12)).toEqual(
      new Date('2027-12-16T00:00:00Z'),
    );
  });
});
