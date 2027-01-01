import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import {
  PostgresCustomer360Repository,
  PostgresCustomerDataRightsRepository,
  withTenantTransaction,
  PostgresLoyaltyHoldGateway,
} from '@fideleo/database';
import type {
  Customer360Detail,
  Customer360List,
  CustomerNote,
  CustomerNotePage,
} from '@fideleo/contracts';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid46-${randomUUID().slice(0, 8)}`;
describe('FID-46 real PostgreSQL Customer 360 API', () => {
  const owner = new Pool({ connectionString: ownerUrl });
  const runtime = new Pool({ connectionString: runtimeUrl, max: 1 });
  const repository = new PostgresCustomer360Repository(runtime);
  const sessions = new FakeSessionAuthenticator();
  const tenantA = randomUUID(),
    tenantB = randomUUID(),
    customer = randomUUID(),
    exclusiveCustomer = randomUUID();
  const memberA = randomUUID(),
    memberB = randomUUID(),
    exclusive = randomUUID(),
    program = randomUUID(),
    account = randomUUID(),
    version = randomUUID(),
    tierDefinition = randomUUID();
  const staffIds = new Map<string, string>();
  const at = new Date(Date.now() - 3600000);
  let server: FastifyInstance;
  let close: () => Promise<void>;
  const headers = (role = 'OWNER') => ({ authorization: `Bearer ${role}` });
  const url = (tenant = tenantA, member = memberA, suffix = 'customer-360') =>
    `/v1/tenants/${tenant}/memberships/${member}/${suffix}`;
  const get = (route = url(), role = 'OWNER') =>
    server.inject({ method: 'GET', url: route, headers: headers(role) });
  const search = (tenantId: string, value: string) =>
    server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/memberships/search`,
      headers: headers('OWNER'),
      payload: { search: value },
    });
  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    for (const [id, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ])
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'CRM tenant',$2,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',$3,$3)`,
        [id, `${prefix}-${suffix}`, at],
      );
    for (const id of [customer, exclusiveCustomer])
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4)`,
        [id, `${prefix}-${id}`, `${id}@example.test`, at],
      );
    for (const [id, tenant, c] of [
      [memberA, tenantA, customer],
      [memberB, tenantB, customer],
      [exclusive, tenantA, exclusiveCustomer],
    ])
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
        [id, tenant, c, at],
      );
    for (const role of ['OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST', 'SCOPED_MANAGER']) {
      const id = randomUUID();
      sessions.register(role, `${prefix}-${role}`);
      await owner.query(
        `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at) VALUES($1,'workos',$2,'Staff','ACTIVE',$3,$3)`,
        [id, `${prefix}-${role}`, at],
      );
      for (const tenant of [tenantA, tenantB]) {
        const staff = randomUUID();
        if (tenant === tenantA) staffIds.set(role, staff);
        await owner.query(
          `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at) VALUES($1,$2,$3,$4,'ACTIVE',$5,$6,$6)`,
          [
            staff,
            tenant,
            id,
            role === 'SCOPED_MANAGER' ? 'MANAGER' : role,
            ['OWNER', 'MANAGER', 'MARKETING'].includes(role),
            at,
          ],
        );
      }
    }
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'CRM program','ACTIVE',$3,$3)`,
      [program, tenantA, at],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [version, tenantA, program, at],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), tenantA, version, at],
    );
    await owner.query(
      `INSERT INTO tier_definition(id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,created_at,updated_at)
       VALUES($1,$2,$3,1,'Bronze',0,365,'{"rewardGrants":[]}',$4,$4)`,
      [tierDefinition, tenantA, version, at],
    );
    await withTenantTransaction(runtime, tenantA, (c) =>
      c.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantA,
        program,
        version,
        at,
      ]),
    );
    await owner.query(
      `INSERT INTO loyalty_account(id,tenant_id,membership_id,program_id,unit,balance,version,created_at,updated_at) VALUES($1,$2,$3,$4,'POINTS',0,0,$5,$5)`,
      [account, tenantA, memberA, program, at],
    );
    await withTenantTransaction(runtime, tenantA, (c) =>
      c.query('SELECT * FROM fideleo_post_loyalty_entry($1,$2,$3,$4,$5,$6,$7,$8)', [
        tenantA,
        randomUUID(),
        account,
        'CREDIT',
        '100',
        `${prefix}-private-source`,
        at,
        at,
      ]),
    );
    const app = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await app.init();
    server = app.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    close = () => app.close();
  }, 30000);
  afterAll(async () => {
    if (close) await close();
    // Retire this fixture so global tier workers in later files cannot claim its backfill.
    await owner.query("UPDATE loyalty_program SET status='RETIRED',updated_at=now() WHERE id=$1", [
      program,
    ]);
    await Promise.all([runtime.end(), owner.end()]);
  });

  it('requires authentication and rejects Marketing/Analyst without expanding existing permissions', async () => {
    expect((await server.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
    for (const role of ['MARKETING', 'ANALYST'])
      for (const route of [
        url(),
        `/v1/tenants/${tenantA}/memberships`,
        url(tenantA, memberA, 'timeline'),
        url(tenantA, memberA, 'notes'),
      ])
        expect((await get(route, role)).statusCode).toBe(403);
  });
  it('shapes Cashier and store-scoped Manager on the server; Owner and Manager receive CRM', async () => {
    for (const role of ['CASHIER', 'SCOPED_MANAGER']) {
      const response = await get(url(), role);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json<Customer360Detail>()).toMatchObject({
        access: 'MINIMAL',
        profile: { verifiedEmail: null },
        loyalty: null,
        engagement: null,
        consent: null,
        departureRisk: null,
      });
      expect(response.body).not.toContain(customer);
      expect((await get(url(tenantA, memberA, 'notes'), role)).statusCode).toBe(403);
      expect((await get(url(tenantA, memberA, 'timeline'), role)).statusCode).toBe(403);
    }
    for (const role of ['OWNER', 'MANAGER']) {
      const response = await get(url(), role);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json<Customer360Detail>()).toMatchObject({
        access: 'CRM',
        profile: { verifiedEmail: `${customer}@example.test` },
        loyalty: { balance: '100', available: '100', debt: '0' },
        freshness: { status: 'CURRENT' },
        // This fixture has never materialized its tier assignment.
        engagement: { freshness: { status: 'STALE', sourceAsOf: null } },
      });
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });
  it('cannot enumerate exclusive or shared global identities across tenants', async () => {
    const list = await search(tenantB, `${exclusiveCustomer}@example.test`);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json<Customer360List>().items).toEqual([]);
    for (const suffix of ['customer-360', 'timeline', 'notes']) {
      const response = await get(url(tenantB, exclusive, suffix));
      expect(response.statusCode, response.body).toBe(404);
      expect(response.body).not.toContain(exclusiveCustomer);
    }
    const shared = await search(tenantB, `${customer}@example.test`);
    expect(shared.json<Customer360List>().items.map((x) => x.membershipId)).toEqual([memberB]);
    expect((await get(url(tenantB, memberB))).json<Customer360Detail>().loyalty).toBeNull();
  });
  it('accepts uppercase and lowercase Membership UUID searches for CRM and Cashier', async () => {
    for (const role of ['OWNER', 'CASHIER'])
      for (const search of [memberA, memberA.toUpperCase()]) {
        const response = await get(`/v1/tenants/${tenantA}/memberships?search=${search}`, role);
        expect(response.statusCode, response.body).toBe(200);
        const result = response.json<Customer360List>();
        expect(result.items.map((item) => item.membershipId)).toEqual([memberA]);
        if (role === 'CASHIER') expect(result.items[0]?.verifiedEmail).toBeNull();
      }
  });
  it('bounds filters, rejects unrecognized fields and keysets without duplicates', async () => {
    for (const query of [
      'limit=51',
      'limit=0',
      'search=a',
      'customerId=' + customer,
      'cursor=invalid',
    ])
      expect((await get(`/v1/tenants/${tenantA}/memberships?${query}`)).statusCode).toBe(422);
    expect(
      (await get(`/v1/tenants/${tenantA}/memberships?search=${customer}@example.test`, 'CASHIER'))
        .statusCode,
    ).toBe(422);
    expect(
      (await get(`/v1/tenants/${tenantA}/memberships?status=SUSPENDED`)).json<Customer360List>()
        .items,
    ).toHaveLength(0);
    const first = (await get(`/v1/tenants/${tenantA}/memberships?limit=1`)).json<Customer360List>();
    const second = (
      await get(`/v1/tenants/${tenantA}/memberships?limit=1&cursor=${first.nextCursor}`)
    ).json<Customer360List>();
    expect(new Set([...first.items, ...second.items].map((x) => x.membershipId)).size).toBe(2);
    expect(Date.parse(second.asOf)).toBeGreaterThanOrEqual(Date.parse(first.asOf));
    const decoded = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString());
    for (const invalid of [
      { ...decoded, id: '-'.repeat(36) },
      { ...decoded, at: '2026-02-31T00:00:00.000Z' },
    ]) {
      const cursor = Buffer.from(JSON.stringify(invalid)).toString('base64url');
      expect((await get(`/v1/tenants/${tenantA}/memberships?cursor=${cursor}`)).statusCode).toBe(
        422,
      );
    }

    expect(
      (await get(`/v1/tenants/${tenantB}/memberships?cursor=${first.nextCursor}`)).statusCode,
    ).toBe(422);
  });
  it('audits notes atomically and refuses concurrent lost updates, wrong roles and crossed Memberships', async () => {
    for (const body of ['', 'x'.repeat(2001), 'invisible\u0000'])
      expect(
        (
          await server.inject({
            method: 'POST',
            url: url(tenantA, memberA, 'notes'),
            headers: headers(),
            payload: { body },
          })
        ).statusCode,
      ).toBe(422);
    const created = await server.inject({
      method: 'POST',
      url: url(tenantA, memberA, 'notes'),
      headers: headers(),
      payload: { body: '  Premier échange  ' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const note = created.json<CustomerNote>();
    expect(note.body).toBe('Premier échange');
    const edits = await Promise.all(
      ['A', 'B'].map((body) =>
        server.inject({
          method: 'PATCH',
          url: url(tenantA, memberA, `notes/${note.id}`),
          headers: headers('MANAGER'),
          payload: { body, expectedRevision: 1 },
        }),
      ),
    );
    expect(edits.map((x) => x.statusCode).sort()).toEqual([200, 409]);
    const audit = await owner.query(
      'SELECT revision,staff_membership_id,body FROM customer_note_audit WHERE note_id=$1 ORDER BY revision',
      [note.id],
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows[0]).toMatchObject({
      body: 'Premier échange',
      staff_membership_id: staffIds.get('OWNER'),
    });
    expect(audit.rows[1]).toMatchObject({
      revision: 2,
      staff_membership_id: staffIds.get('MANAGER'),
    });
    for (const role of ['CASHIER', 'SCOPED_MANAGER', 'MARKETING', 'ANALYST'])
      expect(
        (
          await server.inject({
            method: 'POST',
            url: url(tenantA, memberA, 'notes'),
            headers: headers(role),
            payload: { body: 'Interdit' },
          })
        ).statusCode,
      ).toBe(403);
    expect(
      (
        await server.inject({
          method: 'PATCH',
          url: url(tenantB, memberB, `notes/${note.id}`),
          headers: headers(),
          payload: { body: 'Intrusion', expectedRevision: 2 },
        })
      ).statusCode,
    ).toBe(404);
    expect((await get(url(tenantB, memberB, 'notes'))).json<CustomerNotePage>().items).toEqual([]);
    sessions.revokeToken('OWNER');
    expect(
      (
        await server.inject({
          method: 'POST',
          url: url(tenantA, memberA, 'notes'),
          headers: headers(),
          payload: { body: 'Session révoquée' },
        })
      ).statusCode,
    ).toBe(401);
    sessions.restoreToken('OWNER');
  });
  it('paginates note timestamps at PostgreSQL microsecond precision', async () => {
    await repository.writeNote(tenantA, memberA, staffIds.get('OWNER')!, 'Second', randomUUID());
    const first = await repository.notes(tenantA, memberA, { limit: 1 });
    const second = await repository.notes(tenantA, memberA, {
      limit: 1,
      cursor: first.nextCursor!,
    });
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
  });
  it('enforces runtime RLS, transaction-local pool reuse, narrow grants and composite FKs', async () => {
    expect((await runtime.query('SELECT * FROM customer_note')).rowCount).toBe(0);
    const a = await withTenantTransaction(runtime, tenantA, (c) =>
      c.query('SELECT * FROM customer_note'),
    );
    expect(a.rowCount).toBeGreaterThan(0);
    const b = await withTenantTransaction(runtime, tenantB, (c) =>
      c.query('SELECT * FROM customer_note'),
    );
    expect(b.rowCount).toBe(0);
    expect((await runtime.query('SELECT * FROM customer_note')).rowCount).toBe(0);
    await expect(
      withTenantTransaction(runtime, tenantA, (c) => c.query('DELETE FROM customer_note')),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtime, tenantA, (c) => c.query('SELECT * FROM customer_note_audit')),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      owner.query(
        `INSERT INTO customer_note(id,tenant_id,membership_id,author_staff_membership_id,updated_by_staff_membership_id,body,revision,created_at,updated_at) VALUES($1,$2,$3,$4,$4,'Cross',1,now(),now())`,
        [randomUUID(), tenantB, memberA, staffIds.get('OWNER')],
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      owner.query('UPDATE customer_note_audit SET body=$1 WHERE tenant_id=$2', ['Tamper', tenantA]),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('freezes timeline ordering across late commits from SAVEPOINT and EXCEPTION subtransactions', async () => {
    const insert = async (client: Pool | PoolClient, id: string, sequence: number) =>
      client.query(
        `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,policy_text,collection_source,decision_sequence,recorded_at) VALUES($1,$2,$3,'EMAIL','DENIED','v1','Text','CUSTOMER_APP',$4,$5)`,
        [id, tenantA, memberA, sequence, at],
      );
    const same = Array.from({ length: 3 }, () => 'ffffffff' + randomUUID().slice(8));
    for (let i = 0; i < same.length; i++) await insert(owner, same[i]!, i + 1);
    const connection = await owner.connect();
    await connection.query('BEGIN');
    const late = '00000000' + randomUUID().slice(8);
    const nested = '00000000' + randomUUID().slice(8);
    try {
      const top = (await connection.query('SELECT pg_current_xact_id()::text AS xid')).rows[0].xid;
      await connection.query('SAVEPOINT pending_consent');
      await insert(connection, late, 4);
      await connection.query('RELEASE SAVEPOINT pending_consent');
      await connection.query(`CREATE FUNCTION pg_temp.insert_crm_consent(id uuid,tenant uuid,member uuid,at timestamptz)
        RETURNS void LANGUAGE plpgsql AS $$ BEGIN
          INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,policy_text,collection_source,decision_sequence,recorded_at)
          VALUES(id,tenant,member,'EMAIL','DENIED','v1','Text','CUSTOMER_APP',5,at);
        EXCEPTION WHEN unique_violation THEN RAISE; END $$`);
      await connection.query('SELECT pg_temp.insert_crm_consent($1,$2,$3,$4)', [
        nested,
        tenantA,
        memberA,
        at,
      ]);
      const xids = await connection.query(
        'SELECT xmin::text AS xid FROM consent_decision WHERE id=ANY($1::uuid[])',
        [[late, nested]],
      );
      expect(xids.rows).toHaveLength(2);
      expect(xids.rows.every((row) => row.xid !== top)).toBe(true);
      // Move xmax beyond the sub-XIDs while the top-level transaction remains in flight.
      await owner.query('SELECT pg_current_xact_id()');
      const first = await repository.timeline(tenantA, memberA, { limit: 2 });
      expect(first.nextCursor).toBeTruthy();
      await connection.query('COMMIT');
      const all = [...first.items];
      let cursor = first.nextCursor;
      while (cursor) {
        const next = await repository.timeline(tenantA, memberA, { limit: 2, cursor });
        expect(next.asOf).toBe(first.asOf);
        all.push(...next.items);
        cursor = next.nextCursor;
      }
      expect(all).toHaveLength(5);
      expect(new Set(all.map((x) => x.id)).size).toBe(5);
      expect(all.every((x) => /^[0-9a-f]{32}$/u.test(x.id))).toBe(true);
      const publicCursor = Buffer.from(first.nextCursor!, 'base64url').toString('utf8');
      expect(publicCursor).not.toContain('consent:');
      for (const sourceId of same) {
        expect(JSON.stringify(all)).not.toContain(sourceId);
        expect(publicCursor).not.toContain(sourceId);
      }
      expect(all.some((x) => x.id.includes(late) || x.id.includes(nested))).toBe(false);
      expect(JSON.stringify(all)).not.toContain('private-source');
      expect(JSON.stringify(all)).not.toContain(customer);
      expect((await repository.timeline(tenantA, memberA, { limit: 50 })).items).toHaveLength(7);
    } finally {
      await connection.query('ROLLBACK');
      connection.release();
    }
  });
  it('uses canonical positions with active holds and refuses command-shaped note bodies', async () => {
    const stale = (await get()).json<Customer360Detail>();
    const holds = new PostgresLoyaltyHoldGateway(runtime);
    await holds.create({
      tenantId: tenantA,
      accountId: account,
      quantity: 20n,
      sourceKey: `${prefix}-hold`,
      expiresAt: new Date(Date.now() + 600000),
    });
    expect((await get()).json<Customer360Detail>().loyalty).toMatchObject({
      balance: '100',
      available: '80',
      activeHolds: '20',
      debt: '0',
    });
    expect(stale.loyalty?.available).toBe('100');
    await expect(
      holds.create({
        tenantId: tenantA,
        accountId: account,
        quantity: 90n,
        sourceKey: `${prefix}-stale-hold`,
        expiresAt: new Date(Date.now() + 600000),
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_INSUFFICIENT_AVAILABLE' });
    const response = await server.inject({
      method: 'POST',
      url: url(tenantA, memberA, 'notes'),
      headers: headers(),
      payload: { body: 'Bad', available: '999', eligibility: true },
    });
    expect(response.statusCode).toBe(422);
  });
  it('reuses bounded canonical tier history without leaking another Membership', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      const id = randomUUID();
      ids.push(id);
      const start = new Date(at.getTime() + i * 1000);
      await owner.query(
        `INSERT INTO tier_assignment(id,tenant_id,membership_id,program_id,program_version_id,tier_definition_id,starts_at,ends_at,qualifying_units,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$7)`,
        [
          id,
          tenantA,
          memberA,
          program,
          version,
          tierDefinition,
          start,
          new Date(start.getTime() + 1000),
          i,
        ],
      );
    }
    const result = (await get()).json<Customer360Detail>();
    expect(result.engagement?.tier?.historyTruncated).toBe(true);
    expect(result.engagement?.tier?.history.map((item) => item.id)).toEqual(ids.slice(1).reverse());
    expect(result.engagement?.tier?.history[0]).toMatchObject({
      name: 'Bronze',
      qualifyingUnits: '20',
    });
    const other = (await get(url(tenantA, exclusive))).json<Customer360Detail>();
    expect(other.engagement?.tier?.history).toEqual([]);
    expect(other.engagement?.tier?.historyTruncated).toBe(false);
    expect((await get(url(), 'CASHIER')).json<Customer360Detail>().engagement).toBeNull();
  });
  it('hides profile PII and historical free text after Customer CLOSED and erasure', async () => {
    const rights = new PostgresCustomerDataRightsRepository(runtime);
    await rights.closeCustomer(customer, new Date());
    const closed = await get();
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json<Customer360Detail>().profile).toMatchObject({
      customerStatus: 'CLOSED',
      verifiedEmail: null,
    });
    expect((await get(url(tenantA, memberA, 'notes'))).json<CustomerNotePage>().items).toEqual([]);
    expect(
      (
        await server.inject({
          method: 'POST',
          url: url(tenantA, memberA, 'notes'),
          headers: headers(),
          payload: { body: 'Blocked' },
        })
      ).statusCode,
    ).toBe(404);
    await rights.requestErasure({
      id: randomUUID(),
      customerId: customer,
      requestedAt: new Date(),
    });
    const erased = await rights.applyErasure({ id: randomUUID(), customerId: customer });
    expect(erased?.status).toBe('CLOSED');
    expect(
      (await search(tenantA, `${customer}@example.test`)).json<Customer360List>().items,
    ).toEqual([]);
    expect((await get()).body).not.toContain('erased@example.invalid');
    expect((await get(url(tenantA, memberA, 'timeline'))).statusCode).toBe(200);
  });
});
