import { customerContactAttestation, customerContactsResponseSchema } from '@fideleo/contracts';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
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
const prefix = `fid107-api-${randomUUID().slice(0, 8)}`;
const previous = process.env.CUSTOMER_IMPORT_ENABLED;

describe('Imported customer contacts API (FID-107)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl, max: 1 });
  const sessions = new FakeSessionAuthenticator();
  const owner = { authorization: 'Bearer contacts-owner' };
  const roles = ['MANAGER', 'CASHIER', 'MARKETING', 'ANALYST'] as const;
  const closers: (() => Promise<void>)[] = [];
  let open: FastifyInstance;
  let closed: FastifyInstance;
  let tenantId = '';
  let url = '';

  async function start(enabled: string): Promise<FastifyInstance> {
    process.env.CUSTOMER_IMPORT_ENABLED = enabled;
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    closers.push(() => application.close());
    const server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    return server;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('contacts-owner', `${prefix}-owner`, 'Owner');
    open = await start('true');
    closed = await start('');
    const tenant = await open.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: owner,
      payload: {
        name: 'Café Invitations',
        slug: `${prefix}-tenant`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#112233' },
      },
    });
    tenantId = tenant.json<{ id: string }>().id;
    url = `/v1/tenants/${tenantId}/customer-contacts`;
    for (const role of roles) {
      sessions.register(`contacts-${role}`, `${prefix}-${role}`, role);
      const userId = randomUUID();
      await ownerPool.query(
        `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
         VALUES ($1, 'workos', $2, $3, 'ACTIVE', now(), now())`,
        [userId, `${prefix}-${role}`, role],
      );
      await ownerPool.query(
        `INSERT INTO staff_membership (id, tenant_id, staff_user_id, role, status, all_stores,
           created_at, updated_at, revoked_at)
         VALUES ($1, $2, $3, $4, 'ACTIVE', $5, now(), now(), NULL)`,
        [randomUUID(), tenantId, userId, role, role === 'MANAGER' || role === 'MARKETING'],
      );
    }
  });

  afterAll(async () => {
    if (previous === undefined) delete process.env.CUSTOMER_IMPORT_ENABLED;
    else process.env.CUSTOMER_IMPORT_ENABLED = previous;
    await Promise.all(closers.map((close) => close()));
    for (const table of [
      'customer_contact',
      'customer_contact_import',
      'audit_event',
      'staff_membership',
    ])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await ownerPool.query('DELETE FROM tenant WHERE id = $1', [tenantId]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${prefix}%`]);
    await ownerPool.end();
  });

  const payload = {
    attestationVersion: customerContactAttestation.version,
    contacts: [
      { name: 'Nadia', phone: '06 12 34 56 78' },
      { name: null, phone: '+212 612-345-679' },
    ],
  };

  it('imports, invites, records a refusal and deletes', async () => {
    const imported = await open.inject({
      method: 'POST',
      url: `${url}/imports`,
      headers: owner,
      payload,
    });
    expect(imported.statusCode, imported.body).toBe(201);
    expect(imported.json()).toEqual({ added: 2, alreadyKnown: 0, optedOut: 0 });

    const listed = await open.inject({ method: 'GET', url, headers: owner });
    expect(listed.headers['cache-control']).toBe('no-store');
    const state = customerContactsResponseSchema.parse(listed.json());
    expect(state).toMatchObject({ enabled: true, counts: { pending: 2 }, nextCursor: null });
    expect(state.items.map(({ phone }) => phone)).toEqual(['+212612345678', '+212612345679']);

    const patch = (id: string, status: string) =>
      open.inject({ method: 'PATCH', url: `${url}/${id}`, headers: owner, payload: { status } });
    const [first, second] = state.items;
    expect((await patch(first!.id, 'INVITED')).json()).toMatchObject({ status: 'INVITED' });
    expect((await patch(first!.id, 'OPTED_OUT')).json()).toMatchObject({ name: null });
    const again = await patch(first!.id, 'INVITED');
    expect(again.statusCode).toBe(404);
    expect(again.json()).toMatchObject({ code: 'CUSTOMER_CONTACT_NOT_FOUND' });

    const remove = (path: string) => open.inject({ method: 'DELETE', url: path, headers: owner });
    expect((await remove(`${url}/${second!.id}`)).statusCode).toBe(204);
    expect((await remove(`${url}/${second!.id}`)).statusCode).toBe(404);
    expect((await remove(url)).statusCode).toBe(204);
    const refused = await open.inject({
      method: 'GET',
      url: `${url}?status=OPTED_OUT`,
      headers: owner,
    });
    expect(refused.json()).toMatchObject({ counts: { pending: 0, invited: 0, optedOut: 1 } });
  });

  it('stays closed by default but still allows reading, refusing and deleting', async () => {
    const imported = await closed.inject({
      method: 'POST',
      url: `${url}/imports`,
      headers: owner,
      payload,
    });
    expect(imported.statusCode).toBe(409);
    expect(imported.json()).toMatchObject({ code: 'CUSTOMER_IMPORT_DISABLED' });
    const listed = await closed.inject({ method: 'GET', url, headers: owner });
    expect(listed.json()).toMatchObject({ enabled: false });
    expect((await closed.inject({ method: 'DELETE', url, headers: owner })).statusCode).toBe(204);
  });

  it('refuses invalid requests and every role but owner and manager', async () => {
    for (const bad of [
      { ...payload, attestationVersion: 'none' },
      { ...payload, contacts: [{ name: 'Nadia', phone: 'abc' }] },
      { ...payload, contacts: Array(501).fill(payload.contacts[0]) },
    ]) {
      const response = await open.inject({
        method: 'POST',
        url: `${url}/imports`,
        headers: owner,
        payload: bad,
      });
      expect(response.statusCode).toBe(422);
      // Aucune donnée du fichier dans la réponse d'erreur.
      expect(response.body).not.toContain('Nadia');
    }
    for (const query of ['status=ALL', 'cursor=abc'])
      expect(
        (await open.inject({ method: 'GET', url: `${url}?${query}`, headers: owner })).statusCode,
      ).toBe(422);
    for (const role of roles) {
      const headers = { authorization: `Bearer contacts-${role}` };
      const expected = role === 'MANAGER' ? 200 : 403;
      expect((await open.inject({ method: 'GET', url, headers })).statusCode).toBe(expected);
    }
    expect((await open.inject({ method: 'GET', url })).statusCode).toBe(401);
  });
});
