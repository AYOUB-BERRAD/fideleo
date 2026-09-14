import { randomUUID } from 'node:crypto';
import { createCustomer } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresCustomerRepository } from './customers';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid23-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL global Customer identity', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresCustomerRepository(runtimePool);
  let clock = Date.parse('2026-09-14T12:00:00Z');

  const identity = (subject: string, email = `${subject}@example.test`) => ({
    provider: 'workos',
    subject: `${testPrefix}-${subject}`,
    email,
    emailVerified: true as const,
    verifiedAt: new Date('2026-09-14T11:59:00Z'),
  });

  const resolve = (externalIdentity: ReturnType<typeof identity>) =>
    repository.resolve(
      createCustomer({ id: randomUUID(), identity: externalIdentity, now: new Date(++clock) }),
    );

  beforeAll(async () => {
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  });

  afterAll(async () => {
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('creates the first Customer and resolves the same provider subject idempotently', async () => {
    const first = await resolve(identity('first'));
    const retry = await resolve(identity('first'));

    expect(retry.id).toBe(first.id);
    const rows = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM customer WHERE provider = $1 AND subject = $2',
      ['workos', identity('first').subject],
    );
    expect(rows.rows[0]?.count).toBe('1');
  });

  it('collapses concurrent retries for one subject into one Customer', async () => {
    const customers = await Promise.all(
      Array.from({ length: 12 }, () => resolve(identity('race'))),
    );
    expect(new Set(customers.map(({ id }) => id))).toHaveLength(1);
    const rows = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM customer WHERE subject = $1',
      [identity('race').subject],
    );
    expect(rows.rows[0]?.count).toBe('1');
  });

  it('keeps different subjects distinct and email changes attached to the same Customer', async () => {
    const first = await resolve(identity('subject-a'));
    const second = await resolve(identity('subject-b'));
    const changed = await resolve(identity('subject-a', 'changed@example.test'));

    expect(first.id).not.toBe(second.id);
    expect(changed.id).toBe(first.id);
    expect(changed.verifiedEmail).toBe('changed@example.test');
  });

  it('is global without tenant context while tenant-owned tables remain invisible', async () => {
    const customer = await resolve(identity('global'));
    const connection = await runtimePool.connect();
    try {
      await connection.query('RESET app.tenant_id');
      const globalRows = await connection.query<{ id: string }>(
        'SELECT id FROM customer WHERE id = $1',
        [customer.id],
      );
      const tenantRows = await connection.query('SELECT id FROM tenant');
      expect(globalRows.rows).toEqual([{ id: customer.id }]);
      expect(tenantRows.rows).toEqual([]);
    } finally {
      connection.release();
    }
  });

  it('keeps runtime Customer privileges minimal and does not enable tenant RLS', async () => {
    const columns = await ownerPool.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'customer'
       ORDER BY ordinal_position`,
    );
    const privileges = await ownerPool.query<{
      canDelete: boolean;
      canInsert: boolean;
      canSelect: boolean;
      canTruncate: boolean;
      canUpdateEmail: boolean;
      canUpdateId: boolean;
      canUpdateStatus: boolean;
      canUpdateSubject: boolean;
      relforcerowsecurity: boolean;
      relrowsecurity: boolean;
    }>(`SELECT
      has_table_privilege('fideleo_app', 'customer', 'SELECT') AS "canSelect",
      has_table_privilege('fideleo_app', 'customer', 'INSERT') AS "canInsert",
      has_table_privilege('fideleo_app', 'customer', 'DELETE') AS "canDelete",
      has_table_privilege('fideleo_app', 'customer', 'TRUNCATE') AS "canTruncate",
      has_column_privilege('fideleo_app', 'customer', 'verified_email', 'UPDATE') AS "canUpdateEmail",
      has_column_privilege('fideleo_app', 'customer', 'id', 'UPDATE') AS "canUpdateId",
      has_column_privilege('fideleo_app', 'customer', 'status', 'UPDATE') AS "canUpdateStatus",
      has_column_privilege('fideleo_app', 'customer', 'subject', 'UPDATE') AS "canUpdateSubject",
      relrowsecurity,
      relforcerowsecurity
    FROM pg_class WHERE oid = 'customer'::regclass`);
    expect(privileges.rows[0]).toEqual({
      canSelect: true,
      canInsert: true,
      canDelete: false,
      canTruncate: false,
      canUpdateEmail: true,
      canUpdateId: false,
      canUpdateStatus: false,
      canUpdateSubject: false,
      relrowsecurity: false,
      relforcerowsecurity: false,
    });
    expect(columns.rows.map(({ column_name }) => column_name)).not.toContain('tenant_id');
  });
});
