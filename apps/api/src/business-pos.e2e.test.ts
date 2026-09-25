import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid57-api-${randomUUID().slice(0, 8)}`;
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('Business POS mapping API', () => {
  const ownerPool = new Pool({ connectionString: ownerUrl });
  const sessions = new FakeSessionAuthenticator();
  const headers = { authorization: 'Bearer owner-token' };
  let server: FastifyInstance;
  let close: () => Promise<void>;
  const connectionId = randomUUID(),
    storeId = randomUUID(),
    membershipId = randomUUID();
  let tenantId = '';
  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-token', `${prefix}-owner`, 'Owner');
    const app = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await app.init();
    server = app.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    close = () => app.close();
    const tenant = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers,
      payload: {
        name: 'POS tenant',
        slug: prefix,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#123ABC' },
      },
    });
    tenantId = tenant.json<{ id: string }>().id;
    const now = new Date();
    const customerId = randomUUID();
    await ownerPool.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,'Centre','centre','UTC','ACTIVE',$3,1,$4,$4)`,
      [storeId, tenantId, hours, now],
    );
    await ownerPool.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4)`,
      [customerId, `${prefix}-customer`, `${prefix}@example.test`, now],
    );
    await ownerPool.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
      [membershipId, tenantId, customerId, now],
    );
    await ownerPool.query(
      `INSERT INTO pos_connection(id,tenant_id,provider_key,name,primary_secret_ref,status,created_at,updated_at) VALUES($1,$2,'CONTRACT_SIMULATOR','Simulator','POS_WEBHOOK_SECRET_TEST','ACTIVE',$3,$3)`,
      [connectionId, tenantId, now],
    );
  });
  afterAll(async () => {
    await close();
    await ownerPool.end();
  });

  it('lists safe connection metadata and creates controlled mappings', async () => {
    const listed = await server.inject({
      method: 'GET',
      url: `/v1/business/pos/connections?tenantId=${tenantId}`,
      headers,
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      items: [{ connectionId, providerKey: 'CONTRACT_SIMULATOR', secretConfigured: true }],
    });
    expect(JSON.stringify(listed.json())).not.toMatch(
      /secretRef|primary_secret|secondary_secret/iu,
    );
    const store = await server.inject({
      method: 'PUT',
      url: '/v1/business/pos/store-mappings',
      headers,
      payload: { tenantId, connectionId, externalStoreRef: 'sim-store', storeId },
    });
    expect(store.statusCode).toBe(200);
    expect(store.json()).toMatchObject({ version: '1', outcome: 'CREATED' });
    const member = await server.inject({
      method: 'PUT',
      url: '/v1/business/pos/member-mappings',
      headers,
      payload: { tenantId, connectionId, externalMemberRef: 'sim-member', membershipId },
    });
    expect(member.statusCode).toBe(200);
    expect(member.json()).toMatchObject({ version: '1', outcome: 'CREATED' });
    const detail = await server.inject({
      method: 'GET',
      url: `/v1/business/pos/connections/${connectionId}?tenantId=${tenantId}`,
      headers,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json<{ mappings: unknown[] }>().mappings).toHaveLength(2);
  });

  it('rejects email-only member linkage at the HTTP contract boundary', async () => {
    const response = await server.inject({
      method: 'PUT',
      url: '/v1/business/pos/member-mappings',
      headers,
      payload: { tenantId, connectionId, email: 'customer@example.test' },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
