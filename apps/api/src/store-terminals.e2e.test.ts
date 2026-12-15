import type { StaffRole } from '@fideleo/domain';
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
const testPrefix = `fid80-api-${randomUUID().slice(0, 8)}`;

interface CreatedTerminalBody {
  terminal: { id: string; storeId: string; label: string; status: string };
  activationToken: string;
  activationCode: string;
  activationExpiresAt: string;
}

describe('Store terminals activated by link or code (FID-80)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeB = randomUUID();
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  async function cleanup(): Promise<void> {
    const tenants = 'SELECT id FROM tenant WHERE slug LIKE $1';
    const terminalUsers = await ownerPool.query<{ id: string }>(
      `SELECT staff_user_id AS id FROM staff_membership
       JOIN staff_user ON staff_user.id = staff_membership.staff_user_id
       WHERE staff_user.provider = 'fideleo-terminal' AND tenant_id IN (${tenants})`,
      [`${testPrefix}%`],
    );
    for (const table of [
      'store_terminal',
      'audit_event',
      'staff_store_scope',
      'staff_membership',
      'store',
    ])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM staff_user WHERE id = ANY($1::uuid[])', [
      terminalUsers.rows.map(({ id }) => id),
    ]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
  }

  async function addStaff(token: string, tenantId: string, role: StaffRole, stores: string[] = []) {
    const userId = randomUUID();
    const membershipId = randomUUID();
    const createdAt = new Date();
    const subject = `${testPrefix}-${token}`;
    sessions.register(token, subject, `${role} FID-80`, 'staff');
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, subject, `${role} FID-80`, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores, created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
      [membershipId, tenantId, userId, role, role === 'OWNER', createdAt],
    );
    for (const storeId of stores)
      await ownerPool.query(
        `INSERT INTO staff_store_scope (id, tenant_id, staff_membership_id, store_id, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantId, membershipId, storeId, createdAt],
      );
  }

  function createTerminal(token: string, tenantId = tenantA, storeId = storeA, label = 'Comptoir') {
    return server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/stores/${storeId}/terminals`,
      headers: auth(token),
      payload: { label },
    });
  }

  function activate(payload: Record<string, string>) {
    return server.inject({ method: 'POST', url: '/v1/terminal-activations', payload });
  }

  function contexts(token: string) {
    return server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: auth(token),
    });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    await cleanup();
    const createdAt = new Date();
    for (const [id, suffix] of [
      [tenantA, 'tenant-a'],
      [tenantB, 'tenant-b'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-80 ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#00838F' }, createdAt],
      );
    const hours = {
      monday: [],
      tuesday: [],
      wednesday: [],
      thursday: [],
      friday: [],
      saturday: [],
      sunday: [],
    };
    for (const [id, tenantId, code] of [
      [storeA, tenantA, 'store-a'],
      [storeB, tenantB, 'store-b'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'Africa/Casablanca', 'ACTIVE', $5, $6, $6)`,
        [id, tenantId, `FID-80 ${code}`, code, hours, createdAt],
      );
    await addStaff('owner-a', tenantA, 'OWNER');
    await addStaff('cashier-a', tenantA, 'CASHIER', [storeA]);

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication?.();
    await cleanup();
    await ownerPool.end();
  });

  it('lets the owner create a terminal and returns the link token and code once', async () => {
    const created = await createTerminal('owner-a');
    expect(created.statusCode, created.body).toBe(201);
    const body = created.json<CreatedTerminalBody>();
    expect(body.terminal).toMatchObject({ storeId: storeA, label: 'Comptoir', status: 'PENDING' });
    expect(body.activationToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(body.activationCode).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/u);

    const listed = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantA}/stores/${storeA}/terminals`,
      headers: auth('owner-a'),
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.body).not.toContain(body.activationToken);
    expect(listed.json<{ items: { id: string }[] }>().items.map(({ id }) => id)).toContain(
      body.terminal.id,
    );
  });

  it('refuses terminal management to a cashier and to another tenant store', async () => {
    expect((await createTerminal('cashier-a')).statusCode).toBe(403);
    const foreign = await createTerminal('owner-a', tenantA, storeB);
    expect(foreign.statusCode, foreign.body).toBe(409);
    expect(foreign.json<{ code: string }>().code).toBe('STORE_TERMINAL_STORE_INACTIVE');
    const invalid = await createTerminal('owner-a', tenantA, storeA, '   ');
    expect(invalid.statusCode).toBe(422);
  });

  it('activates by code once, then works as a store-scoped cashier until revoked', async () => {
    const created = (
      await createTerminal('owner-a', tenantA, storeA, 'Youssef')
    ).json<CreatedTerminalBody>();
    const activated = await activate({ activationCode: created.activationCode.toLowerCase() });
    expect(activated.statusCode, activated.body).toBe(200);
    const activation = activated.json<{ credential: string; storeName: string; label: string }>();
    expect(activation).toMatchObject({ storeName: 'FID-80 store-a', label: 'Youssef' });

    const reused = await activate({ activationToken: created.activationToken });
    expect(reused.statusCode).toBe(409);
    expect(reused.json<{ code: string }>().code).toBe('STORE_TERMINAL_ACTIVATION_INVALID');

    const workstation = await contexts(activation.credential);
    expect(workstation.statusCode, workstation.body).toBe(200);
    expect(workstation.body).toContain(storeA);
    expect(workstation.body).toContain('CASHIER');

    // Une caisse ne gère jamais d'autres caisses et n'est jamais un Customer.
    expect((await createTerminal(activation.credential)).statusCode).toBe(403);
    const customerRoute = await server.inject({
      method: 'GET',
      url: '/v1/me/memberships',
      headers: auth(activation.credential),
    });
    expect(customerRoute.statusCode).toBe(401);

    const revoked = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/store-terminals/${created.terminal.id}/revocation`,
      headers: auth('owner-a'),
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json()).toEqual({ revoked: true });
    expect((await contexts(activation.credential)).statusCode).toBe(401);
  });

  it('answers malformed activation requests with a validation problem', async () => {
    expect((await activate({})).statusCode).toBe(422);
    expect((await activate({ activationToken: 'x', activationCode: 'y' })).statusCode).toBe(422);
    const unknown = await activate({ activationCode: 'ZZZZ-ZZZZ' });
    expect(unknown.statusCode).toBe(409);
  });
});
