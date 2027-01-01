import { randomUUID } from 'node:crypto';
import {
  assignTenantSubscription,
  createSubscriptionPlan,
  createTenant,
  recordSubscriptionPayment,
  type PlatformAuditEvent,
} from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresMerchantSignupRepository } from './merchant-signup';
import { PostgresPlatformRepository } from './platform-subscriptions';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid83-db-${randomUUID().slice(0, 8)}`;
const now = new Date('2026-12-16T12:00:00.000Z');

describe('PostgreSQL platform subscriptions (FID-83)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresPlatformRepository(runtimePool);
  const tenants = new PostgresMerchantSignupRepository(runtimePool);
  const planCode = `t${randomUUID().slice(0, 8)}`;
  const planId = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  function audit(event: Partial<PlatformAuditEvent>): PlatformAuditEvent {
    return {
      id: randomUUID(),
      actorRef: 'platform-operator:test',
      action: 'tenant_subscription.updated',
      resourceType: 'tenant_subscription',
      resourceId: tenantA,
      tenantId: tenantA,
      requestId: randomUUID(),
      occurredAt: now,
      details: {},
      ...event,
    };
  }

  async function cleanup(): Promise<void> {
    const ids = [tenantA, tenantB];
    await ownerPool.query(
      'DELETE FROM platform_audit_event WHERE tenant_id = ANY($1) OR resource_id = $2',
      [ids, planId],
    );
    for (const table of ['subscription_payment', 'tenant_subscription', 'audit_event'])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [ids]);
    await ownerPool.query('DELETE FROM subscription_plan WHERE id = $1', [planId]);
    await ownerPool.query('DELETE FROM tenant WHERE id = ANY($1)', [ids]);
  }

  beforeAll(async () => {
    await cleanup();
    for (const id of [tenantA, tenantB]) {
      await tenants.transaction(id, (transaction) =>
        transaction.insertTenant(
          createTenant({
            id,
            name: `Commerce ${id.slice(0, 4)}`,
            slug: `${testPrefix}-${id.slice(0, 6)}`,
            locale: 'fr-MA',
            brandConfiguration: { primaryColor: '#00838F' },
            now,
          }),
        ),
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await runtimePool.end();
    await ownerPool.end();
  });

  it('livre les offres de départ et les réglages, aux prix décidés (FID-112)', async () => {
    const catalog = await repository.catalog(async (transaction) => ({
      plans: await transaction.listPlans(false),
      settings: await transaction.getSettings(false),
    }));
    const seeded = catalog.plans.filter((plan) =>
      ['decouverte', 'commerce', 'reseau'].includes(plan.code),
    );
    expect(seeded.map((plan) => [plan.code, plan.monthlyPriceMad])).toEqual(
      expect.arrayContaining([
        ['decouverte', 0],
        ['commerce', 397],
        ['reseau', null],
      ]),
    );
    expect(catalog.settings.postTrialPlanId).toBe(
      seeded.find((plan) => plan.code === 'decouverte')?.id,
    );
  });

  it("crée une offre, refuse un code en double et une version périmée, et l'audite", async () => {
    const plan = createSubscriptionPlan({
      id: planId,
      code: planCode,
      name: 'Test',
      monthlyPriceMad: 150,
      maxCustomers: null,
      maxStores: 1,
      features: ['A'],
      status: 'PUBLISHED',
      now,
    });
    await repository.catalog(async (transaction) => {
      expect(await transaction.insertPlan(plan)).toBe(true);
      expect(await transaction.insertPlan({ ...plan, id: randomUUID() })).toBe(false);
      expect(await transaction.updatePlan({ ...plan, version: 2 }, 1)).toBe(true);
      expect(await transaction.updatePlan({ ...plan, version: 3 }, 1)).toBe(false);
      await transaction.appendAudit(
        audit({
          action: 'subscription_plan.created',
          resourceType: 'subscription_plan',
          resourceId: planId,
          tenantId: null,
        }),
      );
    });
    await expect(
      runtimePool.query("UPDATE subscription_plan SET code = 'pirate' WHERE id = $1", [planId]),
    ).rejects.toThrow(/permission denied/u);
  });

  it("écrit l'abonnement et le règlement dans l'enseigne, invisibles d'une autre", async () => {
    const settings = await repository.catalog((transaction) => transaction.getSettings(false));
    const plan = await repository.tenant(tenantA, (transaction) => transaction.findPlan(planId));
    if (!plan) throw new Error('plan missing');
    const subscription = assignTenantSubscription(null, {
      tenantId: tenantA,
      plan,
      billingPeriod: 'MONTHLY',
      status: 'ACTIVE',
      trialEndsAt: null,
      settings,
      now,
    });
    const paid = recordSubscriptionPayment(subscription, {
      id: randomUUID(),
      amountMad: 150,
      method: 'VIREMENT',
      reference: 'VIR-1',
      receivedAt: now,
      recordedBy: 'platform-operator:test',
      now,
    });
    await repository.tenant(tenantA, async (transaction) => {
      expect(await transaction.saveSubscription(subscription, null)).toBe(true);
      expect(await transaction.saveSubscription(subscription, null)).toBe(false);
      await transaction.insertPayment(paid.payment);
      expect(await transaction.saveSubscription(paid.subscription, 1)).toBe(true);
      await transaction.appendAudit(audit({}));
    });

    await repository.tenant(tenantB, async (transaction) => {
      expect(await transaction.findSubscription(tenantA, false)).toBeNull();
      expect(await transaction.listPayments(tenantA)).toEqual([]);
    });
    await expect(
      repository.tenant(tenantB, (transaction) =>
        transaction.insertPayment({ ...paid.payment, id: randomUUID() }),
      ),
    ).rejects.toThrow(/row-level security/u);

    const merchants = await repository.listMerchants();
    expect(merchants.find((row) => row.tenantId === tenantA)).toMatchObject({
      planCode,
      subscriptionStatus: 'ACTIVE',
      priceMad: 150,
      activeMembers: 0,
    });
    expect(merchants.find((row) => row.tenantId === tenantB)).toMatchObject({
      planCode: null,
      subscriptionStatus: null,
    });
  });

  it('ne modifie un règlement que pour l’annuler, une seule fois', async () => {
    const [payment] = await repository.tenant(tenantA, (transaction) =>
      transaction.listPayments(tenantA),
    );
    if (!payment) throw new Error('payment missing');
    await expect(
      repository.tenant(tenantA, (transaction) =>
        transaction.cancelPayment({ ...payment, cancelledAt: now, cancelledBy: 'op' }),
      ),
    ).resolves.toBe(true);
    await expect(
      repository.tenant(tenantA, (transaction) =>
        transaction.cancelPayment({ ...payment, cancelledAt: now, cancelledBy: 'op' }),
      ),
    ).resolves.toBe(false);
    await expect(
      runtimePool.query('UPDATE subscription_payment SET amount_mad = 1 WHERE id = $1', [
        payment.id,
      ]),
    ).rejects.toThrow(/permission denied/u);
    await expect(
      runtimePool.query('DELETE FROM subscription_payment WHERE id = $1', [payment.id]),
    ).rejects.toThrow(/permission denied/u);
    await expect(
      runtimePool.query('DELETE FROM platform_audit_event WHERE tenant_id = $1', [tenantA]),
    ).rejects.toThrow(/permission denied/u);
  });

  it('agrège l’activité du réseau sans donnée de client', async () => {
    const activity = await repository.networkActivity(new Date('2026-11-16T00:00:00Z'));
    expect(Object.keys(activity).sort()).toEqual([
      'acceptedActivities',
      'activeMembers',
      'rewardGrants',
    ]);
    expect(activity.activeMembers).toBeGreaterThanOrEqual(0);
  });
});
