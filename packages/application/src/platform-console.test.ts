import {
  PlatformError,
  type PlatformAuditEvent,
  type PlatformCatalogTransaction,
  type PlatformRepository,
  type PlatformTenantTransaction,
  type SubscriptionPayment,
  type SubscriptionPlan,
  type SubscriptionSettings,
  type TenantSubscription,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { assertPlatformOperator, PlatformConsole } from './platform-console';

const now = new Date('2026-12-16T10:00:00Z');
const tenantId = '11111111-1111-4111-8111-111111111111';

function memoryRepository() {
  const plans: SubscriptionPlan[] = [
    {
      id: 'plan-free',
      code: 'decouverte',
      name: 'Découverte',
      monthlyPriceMad: 0,
      maxCustomers: null,
      maxStores: 1,
      features: [],
      status: 'PUBLISHED',
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'plan-paid',
      code: 'commerce',
      name: 'Commerce',
      monthlyPriceMad: null,
      maxCustomers: null,
      maxStores: 1,
      features: [],
      status: 'DRAFT',
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
  ];
  let settings: SubscriptionSettings = {
    trialDays: null,
    semiannualDiscountPercent: null,
    annualDiscountPercent: null,
    postTrialPlanId: 'plan-free',
    version: 1,
    updatedAt: now,
  };
  let subscription: TenantSubscription | null = null;
  const payments: SubscriptionPayment[] = [];
  const audit: PlatformAuditEvent[] = [];

  const catalog: PlatformCatalogTransaction = {
    listPlans: async () => plans.map((plan) => ({ ...plan })),
    insertPlan: async (plan) => {
      if (plans.some((existing) => existing.code === plan.code)) return false;
      plans.push(plan);
      return true;
    },
    updatePlan: async (plan, expectedVersion) => {
      const index = plans.findIndex((existing) => existing.id === plan.id);
      if (plans[index]?.version !== expectedVersion) return false;
      plans[index] = plan;
      return true;
    },
    getSettings: async () => settings,
    updateSettings: async (next, expectedVersion) => {
      if (settings.version !== expectedVersion) return false;
      settings = next;
      return true;
    },
    appendAudit: async (event) => {
      audit.push(event);
    },
  };
  const tenant: PlatformTenantTransaction = {
    findTenantCreatedAt: async (id) => (id === tenantId ? now : null),
    findSubscription: async () => subscription,
    saveSubscription: async (next, expectedVersion) => {
      if ((subscription?.version ?? null) !== expectedVersion) return false;
      subscription = next;
      return true;
    },
    listPayments: async () => payments.map((payment) => ({ ...payment })),
    insertPayment: async (payment) => {
      payments.push(payment);
    },
    cancelPayment: async (payment) => {
      const index = payments.findIndex((existing) => existing.id === payment.id);
      if (payments[index]?.cancelledAt !== null) return false;
      payments[index] = payment;
      return true;
    },
    findPlan: async (id) => plans.find((plan) => plan.id === id) ?? null,
    getSettings: async () => settings,
    appendAudit: catalog.appendAudit,
  };
  const repository: PlatformRepository = {
    listMerchants: async () => [],
    networkActivity: async () => ({ activeMembers: 0, acceptedActivities: 0, rewardGrants: 0 }),
    catalog: (operation) => operation(catalog),
    tenant: (_tenantId, operation) => operation(tenant),
  };
  return { repository, audit, plans };
}

function consoleWith(repository: PlatformRepository) {
  let sequence = 0;
  return new PlatformConsole({
    repository,
    newId: () => `id-${++sequence}`,
    now: () => now,
  });
}

describe('FID-83 accès superadmin', () => {
  const operators = new Set(['user_ayoub']);

  it("n'ouvre la console qu'à une session WorkOS de la liste blanche", () => {
    expect(
      assertPlatformOperator(
        { provider: 'workos', subject: 'user_ayoub', displayName: 'ayoub' },
        operators,
      ),
    ).toBe('platform-operator:user_ayoub');
    for (const identity of [
      undefined,
      { provider: 'workos', subject: 'user_other', displayName: 'x' },
      { provider: 'fideleo-terminal', subject: 'user_ayoub', displayName: 'Caisse' },
    ]) {
      expect(() => assertPlatformOperator(identity, operators)).toThrow(PlatformError);
    }
  });
});

describe('FID-83 console', () => {
  it('fixe un prix, publie, souscrit, enregistre puis annule un règlement, avec audit', async () => {
    const { repository, audit } = memoryRepository();
    const platform = consoleWith(repository);
    const actor = 'platform-operator:user_ayoub';
    const requestId = '22222222-2222-4222-8222-222222222222';

    await platform.updatePlan(actor, requestId, 'plan-paid', 1, {
      name: 'Commerce',
      monthlyPriceMad: 199,
      maxCustomers: null,
      maxStores: 1,
      features: ['Clients illimités'],
      status: 'PUBLISHED',
    });
    await expect(
      platform.updatePlan(actor, requestId, 'plan-paid', 1, {
        name: 'Commerce',
        monthlyPriceMad: 249,
        maxCustomers: null,
        maxStores: 1,
        features: [],
        status: 'PUBLISHED',
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_VERSION_CONFLICT' });

    const assigned = await platform.assignSubscription(actor, requestId, tenantId, null, {
      planId: 'plan-paid',
      billingPeriod: 'MONTHLY',
      status: 'ACTIVE',
      trialEndsAt: null,
    });
    expect(assigned.effectiveStatus).toBe('PAST_DUE');

    const paid = await platform.recordPayment(actor, requestId, tenantId, {
      amountMad: 199,
      method: 'VIREMENT',
      reference: 'VIR-001',
      receivedAt: now,
    });
    expect(paid.effectiveStatus).toBe('ACTIVE');
    expect(paid.subscription?.paidUntil).toEqual(new Date('2027-01-16T10:00:00Z'));

    const paymentId = paid.payments[0]?.id ?? '';
    const cancelled = await platform.cancelPayment(actor, requestId, tenantId, paymentId);
    expect(cancelled.effectiveStatus).toBe('PAST_DUE');
    expect(cancelled.payments[0]?.cancelledBy).toBe(actor);

    expect(audit.map((event) => event.action)).toEqual([
      'subscription_plan.updated',
      'tenant_subscription.updated',
      'subscription_payment.recorded',
      'subscription_payment.cancelled',
    ]);
    expect(audit.every((event) => event.actorRef === actor)).toBe(true);
  });

  it("refuse de dépublier l'offre appliquée après l'essai", async () => {
    const { repository } = memoryRepository();
    await expect(
      consoleWith(repository).updatePlan('op', 'req', 'plan-free', 1, {
        name: 'Découverte',
        monthlyPriceMad: 0,
        maxCustomers: null,
        maxStores: 1,
        features: [],
        status: 'ARCHIVED',
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_INVALID', field: 'status' });
  });

  it("refuse un règlement avant qu'une offre soit choisie, et une enseigne inconnue", async () => {
    const { repository } = memoryRepository();
    const platform = consoleWith(repository);
    await expect(
      platform.recordPayment('op', 'req', tenantId, {
        amountMad: 100,
        method: 'ESPECES',
        reference: null,
        receivedAt: now,
      }),
    ).rejects.toMatchObject({ code: 'PLATFORM_INVALID' });
    await expect(platform.merchantSubscription('unknown')).rejects.toMatchObject({
      code: 'PLATFORM_NOT_FOUND',
    });
  });
});
