import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PostgresCustomerContactPurger,
  PostgresCustomerContactRepository,
} from './customer-contacts';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid107-${randomUUID().slice(0, 8)}`;
const now = new Date('2027-01-05T10:00:00.000Z');
const expiresAt = new Date('2027-04-05T10:00:00.000Z');

describe('PostgreSQL imported customer contacts (FID-107)', () => {
  const runtime = new Pool({ connectionString: runtimeUrl, max: 3 });
  const worker = new Pool({ connectionString: workerUrl, max: 1 });
  const owner = new Pool({ connectionString: migrationUrl, max: 1 });
  const repository = new PostgresCustomerContactRepository(runtime);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const staffUserId = randomUUID();
  const staffMembershipId = randomUUID();
  const otherStaffMembershipId = randomUUID();

  const load = (
    contacts: { name: string | null; phone: string }[],
    options: { tenant?: string; at?: Date; limit?: number } = {},
  ) =>
    repository.import({
      id: randomUUID(),
      tenantId: options.tenant ?? tenantId,
      staffMembershipId:
        options.tenant === otherTenantId ? otherStaffMembershipId : staffMembershipId,
      attestationVersion: 'customer-import-v1',
      contacts,
      now: options.at ?? now,
      expiresAt,
      limit: options.limit ?? 5_000,
    });
  const list = (
    status: 'PENDING' | 'INVITED' | 'OPTED_OUT' = 'PENDING',
    options: { tenant?: string; cursor?: string | null; limit?: number; at?: Date } = {},
  ) =>
    repository.list({
      tenantId: options.tenant ?? tenantId,
      status,
      cursor: options.cursor ?? null,
      limit: options.limit ?? 50,
      now: options.at ?? now,
    });

  beforeAll(async () => {
    for (const [id, name] of [
      [tenantId, 'a'],
      [otherTenantId, 'b'],
    ])
      await owner.query(
        `INSERT INTO tenant (id, name, slug, locale, status, brand_config, created_at, updated_at)
         VALUES ($1, $2, $2, 'fr-FR', 'ACTIVE', '{"primaryColor":"#112233"}', $3, $3)`,
        [id, `${prefix}-${name}`, now],
      );
    await owner.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, 'Gérant', 'ACTIVE', $3, $3)`,
      [staffUserId, `${prefix}-staff`, now],
    );
    for (const [id, tenant] of [
      [staffMembershipId, tenantId],
      [otherStaffMembershipId, otherTenantId],
    ])
      await owner.query(
        `INSERT INTO staff_membership (id, tenant_id, staff_user_id, role, status, all_stores,
           created_at, updated_at, revoked_at)
         VALUES ($1, $2, $3, 'OWNER', 'ACTIVE', true, $4, $4, NULL)`,
        [id, tenant, staffUserId, now],
      );
  });

  afterAll(async () => {
    const tenants = [tenantId, otherTenantId];
    for (const table of ['customer_contact', 'customer_contact_import', 'staff_membership'])
      await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [tenants]);
    await owner.query('DELETE FROM staff_user WHERE id = $1', [staffUserId]);
    await owner.query('DELETE FROM tenant WHERE id = ANY($1)', [tenants]);
    await Promise.all([runtime.end(), worker.end(), owner.end()]);
  });

  it('imports in file order without duplicates, page by page', async () => {
    await expect(
      load([
        { name: null, phone: '+212600000001' },
        { name: 'Salma', phone: '+212600000002' },
        { name: 'Nadia', phone: '+212600000001' },
        { name: 'Omar', phone: '+212600000003' },
      ]),
    ).resolves.toEqual({ status: 'IMPORTED', added: 3, alreadyKnown: 1, optedOut: 0 });
    const first = await list('PENDING', { limit: 2 });
    expect(first.items.map(({ name }) => name)).toEqual(['Nadia', 'Salma']);
    expect(first.counts).toEqual({ pending: 3, invited: 0, optedOut: 0 });
    const second = await list('PENDING', { limit: 2, cursor: first.nextCursor });
    expect(second.items.map(({ name }) => name)).toEqual(['Omar']);
    expect(second.nextCursor).toBeNull();
    // Le même fichier importé deux fois n'ajoute rien ; l'attestation est gardée à chaque fois.
    await expect(load([{ name: 'X', phone: '+212600000002' }])).resolves.toMatchObject({
      added: 0,
    });
    const proofs = await owner.query(
      `SELECT attestation_version, submitted_count, added_count FROM customer_contact_import
       WHERE tenant_id = $1 ORDER BY submitted_count DESC`,
      [tenantId],
    );
    expect(proofs.rows).toEqual([
      { attestation_version: 'customer-import-v1', submitted_count: 4, added_count: 3 },
      { attestation_version: 'customer-import-v1', submitted_count: 1, added_count: 0 },
    ]);
  });

  it('keeps an opt-out for good, without the name, even after a new import', async () => {
    const [contact] = (await list()).items;
    const invited = { tenantId, contactId: contact!.id, now };
    await expect(repository.setStatus({ ...invited, status: 'INVITED' })).resolves.toMatchObject({
      status: 'INVITED',
      invitedAt: now,
    });
    await expect(repository.setStatus({ ...invited, status: 'PENDING' })).resolves.toMatchObject({
      invitedAt: null,
    });
    await expect(repository.setStatus({ ...invited, status: 'OPTED_OUT' })).resolves.toMatchObject({
      name: null,
      expiresAt: null,
    });
    await expect(repository.setStatus({ ...invited, status: 'PENDING' })).resolves.toBeNull();
    await expect(repository.remove(invited)).resolves.toBe(false);
    await expect(load([{ name: 'Nadia', phone: contact!.phone }])).resolves.toEqual({
      status: 'IMPORTED',
      added: 0,
      alreadyKnown: 0,
      optedOut: 1,
    });
    // Même une requête directe du runtime ne lève pas l'opposition.
    const direct = await withTenantTransaction(runtime, tenantId, async (client) => [
      await client.query(
        "UPDATE customer_contact SET status = 'PENDING', expires_at = now() WHERE id = $1",
        [contact!.id],
      ),
      await client.query('DELETE FROM customer_contact WHERE id = $1', [contact!.id]),
    ]);
    expect(direct.map(({ rowCount }) => rowCount)).toEqual([0, 0]);
  });

  it('isolates businesses', async () => {
    const [contact] = (await list()).items;
    expect((await list('PENDING', { tenant: otherTenantId })).items).toEqual([]);
    const foreign = { tenantId: otherTenantId, contactId: contact!.id };
    await expect(repository.remove(foreign)).resolves.toBe(false);
    await expect(repository.setStatus({ ...foreign, status: 'INVITED', now })).resolves.toBeNull();
    // Une opposition chez un commerce ne bloque pas un autre commerce.
    await expect(
      load([{ name: 'Nadia', phone: '+212600000001' }], { tenant: otherTenantId }),
    ).resolves.toMatchObject({ added: 1 });
    const outside = await runtime.query('SELECT count(*)::integer AS total FROM customer_contact');
    expect(outside.rows[0].total).toBe(0);
  });

  it('holds the cap exactly when two imports arrive together', async () => {
    const before = await list();
    const stored = before.counts.pending + before.counts.invited;
    const results = await Promise.all(
      ['+212610000001', '+212610000002'].map((phone) =>
        load([{ name: null, phone }], { limit: stored + 1 }),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual(['IMPORTED', 'LIMIT_REACHED']);
  });

  it('hides expired contacts, then the worker deletes them but keeps opt-outs', async () => {
    const later = new Date(expiresAt.getTime() + 1000);
    expect((await list('PENDING', { at: later })).counts).toEqual({
      pending: 0,
      invited: 0,
      optedOut: 1,
    });
    await expect(
      runtime.query('SELECT fideleo_purge_customer_contacts(now(), 10)'),
    ).rejects.toThrow(/permission denied/u);
    await expect(worker.query('SELECT phone FROM customer_contact')).rejects.toThrow(
      /permission denied/u,
    );
    await new PostgresCustomerContactPurger(worker).purgeExpired({ now: later, limit: 1_000 });
    const rest = await owner.query(
      'SELECT status, display_name FROM customer_contact WHERE tenant_id = ANY($1)',
      [[tenantId, otherTenantId]],
    );
    expect(rest.rows).toEqual([{ status: 'OPTED_OUT', display_name: null }]);
  });

  it('clears the list except opt-outs', async () => {
    await load([{ name: 'Salma', phone: '+212600000002' }]);
    await repository.clear(tenantId);
    expect((await list()).counts).toEqual({ pending: 0, invited: 0, optedOut: 1 });
  });
});
