import type {
  BillingPeriod,
  PlatformAuditEvent,
  PlatformCatalogTransaction,
  PlatformMerchantRow,
  PlatformNetworkActivity,
  PlatformRepository,
  PlatformTenantTransaction,
  StoredSubscriptionStatus,
  SubscriptionPayment,
  SubscriptionPaymentMethod,
  SubscriptionPlan,
  SubscriptionPlanStatus,
  SubscriptionSettings,
  TenantSubscription,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withPlatformTransaction, withTenantTransaction } from './tenant-context';

interface PlanRow {
  id: string;
  code: string;
  name: string;
  monthly_price_mad: number | null;
  max_customers: number | null;
  max_stores: number | null;
  features: string[];
  status: SubscriptionPlanStatus;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface SettingsRow {
  trial_days: number | null;
  semiannual_discount_percent: number | null;
  annual_discount_percent: number | null;
  post_trial_plan_id: string | null;
  version: number;
  updated_at: Date;
}

interface SubscriptionRow {
  tenant_id: string;
  plan_id: string;
  billing_period: BillingPeriod;
  price_mad: number | null;
  status: StoredSubscriptionStatus;
  trial_ends_at: Date | null;
  paid_until: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface PaymentRow {
  id: string;
  tenant_id: string;
  amount_mad: number;
  method: SubscriptionPaymentMethod;
  reference: string | null;
  received_at: Date;
  covered_until: Date;
  recorded_by: string;
  recorded_at: Date;
  cancelled_at: Date | null;
  cancelled_by: string | null;
}

const PLAN_COLUMNS = `id, code, name, monthly_price_mad, max_customers, max_stores, features, status,
  version, created_at, updated_at`;
const SETTINGS_COLUMNS = `trial_days, semiannual_discount_percent, annual_discount_percent,
  post_trial_plan_id, version, updated_at`;
const SUBSCRIPTION_COLUMNS = `tenant_id, plan_id, billing_period, price_mad, status, trial_ends_at,
  paid_until, version, created_at, updated_at`;
const PAYMENT_COLUMNS = `id, tenant_id, amount_mad, method, reference, received_at, covered_until,
  recorded_by, recorded_at, cancelled_at, cancelled_by`;

function toPlan(row: PlanRow): SubscriptionPlan {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    monthlyPriceMad: row.monthly_price_mad,
    maxCustomers: row.max_customers,
    maxStores: row.max_stores,
    features: row.features,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSettings(row: SettingsRow): SubscriptionSettings {
  return {
    trialDays: row.trial_days,
    semiannualDiscountPercent: row.semiannual_discount_percent,
    annualDiscountPercent: row.annual_discount_percent,
    postTrialPlanId: row.post_trial_plan_id,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function toSubscription(row: SubscriptionRow): TenantSubscription {
  return {
    tenantId: row.tenant_id,
    planId: row.plan_id,
    billingPeriod: row.billing_period,
    priceMad: row.price_mad,
    status: row.status,
    trialEndsAt: row.trial_ends_at,
    paidUntil: row.paid_until,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPayment(row: PaymentRow): SubscriptionPayment {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    amountMad: row.amount_mad,
    method: row.method,
    reference: row.reference,
    receivedAt: row.received_at,
    coveredUntil: row.covered_until,
    recordedBy: row.recorded_by,
    recordedAt: row.recorded_at,
    cancelledAt: row.cancelled_at,
    cancelledBy: row.cancelled_by,
  };
}

async function appendPlatformAudit(client: PoolClient, event: PlatformAuditEvent): Promise<void> {
  await client.query(
    `INSERT INTO platform_audit_event
       (id, actor_ref, action, resource_type, resource_id, tenant_id, request_id, occurred_at,
        details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      event.id,
      event.actorRef,
      event.action,
      event.resourceType,
      event.resourceId,
      event.tenantId,
      event.requestId,
      event.occurredAt,
      JSON.stringify(event.details),
    ],
  );
}

async function readSettings(client: PoolClient, lock: boolean): Promise<SubscriptionSettings> {
  const result = await client.query<SettingsRow>(
    `SELECT ${SETTINGS_COLUMNS} FROM subscription_settings WHERE singleton${lock ? ' FOR UPDATE' : ''}`,
  );
  const row = result.rows[0];
  if (!row) throw new Error('Subscription settings are missing.');
  return toSettings(row);
}

class PostgresPlatformCatalogTransaction implements PlatformCatalogTransaction {
  constructor(private readonly client: PoolClient) {}

  async listPlans(lock: boolean): Promise<readonly SubscriptionPlan[]> {
    const result = await this.client.query<PlanRow>(
      `SELECT ${PLAN_COLUMNS} FROM subscription_plan
       ORDER BY monthly_price_mad ASC NULLS LAST, created_at, id${lock ? ' FOR UPDATE' : ''}`,
    );
    return result.rows.map(toPlan);
  }

  async insertPlan(plan: SubscriptionPlan): Promise<boolean> {
    const result = await this.client.query(
      `INSERT INTO subscription_plan (${PLAN_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (code) DO NOTHING`,
      [
        plan.id,
        plan.code,
        plan.name,
        plan.monthlyPriceMad,
        plan.maxCustomers,
        plan.maxStores,
        plan.features,
        plan.status,
        plan.version,
        plan.createdAt,
        plan.updatedAt,
      ],
    );
    return result.rowCount === 1;
  }

  async updatePlan(plan: SubscriptionPlan, expectedVersion: number): Promise<boolean> {
    const result = await this.client.query(
      `UPDATE subscription_plan
       SET name = $2, monthly_price_mad = $3, max_customers = $4, max_stores = $5, features = $6,
           status = $7, version = $8, updated_at = $9
       WHERE id = $1 AND version = $10`,
      [
        plan.id,
        plan.name,
        plan.monthlyPriceMad,
        plan.maxCustomers,
        plan.maxStores,
        plan.features,
        plan.status,
        plan.version,
        plan.updatedAt,
        expectedVersion,
      ],
    );
    return result.rowCount === 1;
  }

  getSettings(lock: boolean): Promise<SubscriptionSettings> {
    return readSettings(this.client, lock);
  }

  async updateSettings(settings: SubscriptionSettings, expectedVersion: number): Promise<boolean> {
    const result = await this.client.query(
      `UPDATE subscription_settings
       SET trial_days = $1, semiannual_discount_percent = $2, annual_discount_percent = $3,
           post_trial_plan_id = $4, version = $5, updated_at = $6
       WHERE singleton AND version = $7`,
      [
        settings.trialDays,
        settings.semiannualDiscountPercent,
        settings.annualDiscountPercent,
        settings.postTrialPlanId,
        settings.version,
        settings.updatedAt,
        expectedVersion,
      ],
    );
    return result.rowCount === 1;
  }

  appendAudit(event: PlatformAuditEvent): Promise<void> {
    return appendPlatformAudit(this.client, event);
  }
}

class PostgresPlatformTenantTransaction implements PlatformTenantTransaction {
  constructor(private readonly client: PoolClient) {}

  async findTenantCreatedAt(tenantId: string): Promise<Date | null> {
    const result = await this.client.query<{ created_at: Date }>(
      'SELECT created_at FROM tenant WHERE id = $1',
      [tenantId],
    );
    return result.rows[0]?.created_at ?? null;
  }

  async findSubscription(tenantId: string, lock: boolean): Promise<TenantSubscription | null> {
    const result = await this.client.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS} FROM tenant_subscription
       WHERE tenant_id = $1${lock ? ' FOR UPDATE' : ''}`,
      [tenantId],
    );
    const row = result.rows[0];
    return row ? toSubscription(row) : null;
  }

  async saveSubscription(
    subscription: TenantSubscription,
    expectedVersion: number | null,
  ): Promise<boolean> {
    const values = [
      subscription.tenantId,
      subscription.planId,
      subscription.billingPeriod,
      subscription.priceMad,
      subscription.status,
      subscription.trialEndsAt,
      subscription.paidUntil,
      subscription.version,
      subscription.createdAt,
      subscription.updatedAt,
    ];
    const result =
      expectedVersion === null
        ? await this.client.query(
            `INSERT INTO tenant_subscription (${SUBSCRIPTION_COLUMNS})
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (tenant_id) DO NOTHING`,
            values,
          )
        : await this.client.query(
            `UPDATE tenant_subscription
             SET plan_id = $2, billing_period = $3, price_mad = $4, status = $5,
                 trial_ends_at = $6, paid_until = $7, version = $8, updated_at = $10
             WHERE tenant_id = $1 AND version = $11 AND created_at = $9`,
            [...values, expectedVersion],
          );
    return result.rowCount === 1;
  }

  async listPayments(tenantId: string): Promise<readonly SubscriptionPayment[]> {
    const result = await this.client.query<PaymentRow>(
      `SELECT ${PAYMENT_COLUMNS} FROM subscription_payment
       WHERE tenant_id = $1 ORDER BY received_at DESC, recorded_at DESC, id`,
      [tenantId],
    );
    return result.rows.map(toPayment);
  }

  async insertPayment(payment: SubscriptionPayment): Promise<void> {
    await this.client.query(
      `INSERT INTO subscription_payment (${PAYMENT_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        payment.id,
        payment.tenantId,
        payment.amountMad,
        payment.method,
        payment.reference,
        payment.receivedAt,
        payment.coveredUntil,
        payment.recordedBy,
        payment.recordedAt,
        payment.cancelledAt,
        payment.cancelledBy,
      ],
    );
  }

  async cancelPayment(payment: SubscriptionPayment): Promise<boolean> {
    const result = await this.client.query(
      `UPDATE subscription_payment SET cancelled_at = $3, cancelled_by = $4
       WHERE id = $1 AND tenant_id = $2 AND cancelled_at IS NULL`,
      [payment.id, payment.tenantId, payment.cancelledAt, payment.cancelledBy],
    );
    return result.rowCount === 1;
  }

  async findPlan(planId: string): Promise<SubscriptionPlan | null> {
    const result = await this.client.query<PlanRow>(
      `SELECT ${PLAN_COLUMNS} FROM subscription_plan WHERE id = $1`,
      [planId],
    );
    const row = result.rows[0];
    return row ? toPlan(row) : null;
  }

  getSettings(): Promise<SubscriptionSettings> {
    return readSettings(this.client, false);
  }

  appendAudit(event: PlatformAuditEvent): Promise<void> {
    return appendPlatformAudit(this.client, event);
  }
}

/**
 * FID-83 (ADR-017) : console superadmin. Les lectures multi-enseignes passent uniquement par les
 * fonctions `fideleo_platform_*` ; abonnements et règlements s'écrivent dans le contexte RLS de
 * l'enseigne concernée.
 */
export class PostgresPlatformRepository implements PlatformRepository {
  constructor(private readonly pool: Pool) {}

  async listMerchants(): Promise<readonly PlatformMerchantRow[]> {
    const result = await this.pool.query<{
      tenant_id: string;
      tenant_name: string;
      tenant_status: string;
      created_at: Date;
      activity: string | null;
      city: string | null;
      plan_code: string | null;
      plan_name: string | null;
      billing_period: BillingPeriod | null;
      price_mad: number | null;
      subscription_status: StoredSubscriptionStatus | null;
      trial_ends_at: Date | null;
      paid_until: Date | null;
      active_members: string;
      last_activity_at: Date | null;
    }>('SELECT * FROM fideleo_platform_list_merchants()');
    return result.rows.map((row) => ({
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      tenantStatus: row.tenant_status,
      createdAt: row.created_at,
      activity: row.activity,
      city: row.city,
      planCode: row.plan_code,
      planName: row.plan_name,
      billingPeriod: row.billing_period,
      priceMad: row.price_mad,
      subscriptionStatus: row.subscription_status,
      trialEndsAt: row.trial_ends_at,
      paidUntil: row.paid_until,
      activeMembers: Number(row.active_members),
      lastActivityAt: row.last_activity_at,
    }));
  }

  async networkActivity(since: Date): Promise<PlatformNetworkActivity> {
    const result = await this.pool.query<{
      active_members: string;
      accepted_activities: string;
      reward_grants: string;
    }>('SELECT * FROM fideleo_platform_network_activity($1)', [since]);
    const row = result.rows[0];
    return {
      activeMembers: Number(row?.active_members ?? 0),
      acceptedActivities: Number(row?.accepted_activities ?? 0),
      rewardGrants: Number(row?.reward_grants ?? 0),
    };
  }

  catalog<T>(operation: (transaction: PlatformCatalogTransaction) => Promise<T>): Promise<T> {
    return withPlatformTransaction(this.pool, (client) =>
      operation(new PostgresPlatformCatalogTransaction(client)),
    );
  }

  tenant<T>(
    tenantId: string,
    operation: (transaction: PlatformTenantTransaction) => Promise<T>,
  ): Promise<T> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      operation(new PostgresPlatformTenantTransaction(client)),
    );
  }
}
