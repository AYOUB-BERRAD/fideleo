import {
  assignTenantSubscription,
  cancelSubscriptionPayment,
  createSubscriptionPlan,
  effectiveSubscriptionStatus,
  PlatformError,
  recordSubscriptionPayment,
  updateSubscriptionPlan,
  updateSubscriptionSettings,
  type ExternalStaffIdentity,
  type PlatformAuditEvent,
  type PlatformMerchantRow,
  type PlatformRepository,
  type SubscriptionPayment,
  type SubscriptionPlan,
  type SubscriptionPlanInput,
  type SubscriptionSettings,
  type SubscriptionSettingsInput,
  type SubscriptionStatus,
  type TenantSubscription,
  billingPeriodMonths,
} from '@fideleo/domain';

/** Seul fournisseur d'identité accepté pour un superadmin : la session Staff WorkOS. */
export const PLATFORM_OPERATOR_PROVIDER = 'workos';
const DAY_MS = 86_400_000;

/**
 * FID-83 (ADR-017) : un superadmin est une session Staff WorkOS dont l'identifiant figure dans la
 * liste blanche `FIDELEO_PLATFORM_OPERATORS`. Une caisse ou une autre source est toujours refusée.
 */
export function assertPlatformOperator(
  identity: ExternalStaffIdentity | undefined,
  operators: ReadonlySet<string>,
): string {
  if (
    identity === undefined ||
    identity.provider !== PLATFORM_OPERATOR_PROVIDER ||
    !operators.has(identity.subject)
  ) {
    throw new PlatformError('PLATFORM_ACCESS_DENIED', 'Platform access is denied.');
  }
  return `platform-operator:${identity.subject}`;
}

export interface PlatformMerchantView extends PlatformMerchantRow {
  effectiveStatus: SubscriptionStatus;
  effectiveTrialEndsAt: Date | null;
}

export interface PlatformOverview {
  merchants: number;
  newMerchantsLast30Days: number;
  byStatus: Record<SubscriptionStatus, number>;
  /** Équivalent mensuel des abonnements payants à jour, en dirhams. */
  monthlyRecurringMad: number;
  activeMembers: number;
  acceptedActivitiesLast30Days: number;
  rewardGrantsLast30Days: number;
}

export interface MerchantSubscriptionView {
  tenantId: string;
  subscription: TenantSubscription | null;
  effectiveStatus: SubscriptionStatus;
  effectiveTrialEndsAt: Date | null;
  payments: readonly SubscriptionPayment[];
}

export interface PlatformConsoleDependencies {
  repository: PlatformRepository;
  newId: () => string;
  now: () => Date;
}

export class PlatformConsole {
  constructor(private readonly dependencies: PlatformConsoleDependencies) {}

  private audit(
    actorRef: string,
    requestId: string,
    event: Pick<
      PlatformAuditEvent,
      'action' | 'resourceType' | 'resourceId' | 'tenantId' | 'details'
    >,
  ): PlatformAuditEvent {
    return {
      id: this.dependencies.newId(),
      actorRef,
      requestId,
      occurredAt: this.dependencies.now(),
      ...event,
    };
  }

  async listMerchants(): Promise<readonly PlatformMerchantView[]> {
    const [rows, settings] = await Promise.all([
      this.dependencies.repository.listMerchants(),
      this.dependencies.repository.catalog((transaction) => transaction.getSettings(false)),
    ]);
    const now = this.dependencies.now();
    return rows.map((row) => {
      const effective = effectiveSubscriptionStatus({
        subscription:
          row.subscriptionStatus === null
            ? null
            : {
                status: row.subscriptionStatus,
                trialEndsAt: row.trialEndsAt,
                paidUntil: row.paidUntil,
                priceMad: row.priceMad,
              },
        tenantCreatedAt: row.createdAt,
        trialDays: settings.trialDays,
        now,
      });
      return {
        ...row,
        effectiveStatus: effective.status,
        effectiveTrialEndsAt: effective.trialEndsAt,
      };
    });
  }

  async overview(): Promise<PlatformOverview> {
    const now = this.dependencies.now();
    const since = new Date(now.getTime() - 30 * DAY_MS);
    const [merchants, activity] = await Promise.all([
      this.listMerchants(),
      this.dependencies.repository.networkActivity(since),
    ]);
    const byStatus: Record<SubscriptionStatus, number> = {
      TRIAL: 0,
      ACTIVE: 0,
      PAST_DUE: 0,
      SUSPENDED: 0,
      CANCELLED: 0,
    };
    let monthlyRecurringMad = 0;
    for (const merchant of merchants) {
      byStatus[merchant.effectiveStatus] += 1;
      if (
        merchant.effectiveStatus === 'ACTIVE' &&
        merchant.priceMad !== null &&
        merchant.billingPeriod !== null
      ) {
        monthlyRecurringMad += merchant.priceMad / billingPeriodMonths(merchant.billingPeriod);
      }
    }
    return {
      merchants: merchants.length,
      newMerchantsLast30Days: merchants.filter((merchant) => merchant.createdAt >= since).length,
      byStatus,
      monthlyRecurringMad: Math.round(monthlyRecurringMad),
      activeMembers: activity.activeMembers,
      acceptedActivitiesLast30Days: activity.acceptedActivities,
      rewardGrantsLast30Days: activity.rewardGrants,
    };
  }

  catalog(): Promise<{ plans: readonly SubscriptionPlan[]; settings: SubscriptionSettings }> {
    return this.dependencies.repository.catalog(async (transaction) => ({
      plans: await transaction.listPlans(false),
      settings: await transaction.getSettings(false),
    }));
  }

  createPlan(
    actorRef: string,
    requestId: string,
    input: SubscriptionPlanInput & { code: unknown },
  ): Promise<SubscriptionPlan> {
    const plan = createSubscriptionPlan({
      ...input,
      id: this.dependencies.newId(),
      now: this.dependencies.now(),
    });
    return this.dependencies.repository.catalog(async (transaction) => {
      if (!(await transaction.insertPlan(plan))) {
        throw new PlatformError('PLATFORM_INVALID', 'Plan code is already used.', 'code');
      }
      await transaction.appendAudit(
        this.audit(actorRef, requestId, {
          action: 'subscription_plan.created',
          resourceType: 'subscription_plan',
          resourceId: plan.id,
          tenantId: null,
          details: { code: plan.code, status: plan.status, monthlyPriceMad: plan.monthlyPriceMad },
        }),
      );
      return plan;
    });
  }

  updatePlan(
    actorRef: string,
    requestId: string,
    planId: string,
    expectedVersion: number,
    input: SubscriptionPlanInput,
  ): Promise<SubscriptionPlan> {
    return this.dependencies.repository.catalog(async (transaction) => {
      const plans = await transaction.listPlans(true);
      const current = plans.find((plan) => plan.id === planId);
      if (!current) throw new PlatformError('PLATFORM_NOT_FOUND', 'Plan not found.');
      if (current.version !== expectedVersion) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Plan has changed.');
      }
      const next = updateSubscriptionPlan(current, input, this.dependencies.now());
      const settings = await transaction.getSettings(false);
      if (settings.postTrialPlanId === planId && next.status !== 'PUBLISHED') {
        throw new PlatformError(
          'PLATFORM_INVALID',
          'The post-trial plan must stay published.',
          'status',
        );
      }
      if (!(await transaction.updatePlan(next, expectedVersion))) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Plan has changed.');
      }
      await transaction.appendAudit(
        this.audit(actorRef, requestId, {
          action: 'subscription_plan.updated',
          resourceType: 'subscription_plan',
          resourceId: planId,
          tenantId: null,
          details: {
            status: next.status,
            monthlyPriceMad: next.monthlyPriceMad,
            previousMonthlyPriceMad: current.monthlyPriceMad,
          },
        }),
      );
      return next;
    });
  }

  updateSettings(
    actorRef: string,
    requestId: string,
    expectedVersion: number,
    input: SubscriptionSettingsInput,
  ): Promise<SubscriptionSettings> {
    return this.dependencies.repository.catalog(async (transaction) => {
      const current = await transaction.getSettings(true);
      if (current.version !== expectedVersion) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Settings have changed.');
      }
      const plans = await transaction.listPlans(false);
      const next = updateSubscriptionSettings(current, input, plans, this.dependencies.now());
      if (!(await transaction.updateSettings(next, expectedVersion))) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Settings have changed.');
      }
      await transaction.appendAudit(
        this.audit(actorRef, requestId, {
          action: 'subscription_settings.updated',
          resourceType: 'subscription_settings',
          resourceId: 'singleton',
          tenantId: null,
          details: {
            trialDays: next.trialDays,
            semiannualDiscountPercent: next.semiannualDiscountPercent,
            annualDiscountPercent: next.annualDiscountPercent,
            postTrialPlanId: next.postTrialPlanId,
          },
        }),
      );
      return next;
    });
  }

  merchantSubscription(tenantId: string): Promise<MerchantSubscriptionView> {
    return this.dependencies.repository.tenant(tenantId, async (transaction) => {
      const createdAt = await transaction.findTenantCreatedAt(tenantId);
      if (createdAt === null) throw new PlatformError('PLATFORM_NOT_FOUND', 'Merchant not found.');
      const subscription = await transaction.findSubscription(tenantId, false);
      const settings = await transaction.getSettings();
      const effective = effectiveSubscriptionStatus({
        subscription,
        tenantCreatedAt: createdAt,
        trialDays: settings.trialDays,
        now: this.dependencies.now(),
      });
      return {
        tenantId,
        subscription,
        effectiveStatus: effective.status,
        effectiveTrialEndsAt: effective.trialEndsAt,
        payments: await transaction.listPayments(tenantId),
      };
    });
  }

  async assignSubscription(
    actorRef: string,
    requestId: string,
    tenantId: string,
    expectedVersion: number | null,
    input: { planId: string; billingPeriod: unknown; status: unknown; trialEndsAt: Date | null },
  ): Promise<MerchantSubscriptionView> {
    await this.dependencies.repository.tenant(tenantId, async (transaction) => {
      if ((await transaction.findTenantCreatedAt(tenantId)) === null) {
        throw new PlatformError('PLATFORM_NOT_FOUND', 'Merchant not found.');
      }
      const current = await transaction.findSubscription(tenantId, true);
      if ((current?.version ?? null) !== expectedVersion) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Subscription has changed.');
      }
      const plan = await transaction.findPlan(input.planId);
      if (!plan) throw new PlatformError('PLATFORM_INVALID', 'Plan not found.', 'planId');
      const next = assignTenantSubscription(current, {
        tenantId,
        plan,
        billingPeriod: input.billingPeriod,
        status: input.status,
        trialEndsAt: input.trialEndsAt,
        settings: await transaction.getSettings(),
        now: this.dependencies.now(),
      });
      if (!(await transaction.saveSubscription(next, expectedVersion))) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Subscription has changed.');
      }
      await transaction.appendAudit(
        this.audit(actorRef, requestId, {
          action: 'tenant_subscription.updated',
          resourceType: 'tenant_subscription',
          resourceId: tenantId,
          tenantId,
          details: {
            planCode: plan.code,
            billingPeriod: next.billingPeriod,
            status: next.status,
            priceMad: next.priceMad,
          },
        }),
      );
    });
    return this.merchantSubscription(tenantId);
  }

  async recordPayment(
    actorRef: string,
    requestId: string,
    tenantId: string,
    input: { amountMad: unknown; method: unknown; reference: unknown; receivedAt: Date },
  ): Promise<MerchantSubscriptionView> {
    await this.dependencies.repository.tenant(tenantId, async (transaction) => {
      const current = await transaction.findSubscription(tenantId, true);
      if (!current) {
        throw new PlatformError(
          'PLATFORM_INVALID',
          'Choose a plan before recording a payment.',
          'tenantId',
        );
      }
      const result = recordSubscriptionPayment(current, {
        ...input,
        id: this.dependencies.newId(),
        recordedBy: actorRef,
        now: this.dependencies.now(),
      });
      await transaction.insertPayment(result.payment);
      if (!(await transaction.saveSubscription(result.subscription, current.version))) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Subscription has changed.');
      }
      await transaction.appendAudit(
        this.audit(actorRef, requestId, {
          action: 'subscription_payment.recorded',
          resourceType: 'subscription_payment',
          resourceId: result.payment.id,
          tenantId,
          details: {
            amountMad: result.payment.amountMad,
            method: result.payment.method,
            coveredUntil: result.payment.coveredUntil.toISOString(),
          },
        }),
      );
    });
    return this.merchantSubscription(tenantId);
  }

  async cancelPayment(
    actorRef: string,
    requestId: string,
    tenantId: string,
    paymentId: string,
  ): Promise<MerchantSubscriptionView> {
    await this.dependencies.repository.tenant(tenantId, async (transaction) => {
      const current = await transaction.findSubscription(tenantId, true);
      if (!current) throw new PlatformError('PLATFORM_NOT_FOUND', 'Payment not found.');
      const result = cancelSubscriptionPayment(
        current,
        await transaction.listPayments(tenantId),
        paymentId,
        actorRef,
        this.dependencies.now(),
      );
      if (!(await transaction.cancelPayment(result.payment))) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Payment is already cancelled.');
      }
      if (!(await transaction.saveSubscription(result.subscription, current.version))) {
        throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Subscription has changed.');
      }
      await transaction.appendAudit(
        this.audit(actorRef, requestId, {
          action: 'subscription_payment.cancelled',
          resourceType: 'subscription_payment',
          resourceId: paymentId,
          tenantId,
          details: { amountMad: result.payment.amountMad },
        }),
      );
    });
    return this.merchantSubscription(tenantId);
  }
}
