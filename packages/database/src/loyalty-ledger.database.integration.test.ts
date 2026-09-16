import { randomUUID } from 'node:crypto';
import {
  createLedgerEntry,
  createLoyaltyAccount,
  LoyaltyLedgerError,
  type LoyaltyEntryKind,
  type LoyaltyLedgerRepository,
  type LoyaltyUnit,
} from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PostgresLoyaltyLedgerRepository,
  PostgresLoyaltyProjectionRebuilder,
} from './loyalty-ledger';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid30-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL loyalty ledger', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresLoyaltyLedgerRepository(runtimePool);
  const concurrentRepository = new PostgresLoyaltyLedgerRepository(concurrencyPool);
  const rebuilder = new PostgresLoyaltyProjectionRebuilder(ownerPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const erasedCustomer = randomUUID();
  const customerConcurrent = randomUUID();
  const customerDuplicate = randomUUID();
  const customerMismatch = randomUUID();
  const customerB = randomUUID();
  const memberA = randomUUID();
  const memberConcurrent = randomUUID();
  const memberDuplicate = randomUUID();
  const memberMismatch = randomUUID();
  const memberB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();
  const versionA = randomUUID();
  const versionB = randomUUID();
  let tick = Date.parse('2026-09-16T12:00:00.000Z');
  let accountA = '';
  let accountB = '';
  let concurrentAccount = '';
  let duplicateAccount = '';

  async function ensureAccount(
    input: {
      tenantId: string;
      membershipId: string;
      programId: string;
      unit: LoyaltyUnit;
    },
    selectedRepository: LoyaltyLedgerRepository = repository,
  ) {
    return selectedRepository.transaction(input.tenantId, (transaction) =>
      transaction.ensureAccount({
        candidate: createLoyaltyAccount({
          ...input,
          id: randomUUID(),
          now: new Date(++tick),
        }),
      }),
    );
  }

  async function postEntry(
    input: {
      tenantId: string;
      accountId: string;
      entryKind: LoyaltyEntryKind;
      quantity: bigint;
      sourceKey: string;
      occurredAt: Date;
    },
    selectedRepository: LoyaltyLedgerRepository = repository,
  ) {
    return selectedRepository.transaction(input.tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          ...input,
          id: randomUUID(),
          recordedAt: new Date(++tick),
        }),
      ),
    );
  }

  async function seedProgram(
    tenantId: string,
    programId: string,
    versionId: string,
    mode: 'POINTS' | 'VISITS',
  ): Promise<void> {
    const now = new Date('2026-09-16T10:00:00.000Z');
    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
      [programId, tenantId, `${testPrefix}-${mode.toLowerCase()}`, now],
    );
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, $4, 'DRAFT', 'UTC', $5, NULL, $5, $5, NULL, NULL)`,
      [versionId, tenantId, programId, mode, now],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [
        randomUUID(),
        tenantId,
        versionId,
        mode === 'POINTS' ? { type: 'FIXED_POINTS', units: 1 } : { type: 'FIXED_VISIT' },
        now,
      ],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        tenantId,
        programId,
        versionId,
        now,
      ]),
    );
  }

  beforeAll(async () => {
    const now = new Date('2026-09-16T09:00:00.000Z');
    for (const [tenantId, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [
          tenantId,
          `FID-30 tenant ${suffix}`,
          `${testPrefix}-${suffix}`,
          { primaryColor: '#123ABC' },
          now,
        ],
      );
    }

    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES
         ($1, 'erased', $2, $3, $6, 'CLOSED', $6, $6, $6),
         ($4, 'workos', $7, $8, $6, 'ACTIVE', $6, $6, NULL),
         ($5, 'workos', $9, $10, $6, 'ACTIVE', $6, $6, NULL),
         ($11, 'workos', $12, $13, $6, 'ACTIVE', $6, $6, NULL),
         ($14, 'workos', $15, $16, $6, 'ACTIVE', $6, $6, NULL)`,
      [
        erasedCustomer,
        `erased:${erasedCustomer}`,
        `erased+${erasedCustomer}@example.invalid`,
        customerB,
        customerConcurrent,
        now,
        `${testPrefix}-customer-b`,
        `${testPrefix}-b@example.test`,
        `${testPrefix}-customer-concurrent`,
        `${testPrefix}-concurrent@example.test`,
        customerDuplicate,
        `${testPrefix}-customer-duplicate`,
        `${testPrefix}-duplicate@example.test`,
        customerMismatch,
        `${testPrefix}-customer-mismatch`,
        `${testPrefix}-mismatch@example.test`,
      ],
    );

    for (const [id, tenantId, customerId] of [
      [memberA, tenantA, erasedCustomer],
      [memberConcurrent, tenantA, customerConcurrent],
      [memberDuplicate, tenantA, customerDuplicate],
      [memberMismatch, tenantA, customerMismatch],
      [memberB, tenantB, customerB],
    ]) {
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [id, tenantId, customerId, now],
      );
    }

    await seedProgram(tenantA, programA, versionA, 'POINTS');
    await seedProgram(tenantB, programB, versionB, 'VISITS');
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('ensures unique POINTS and VISITS accounts and rejects invalid dependencies or units', async () => {
    const points = await ensureAccount({
      tenantId: tenantA,
      membershipId: memberA,
      programId: programA,
      unit: 'POINTS',
    });
    const pointsAgain = await ensureAccount({
      tenantId: tenantA,
      membershipId: memberA,
      programId: programA,
      unit: 'POINTS',
    });
    const visits = await ensureAccount({
      tenantId: tenantB,
      membershipId: memberB,
      programId: programB,
      unit: 'VISITS',
    });
    accountA = points.id;
    accountB = visits.id;
    expect(pointsAgain.id).toBe(points.id);
    expect(points).toMatchObject({ unit: 'POINTS', balance: 0n, version: 0n });
    expect(visits).toMatchObject({ unit: 'VISITS', balance: 0n, version: 0n });

    await expect(
      ensureAccount({
        tenantId: tenantA,
        membershipId: memberA,
        programId: programA,
        unit: 'VISITS',
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_UNIT_MISMATCH' });
    await expect(
      ensureAccount({
        tenantId: tenantA,
        membershipId: randomUUID(),
        programId: programA,
        unit: 'POINTS',
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_ACCOUNT_NOT_FOUND' });
    await expect(
      ensureAccount({
        tenantId: tenantA,
        membershipId: memberB,
        programId: programA,
        unit: 'POINTS',
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_ACCOUNT_NOT_FOUND' });
    await expect(
      ensureAccount({
        tenantId: tenantA,
        membershipId: memberMismatch,
        programId: programB,
        unit: 'VISITS',
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_ACCOUNT_NOT_FOUND' });

    const count = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM loyalty_account
       WHERE tenant_id = $1 AND membership_id = $2 AND program_id = $3`,
      [tenantA, memberA, programA],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('posts POINTS and VISITS while preserving bigint values above Number.MAX_SAFE_INTEGER', async () => {
    const occurredAt = new Date('2026-09-16T11:00:00.000Z');
    const largeQuantity = BigInt(Number.MAX_SAFE_INTEGER) + 123_456_789n;
    const points = await postEntry({
      tenantId: tenantA,
      accountId: accountA,
      entryKind: 'CREDIT',
      quantity: largeQuantity,
      sourceKey: `${testPrefix}:large-points`,
      occurredAt,
    });
    const visits = await postEntry({
      tenantId: tenantB,
      accountId: accountB,
      entryKind: 'CREDIT',
      quantity: 1n,
      sourceKey: `${testPrefix}:visit`,
      occurredAt,
    });
    expect(points.entry.quantity).toBe(largeQuantity);
    expect(points.balance).toBe(largeQuantity);
    expect(points.balance.toString()).toBe('9007199378197780');
    expect(visits).toMatchObject({ balance: 1n, accountVersion: 1n });

    const persisted = await ownerPool.query<{ quantity: string; balance: string }>(
      `SELECT entry.quantity, account.balance
       FROM ledger_entry entry
       JOIN loyalty_account account
         ON account.tenant_id = entry.tenant_id AND account.id = entry.account_id
       WHERE entry.tenant_id = $1 AND entry.account_id = $2 AND entry.source_key = $3`,
      [tenantA, accountA, `${testPrefix}:large-points`],
    );
    expect(persisted.rows).toEqual([
      { quantity: largeQuantity.toString(), balance: largeQuantity.toString() },
    ]);
  });

  it('returns an exact duplicate source deterministically and rejects different content', async () => {
    const occurredAt = new Date('2026-09-16T11:15:00.000Z');
    const command = {
      tenantId: tenantA,
      accountId: accountA,
      entryKind: 'DEBIT' as const,
      quantity: -5n,
      sourceKey: `${testPrefix}:stable-source`,
      occurredAt,
    };
    const first = await postEntry(command);
    const second = await postEntry(command);
    expect(second).toEqual(first);
    await expect(postEntry({ ...command, quantity: -6n })).rejects.toMatchObject({
      code: 'LOYALTY_SOURCE_CONFLICT',
    });
    const count = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM ledger_entry WHERE account_id = $1 AND source_key = $2',
      [accountA, command.sourceKey],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('rejects zero and sign-incompatible quantities before persistence', async () => {
    const base = {
      tenantId: tenantA,
      accountId: accountA,
      sourceKey: `${testPrefix}:invalid`,
      occurredAt: new Date('2026-09-16T11:30:00.000Z'),
    };
    await expect(postEntry({ ...base, entryKind: 'CREDIT', quantity: 0n })).rejects.toBeInstanceOf(
      LoyaltyLedgerError,
    );
    await expect(postEntry({ ...base, entryKind: 'DEBIT', quantity: 1n })).rejects.toBeInstanceOf(
      LoyaltyLedgerError,
    );
  });

  it('serializes 12 postings on one account with no lost write or tenant B impact', async () => {
    concurrentAccount = (
      await ensureAccount(
        {
          tenantId: tenantA,
          membershipId: memberConcurrent,
          programId: programA,
          unit: 'POINTS',
        },
        concurrentRepository,
      )
    ).id;
    const tenantBBefore = await ownerPool.query<{ count: string; balance: string }>(
      `SELECT count(entry.id)::text AS count, account.balance::text AS balance
       FROM loyalty_account account
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id = account.tenant_id AND entry.account_id = account.id
       WHERE account.tenant_id = $1 AND account.id = $2
       GROUP BY account.balance`,
      [tenantB, accountB],
    );
    const quantities = Array.from({ length: 12 }, (_, index) => BigInt(index + 1));
    const results = await Promise.all(
      quantities.map((quantity, index) =>
        postEntry(
          {
            tenantId: tenantA,
            accountId: concurrentAccount,
            entryKind: 'CREDIT',
            quantity,
            sourceKey: `${testPrefix}:concurrent:${index}`,
            occurredAt: new Date('2026-09-16T11:45:00.000Z'),
          },
          concurrentRepository,
        ),
      ),
    );
    const expected = quantities.reduce((sum, value) => sum + value, 0n);
    const persisted = await ownerPool.query<{
      entries: string;
      ledger_sum: string;
      balance: string;
      version: string;
    }>(
      `SELECT count(entry.id)::text AS entries,
              COALESCE(sum(entry.quantity), 0)::text AS ledger_sum,
              account.balance::text AS balance,
              account.version::text AS version
       FROM loyalty_account account
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id = account.tenant_id AND entry.account_id = account.id
       WHERE account.tenant_id = $1 AND account.id = $2
       GROUP BY account.balance, account.version`,
      [tenantA, concurrentAccount],
    );
    expect(results).toHaveLength(12);
    expect(persisted.rows).toEqual([
      {
        entries: '12',
        ledger_sum: expected.toString(),
        balance: expected.toString(),
        version: '12',
      },
    ]);
    const tenantBAfter = await ownerPool.query<{ count: string; balance: string }>(
      `SELECT count(entry.id)::text AS count, account.balance::text AS balance
       FROM loyalty_account account
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id = account.tenant_id AND entry.account_id = account.id
       WHERE account.tenant_id = $1 AND account.id = $2
       GROUP BY account.balance`,
      [tenantB, accountB],
    );
    expect(tenantBAfter.rows).toEqual(tenantBBefore.rows);
  });

  it('serializes concurrent retries of the same source into exactly one entry', async () => {
    duplicateAccount = (
      await ensureAccount(
        {
          tenantId: tenantA,
          membershipId: memberDuplicate,
          programId: programA,
          unit: 'POINTS',
        },
        concurrentRepository,
      )
    ).id;
    const command = {
      tenantId: tenantA,
      accountId: duplicateAccount,
      entryKind: 'CREDIT' as const,
      quantity: 7n,
      sourceKey: `${testPrefix}:concurrent-duplicate`,
      occurredAt: new Date('2026-09-16T11:50:00.000Z'),
    };
    const results = await Promise.all(
      Array.from({ length: 12 }, () => postEntry(command, concurrentRepository)),
    );
    expect(new Set(results.map(({ entry }) => entry.id)).size).toBe(1);
    expect(new Set(results.map(({ balance }) => balance.toString()))).toEqual(new Set(['7']));
    const persisted = await ownerPool.query<{
      entries: string;
      balance: string;
      version: string;
    }>(
      `SELECT count(entry.id)::text AS entries,
              account.balance::text AS balance,
              account.version::text AS version
       FROM loyalty_account account
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id = account.tenant_id AND entry.account_id = account.id
       WHERE account.id = $1
       GROUP BY account.balance, account.version`,
      [duplicateAccount],
    );
    expect(persisted.rows).toEqual([{ entries: '1', balance: '7', version: '1' }]);
  });

  it('keeps balance equal to ledger sum and rebuilds an owner-corrupted projection idempotently', async () => {
    const before = await ownerPool.query<{ ledger_sum: string; version: string }>(
      `SELECT sum(entry.quantity)::text AS ledger_sum, account.version::text AS version
       FROM loyalty_account account
       JOIN ledger_entry entry
         ON entry.tenant_id = account.tenant_id AND entry.account_id = account.id
       WHERE account.id = $1
       GROUP BY account.version`,
      [accountA],
    );
    await ownerPool.query('UPDATE loyalty_account SET balance = 42 WHERE id = $1', [accountA]);
    const first = await rebuilder.rebuild(tenantA, accountA, new Date(++tick));
    const second = await rebuilder.rebuild(tenantA, accountA, new Date(++tick));
    expect(first.balance.toString()).toBe(before.rows[0]?.ledger_sum);
    expect(second).toEqual(first);
    expect(first.version.toString()).toBe(before.rows[0]?.version);
  });

  it('makes the ledger append-only and the account projection function-only for runtime', async () => {
    const entry = await ownerPool.query<{ id: string }>(
      'SELECT id FROM ledger_entry WHERE account_id = $1 ORDER BY recorded_at LIMIT 1',
      [accountA],
    );
    const entryId = entry.rows[0]!.id;
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE ledger_entry SET quantity = quantity + 1 WHERE id = $1', [entryId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM ledger_entry WHERE id = $1', [entryId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(runtimePool.query('TRUNCATE ledger_entry')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `INSERT INTO ledger_entry (
             id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
           ) VALUES ($1, $2, $3, 'CREDIT', 1, $4, now(), now())`,
          [randomUUID(), tenantA, accountA, `${testPrefix}:raw-insert`],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE loyalty_account SET balance = 0 WHERE id = $1', [accountA]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('SELECT fideleo_rebuild_loyalty_account($1, $2, now())', [tenantA, accountA]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces RLS, rollback pool isolation, and composite tenant-safe foreign keys', async () => {
    expect((await runtimePool.query('SELECT id FROM loyalty_account')).rows).toEqual([]);
    expect((await runtimePool.query('SELECT id FROM ledger_entry')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const accounts = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM loyalty_account',
      );
      const entries = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM ledger_entry',
      );
      expect(accounts.rows.length).toBeGreaterThan(0);
      expect(entries.rows.length).toBeGreaterThan(0);
      expect(accounts.rows.every(({ tenant_id }) => tenant_id === tenantA)).toBe(true);
      expect(entries.rows.every(({ tenant_id }) => tenant_id === tenantA)).toBe(true);
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      expect(
        (await client.query('SELECT id FROM loyalty_account WHERE id = $1', [accountA])).rows,
      ).toEqual([]);
      expect(
        (await client.query('SELECT id FROM ledger_entry WHERE account_id = $1', [accountA])).rows,
      ).toEqual([]);
    });
    await withCustomerTenantTransaction(runtimePool, erasedCustomer, tenantA, async (client) => {
      expect((await client.query('SELECT id FROM loyalty_account')).rows).toEqual([]);
      expect((await client.query('SELECT id FROM ledger_entry')).rows).toEqual([]);
    });
    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        expect((await client.query('SELECT id FROM loyalty_account')).rowCount).toBeGreaterThan(0);
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');
    expect((await runtimePool.query('SELECT id FROM loyalty_account')).rows).toEqual([]);

    await expect(
      ownerPool.query(
        `INSERT INTO loyalty_account (
           id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'POINTS', 0, 0, now(), now())`,
        [randomUUID(), tenantA, memberB, programA],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'loyalty_account_membership_fkey' });
    await expect(
      ownerPool.query(
        `INSERT INTO loyalty_account (
           id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'POINTS', 0, 0, now(), now())`,
        [randomUUID(), tenantA, memberMismatch, programB],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'loyalty_account_program_fkey' });
  });

  it('retains only opaque Membership references after Customer erasure and no Customer PII', async () => {
    const account = await repository.transaction(tenantA, async (transaction) => {
      const found = await transaction.findAccount(accountA);
      if (!found) throw new Error('expected account');
      return found;
    });
    expect(account.membershipId).toBe(memberA);
    const columns = await ownerPool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name IN ('loyalty_account', 'ledger_entry')`,
    );
    expect(columns.rows.map(({ column_name }) => column_name)).not.toEqual(
      expect.arrayContaining(['customer_id', 'email', 'phone', 'subject']),
    );
    const persisted = await ownerPool.query(
      `SELECT account.*, entry.source_key
       FROM loyalty_account account
       LEFT JOIN ledger_entry entry
         ON entry.tenant_id = account.tenant_id AND entry.account_id = account.id
       WHERE account.id = $1`,
      [accountA],
    );
    expect(JSON.stringify(persisted.rows)).not.toContain(
      `erased+${erasedCustomer}@example.invalid`,
    );
    expect(JSON.stringify(persisted.rows)).not.toContain(`erased:${erasedCustomer}`);
  });

  it('forces RLS and keeps runtime privileges limited to SELECT plus canonical functions', async () => {
    const relations = await ownerPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class WHERE relname = ANY($1::text[]) ORDER BY relname`,
      [['loyalty_account', 'ledger_entry']],
    );
    expect(relations.rows).toHaveLength(2);
    expect(
      relations.rows.every(
        ({ relrowsecurity, relforcerowsecurity }) => relrowsecurity && relforcerowsecurity,
      ),
    ).toBe(true);
    const privileges = await ownerPool.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = 'fideleo_app'
         AND table_name IN ('loyalty_account', 'ledger_entry')
       ORDER BY table_name, privilege_type`,
    );
    expect(privileges.rows).toEqual([
      { table_name: 'ledger_entry', privilege_type: 'SELECT' },
      { table_name: 'loyalty_account', privilege_type: 'SELECT' },
    ]);
    const role = await ownerPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'fideleo_app'`,
    );
    expect(role.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  });
});
