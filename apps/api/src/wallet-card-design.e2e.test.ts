import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import { renderWalletCardImage } from './wallet-card-image';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid114-${randomUUID().slice(0, 8)}`;
const design = {
  cardColor: '#3B2116',
  stampColor: '#F4C98B',
  font: 'ELEGANT',
  pattern: 'ZELLIGE',
  stampIcon: 'TASSE',
} as const;
const size = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

describe('Wallet card design API (FID-114)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const owner = { authorization: 'Bearer design-owner' };
  const stranger = { authorization: 'Bearer design-stranger' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantId = '';
  let url = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('design-owner', `${testPrefix}-owner`, 'Design owner');
    sessions.register('design-stranger', `${testPrefix}-stranger`, 'Stranger');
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
        name: 'Café <Démo> & Fils',
        slug: `${testPrefix}-tenant`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#112233' },
      },
    });
    tenantId = tenant.json<{ id: string }>().id;
    url = `/v1/tenants/${tenantId}/wallet-card-design`;
  });

  afterAll(async () => {
    await closeApplication();
    const tenants = 'SELECT id FROM tenant WHERE slug LIKE $1';
    for (const table of ['wallet_card_design', 'audit_event', 'staff_membership'])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  const image = (file: string, version: number | string = 1, id = tenantId) =>
    server.inject({ method: 'GET', url: `/v1/public/wallet-card-images/${id}/${version}/${file}` });

  it('starts from the brand colour, then saves colours, style and logo', async () => {
    const initial = await server.inject({ method: 'GET', url, headers: owner });
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.headers['cache-control']).toBe('no-store');
    expect(initial.json()).toMatchObject({
      merchantName: 'Café <Démo> & Fils',
      version: 0,
      design: { cardColor: '#112233' },
      logoPngBase64: null,
      updatedAt: null,
    });

    const logo = renderWalletCardImage(
      { merchantName: 'Logo', design, logoPng: null },
      { kind: 'pastille' },
    ).toString('base64');
    const saved = await server.inject({
      method: 'PUT',
      url,
      headers: owner,
      payload: { ...design, logoPngBase64: logo },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ version: 1, design, logoPngBase64: logo });
    const kept = await server.inject({ method: 'PUT', url, headers: owner, payload: design });
    expect(kept.json()).toMatchObject({ version: 2, logoPngBase64: logo });
    const removed = await server.inject({
      method: 'PUT',
      url,
      headers: owner,
      payload: { ...design, logoPngBase64: null },
    });
    expect(removed.json()).toMatchObject({ version: 3, logoPngBase64: null });
  });

  it('refuses unknown values, files that are not a PNG and other businesses', async () => {
    const oversized = Buffer.alloc(40);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(oversized);
    oversized.write('IHDR', 12, 'latin1');
    oversized.writeUInt32BE(5000, 16);
    oversized.writeUInt32BE(10, 20);
    oversized.write('IEND', 32, 'latin1');
    for (const change of [
      { cardColor: 'red' },
      { font: 'COMIC' },
      { text: 'Promo' },
      { logoPngBase64: Buffer.from('<svg onload="alert(1)"/>').toString('base64') },
      { logoPngBase64: oversized.toString('base64') },
    ]) {
      const response = await server.inject({
        method: 'PUT',
        url,
        headers: owner,
        payload: { ...design, ...change },
      });
      expect(response.statusCode, JSON.stringify(change)).toBe(422);
      expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect((await server.inject({ method: 'GET', url, headers: stranger })).statusCode).toBe(403);
    expect(
      (await server.inject({ method: 'PUT', url, headers: stranger, payload: design })).statusCode,
    ).toBe(403);
    expect((await server.inject({ method: 'GET', url })).statusCode).toBe(401);
  });

  it('serves the card images publicly, in the sizes Apple and Google expect', async () => {
    for (const [file, expected] of [
      ['nom.png', [480, 150]],
      ['pastille.png', [660, 660]],
      ['motif.png', [1125, 432]],
      ['motif-large.png', [1032, 336]],
      ['tampons-4-10.png', [1125, 432]],
      ['tampons-large-10-10.png', [1032, 336]],
    ] as const) {
      const response = await image(file, 3);
      expect(response.statusCode, file).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(size(response.rawPayload), file).toEqual(expected);
    }
    // Ancienne version : image actuelle, gardée peu de temps.
    const old = await image('nom.png', 1);
    expect(old.statusCode).toBe(200);
    expect(old.headers['cache-control']).toBe('public, max-age=300');
    for (const response of [
      await image('tampons-11-10.png'),
      await image('tampons-1-21.png'),
      await image('tampons-0-0.png'),
      await image('secret.png'),
      await image('nom.svg'),
      await image('nom.png', 'x'),
      await image('nom.png', 1, randomUUID()),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ code: 'WALLET_CARD_IMAGE_NOT_FOUND' });
    }
  });
});
