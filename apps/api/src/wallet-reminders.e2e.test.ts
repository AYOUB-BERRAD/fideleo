import { randomUUID } from 'node:crypto';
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
const testPrefix = `fid88-api-${randomUUID().slice(0, 8)}`;

describe('Wallet reminders API (FID-88)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const owner = { authorization: 'Bearer reminders-owner' };
  const stranger = { authorization: 'Bearer reminders-stranger' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('reminders-owner', `${testPrefix}-owner`, 'Reminders owner');
    sessions.register('reminders-stranger', `${testPrefix}-stranger`, 'Stranger');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();

    const tenant = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: owner,
      payload: {
        name: 'Café Relances',
        slug: `${testPrefix}-tenant`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#112233' },
      },
    });
    tenantId = tenant.json<{ id: string }>().id;
  });

  afterAll(async () => {
    await closeApplication();
    const tenants = 'SELECT id FROM tenant WHERE slug LIKE $1';
    for (const table of ['wallet_reminder_setting', 'audit_event', 'staff_membership'])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  it('shows the defaults with text previews, then saves new settings', async () => {
    const url = `/v1/tenants/${tenantId}/wallet-reminders`;
    const initial = await server.inject({ method: 'GET', url, headers: owner });
    expect(initial.statusCode).toBe(200);
    expect(initial.headers['cache-control']).toBe('no-store');
    expect(initial.json()).toEqual({
      tenantId,
      settings: {
        welcomeEnabled: true,
        rewardReadyEnabled: true,
        winbackEnabled: true,
        winbackDays: 30,
        birthdayEnabled: true,
      },
      previews: [
        expect.objectContaining({ kind: 'WELCOME', header: 'Bienvenue chez Café Relances' }),
        expect.objectContaining({ kind: 'REWARD_READY' }),
        expect.objectContaining({ kind: 'WINBACK', header: 'Café Relances pense à vous' }),
      ],
      birthdayPreview: expect.objectContaining({ header: 'Joyeux anniversaire !' }),
      sentLast30Days: { welcome: 0, rewardReady: 0, winback: 0, birthday: 0 },
    });

    const settings = {
      welcomeEnabled: true,
      rewardReadyEnabled: false,
      winbackEnabled: true,
      winbackDays: 45,
      birthdayEnabled: false,
    };
    const saved = await server.inject({ method: 'PUT', url, headers: owner, payload: settings });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ settings });
    const reread = await server.inject({ method: 'GET', url, headers: owner });
    expect(reread.json()).toMatchObject({ settings });

    // Client de l'étape 1 sans birthdayEnabled : le réglage enregistré est conservé.
    const stepOne: Partial<typeof settings> = { ...settings };
    delete stepOne.birthdayEnabled;
    const kept = await server.inject({ method: 'PUT', url, headers: owner, payload: stepOne });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(kept.json()).toMatchObject({ settings: { birthdayEnabled: false } });
  });

  it('refuses invalid settings and staff of other businesses', async () => {
    const url = `/v1/tenants/${tenantId}/wallet-reminders`;
    for (const payload of [
      {
        welcomeEnabled: true,
        rewardReadyEnabled: true,
        winbackEnabled: true,
        winbackDays: 7,
        birthdayEnabled: true,
      },
      { welcomeEnabled: true, rewardReadyEnabled: true, winbackEnabled: true },
      {
        welcomeEnabled: true,
        rewardReadyEnabled: true,
        winbackEnabled: true,
        winbackDays: 30,
        birthdayEnabled: true,
        text: 'Promo -50 %',
      },
    ]) {
      const response = await server.inject({ method: 'PUT', url, headers: owner, payload });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect((await server.inject({ method: 'GET', url, headers: stranger })).statusCode).toBe(403);
    expect(
      (
        await server.inject({
          method: 'PUT',
          url,
          headers: stranger,
          payload: {
            welcomeEnabled: false,
            rewardReadyEnabled: false,
            winbackEnabled: false,
            winbackDays: 30,
            birthdayEnabled: false,
          },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('shows the merchant message state and refuses an empty audience or text (FID-89)', async () => {
    const url = `/v1/tenants/${tenantId}/wallet-messages`;
    const initial = await server.inject({ method: 'GET', url, headers: owner });
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.headers['cache-control']).toBe('no-store');
    expect(initial.json()).toEqual({ tenantId, audience: 0, nextAllowedAt: null, items: [] });

    for (const payload of [
      { header: '', body: 'Texte' },
      { header: 'Titre', body: 'x'.repeat(201) },
      { header: 'Titre', body: 'Texte', audience: 'all' },
      { header: '   ', body: 'Texte' },
    ]) {
      const invalid = await server.inject({ method: 'POST', url, headers: owner, payload });
      expect(invalid.statusCode, invalid.body).toBe(422);
      expect(invalid.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    const nobody = await server.inject({
      method: 'POST',
      url,
      headers: owner,
      payload: { header: 'Offre du jour', body: 'Un café offert pour deux achetés.' },
    });
    expect(nobody.statusCode, nobody.body).toBe(409);
    expect(nobody.json()).toMatchObject({ code: 'WALLET_MESSAGE_NO_AUDIENCE' });
    expect((await server.inject({ method: 'GET', url, headers: owner })).json()).toMatchObject({
      items: [],
    });
    for (const method of ['GET', 'POST'] as const)
      expect(
        (
          await server.inject({
            method,
            url,
            headers: stranger,
            payload: method === 'POST' ? { header: 'Titre', body: 'Texte' } : undefined,
          })
        ).statusCode,
      ).toBe(403);
  });
});
