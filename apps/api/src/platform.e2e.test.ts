import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { publicOffersSchema } from '@fideleo/contracts';
import { runMigrations } from '@fideleo/database';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
// Base dédiée : la console modifie les offres et réglages, détruits avec la base.
const database = `fideleo_fid83_api_${randomUUID().replaceAll('-', '')}`;
const inDatabase = (value: string, name: string) => {
  const url = new URL(value);
  url.pathname = `/${name}`;
  return url.toString();
};
const operatorSubject = `user_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
const commercePlanId = '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a02';

describe('platform console API (FID-83)', () => {
  const admin = new Pool({ connectionString: migrationUrl });
  let owner: Pool;
  const sessions = new FakeSessionAuthenticator();
  const operator = { authorization: 'Bearer operator-token' };
  const merchant = { authorization: 'Bearer merchant-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let previousOperators: string | undefined;
  let tenantId = '';

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${database}`);
    owner = new Pool({ connectionString: inDatabase(migrationUrl, database) });
    await runMigrations(owner, path.resolve('packages/database/migrations'));
    process.env.DATABASE_URL = inDatabase(runtimeUrl, database);
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    previousOperators = process.env.FIDELEO_PLATFORM_OPERATORS;
    process.env.FIDELEO_PLATFORM_OPERATORS = operatorSubject;
    sessions.register('operator-token', operatorSubject, 'ayoub');
    sessions.register('merchant-token', `user_${randomUUID().slice(0, 12)}x`, 'Youssef');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();

    const signup = await server.inject({
      method: 'POST',
      url: '/v1/business/signup',
      headers: merchant,
      payload: {
        businessName: 'Café Atlas',
        activity: 'CAFE',
        city: 'Essaouira',
        whatsappPhone: '0612345678',
      },
    });
    tenantId = signup.json<{ tenantId: string }>().tenantId;
  }, 60_000);

  afterAll(async () => {
    if (previousOperators === undefined) delete process.env.FIDELEO_PLATFORM_OPERATORS;
    else process.env.FIDELEO_PLATFORM_OPERATORS = previousOperators;
    await closeApplication();
    await owner.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  });

  it('ne montre au public que les offres publiées, sans compte (FID-108)', async () => {
    const response = await server.inject({ method: 'GET', url: '/v1/public/offers' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = publicOffersSchema.parse(response.json());
    expect(body.offers).toEqual([
      {
        code: 'decouverte',
        name: 'Découverte',
        monthlyPriceMad: 0,
        maxCustomers: 30,
        maxStores: 1,
        features: ['Toutes les fonctions', 'Sans carte bancaire'],
      },
      {
        code: 'commerce',
        name: 'Commerce',
        monthlyPriceMad: 397,
        maxCustomers: null,
        maxStores: 1,
        features: ['Clients illimités', 'Toutes les fonctions', 'Prix par point de vente'],
      },
    ]);
    expect(body).toMatchObject({ semiannualDiscountPercent: 17, annualDiscountPercent: 17 });
  });

  it('refuse la console sans session et à un commerçant', async () => {
    expect((await server.inject({ method: 'GET', url: '/v1/platform/me' })).statusCode).toBe(401);
    for (const url of ['/v1/platform/me', '/v1/platform/merchants', '/v1/platform/catalog']) {
      const response = await server.inject({ method: 'GET', url, headers: merchant });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: 'PLATFORM_ACCESS_DENIED' });
    }
    const write = await server.inject({
      method: 'PUT',
      url: '/v1/platform/settings',
      headers: merchant,
      payload: {},
    });
    expect(write.statusCode).toBe(403);
  });

  it('ouvre la console au superadmin et liste les commerces sans donnée de client', async () => {
    const me = await server.inject({ method: 'GET', url: '/v1/platform/me', headers: operator });
    expect(me.json()).toEqual({ displayName: 'ayoub' });

    const merchants = await server.inject({
      method: 'GET',
      url: '/v1/platform/merchants',
      headers: operator,
    });
    expect(merchants.statusCode).toBe(200);
    expect(merchants.json().items).toEqual([
      expect.objectContaining({
        tenantId,
        tenantName: 'Café Atlas',
        activity: 'CAFE',
        city: 'Essaouira',
        planCode: null,
        status: 'TRIAL',
        activeMembers: 0,
      }),
    ]);
    expect(JSON.stringify(merchants.json())).not.toContain('+212');

    const overview = await server.inject({
      method: 'GET',
      url: '/v1/platform/overview',
      headers: operator,
    });
    expect(overview.json()).toMatchObject({
      merchants: 1,
      newMerchantsLast30Days: 1,
      byStatus: { TRIAL: 1, ACTIVE: 0 },
      monthlyRecurringMad: 0,
    });
  });

  it('fixe les prix, souscrit, enregistre puis annule un règlement', async () => {
    const catalog = await server.inject({
      method: 'GET',
      url: '/v1/platform/catalog',
      headers: operator,
    });
    const commerce = catalog
      .json<{ plans: { id: string; version: number; monthlyPriceMad: number | null }[] }>()
      .plans.find((plan) => plan.id === commercePlanId);
    expect(commerce).toMatchObject({ monthlyPriceMad: 397 });

    const unpriced = await server.inject({
      method: 'PUT',
      url: `/v1/platform/plans/${commercePlanId}`,
      headers: operator,
      payload: {
        name: 'Commerce',
        monthlyPriceMad: null,
        maxCustomers: null,
        maxStores: 1,
        features: [],
        status: 'PUBLISHED',
        expectedVersion: 2,
      },
    });
    expect(unpriced.statusCode).toBe(422);

    const priced = await server.inject({
      method: 'PUT',
      url: `/v1/platform/plans/${commercePlanId}`,
      headers: operator,
      payload: {
        name: 'Commerce',
        monthlyPriceMad: 199,
        maxCustomers: null,
        maxStores: 1,
        features: ['Clients illimités'],
        status: 'PUBLISHED',
        expectedVersion: 2,
      },
    });
    expect(priced.statusCode).toBe(200);
    expect(priced.json()).toMatchObject({ version: 3, status: 'PUBLISHED' });

    const settings = await server.inject({
      method: 'PUT',
      url: '/v1/platform/settings',
      headers: operator,
      payload: {
        trialDays: 30,
        semiannualDiscountPercent: 10,
        annualDiscountPercent: 20,
        postTrialPlanId: '0b7a3c2e-83f1-4d6a-9a51-6f0c2d8e1a01',
        expectedVersion: 2,
      },
    });
    expect(settings.statusCode).toBe(200);

    const assigned = await server.inject({
      method: 'PUT',
      url: `/v1/platform/merchants/${tenantId}/subscription`,
      headers: operator,
      payload: {
        planId: commercePlanId,
        billingPeriod: 'ANNUAL',
        status: 'ACTIVE',
        expectedVersion: null,
      },
    });
    expect(assigned.statusCode).toBe(200);
    expect(assigned.json()).toMatchObject({
      status: 'PAST_DUE',
      subscription: { priceMad: 1910, version: 1 },
    });

    const stale = await server.inject({
      method: 'PUT',
      url: `/v1/platform/merchants/${tenantId}/subscription`,
      headers: operator,
      payload: {
        planId: commercePlanId,
        billingPeriod: 'MONTHLY',
        status: 'ACTIVE',
        expectedVersion: null,
      },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'PLATFORM_VERSION_CONFLICT' });

    const paid = await server.inject({
      method: 'POST',
      url: `/v1/platform/merchants/${tenantId}/payments`,
      headers: operator,
      payload: {
        amountMad: 1910,
        method: 'VIREMENT',
        reference: 'VIR-2026-001',
        receivedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    expect(paid.statusCode).toBe(201);
    const paidBody = paid.json<{ status: string; payments: { id: string }[] }>();
    expect(paidBody.status).toBe('ACTIVE');
    expect(paidBody.payments).toHaveLength(1);

    const overview = await server.inject({
      method: 'GET',
      url: '/v1/platform/overview',
      headers: operator,
    });
    expect(overview.json()).toMatchObject({ byStatus: { ACTIVE: 1 }, monthlyRecurringMad: 159 });

    const cancelled = await server.inject({
      method: 'POST',
      url: `/v1/platform/merchants/${tenantId}/payments/${paidBody.payments[0]?.id}/cancel`,
      headers: operator,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({
      status: 'PAST_DUE',
      payments: [{ cancelledAt: expect.any(String) }],
    });

    const audit = await owner.query<{ action: string; actor_ref: string }>(
      'SELECT action, actor_ref FROM platform_audit_event ORDER BY occurred_at, action',
    );
    expect(audit.rows.map((row) => row.action).sort()).toEqual([
      'subscription_payment.cancelled',
      'subscription_payment.recorded',
      'subscription_plan.updated',
      'subscription_settings.updated',
      'tenant_subscription.updated',
    ]);
    expect(new Set(audit.rows.map((row) => row.actor_ref))).toEqual(
      new Set([`platform-operator:${operatorSubject}`]),
    );
  });

  it('répond 404 pour un commerce inconnu', async () => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/platform/merchants/${randomUUID()}/subscription`,
      headers: operator,
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'PLATFORM_NOT_FOUND' });
  });
});
