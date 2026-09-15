import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresCustomerQrRepository } from './customer-qr';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid26-db-${randomUUID().slice(0, 8)}`;
const baseTime = Date.parse('2026-09-15T10:00:00.000Z');

function hash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function opaqueToken(): string {
  return randomBytes(24).toString('base64url');
}

describe('PostgreSQL Customer QR tokens and operation contexts', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresCustomerQrRepository(runtimePool);
  const concurrentRepository = new PostgresCustomerQrRepository(concurrencyPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeA2 = randomUUID();
  const storeB = randomUUID();
  const customerX = randomUUID();
  const customerNoMembership = randomUUID();
  const customerSuspendedMembership = randomUUID();
  const customerClosedMembership = randomUUID();
  const customerConcurrentIssue = randomUUID();
  const customerConcurrentIssueRevoke = randomUUID();
  const membershipA = randomUUID();
  const membershipB = randomUUID();
  const membershipSuspended = randomUUID();
  const membershipClosed = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const cashierA = randomUUID();
  let tick = baseTime;

  const now = () => new Date(++tick);

  async function cleanup(): Promise<void> {
    await ownerPool.query(
      `DELETE FROM qr_operation_context
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM customer_qr_token
       WHERE customer_id IN (SELECT id FROM customer WHERE subject LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM consent_decision
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM staff_store_scope
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM staff_membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query(
      `DELETE FROM store WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  async function issue(
    customerId: string,
    issuedAt = now(),
  ): Promise<{ id: string; token: string; issuedAt: Date; expiresAt: Date }> {
    const id = randomUUID();
    const token = opaqueToken();
    const expiresAt = new Date(issuedAt.getTime() + 60_000);
    await repository.issueForCustomer({
      id,
      customerId,
      tokenHash: hash(token),
      issuedAt,
      expiresAt,
    });
    return { id, token, issuedAt, expiresAt };
  }

  function consume(
    repo: PostgresCustomerQrRepository,
    token: string,
    input: {
      tenantId?: string;
      storeId?: string;
      staffMembershipId?: string;
      resolutionId?: string;
      at?: Date;
    } = {},
  ) {
    const at = input.at ?? now();
    return repo.consumeForResolution({
      tokenHash: hash(token),
      tenantId: input.tenantId ?? tenantA,
      storeId: input.storeId ?? storeA,
      staffMembershipId: input.staffMembershipId ?? ownerA,
      resolutionId: input.resolutionId ?? randomUUID(),
      now: at,
      expiresAt: new Date(at.getTime() + 180_000),
    });
  }

  async function addStaff(
    tenantId: string,
    membershipId: string,
    role: 'OWNER' | 'CASHIER',
    scopedStoreId?: string,
  ): Promise<void> {
    const userId = randomUUID();
    const createdAt = new Date(baseTime - 60_000);
    await ownerPool.query(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, `${testPrefix}-${membershipId}`, `${role} FID-26`, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
      [membershipId, tenantId, userId, role, role === 'OWNER', createdAt],
    );
    if (scopedStoreId) {
      await ownerPool.query(
        `INSERT INTO staff_store_scope (
           id, tenant_id, staff_membership_id, store_id, created_at
         ) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantId, membershipId, scopedStoreId, createdAt],
      );
    }
  }

  beforeAll(async () => {
    await cleanup();
    const createdAt = new Date(baseTime - 60_000);
    for (const [id, suffix] of [
      [tenantA, 'tenant-a'],
      [tenantB, 'tenant-b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-26 ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, createdAt],
      );
    }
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
      [storeA2, tenantA, 'store-a2'],
      [storeB, tenantB, 'store-b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'UTC', 'ACTIVE', $5, $6, $6)`,
        [id, tenantId, `FID-26 ${code}`, code, hours, createdAt],
      );
    }
    for (const [id, suffix] of [
      [customerX, 'customer-x'],
      [customerNoMembership, 'customer-none'],
      [customerSuspendedMembership, 'customer-suspended'],
      [customerClosedMembership, 'customer-closed'],
      [customerConcurrentIssue, 'customer-concurrent-issue'],
      [customerConcurrentIssueRevoke, 'customer-concurrent-issue-revoke'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [id, `${testPrefix}-${suffix}`, `${suffix}@example.test`, createdAt],
      );
    }
    for (const [id, tenantId, customerId, status] of [
      [membershipA, tenantA, customerX, 'ACTIVE'],
      [membershipB, tenantB, customerX, 'ACTIVE'],
      [membershipSuspended, tenantA, customerSuspendedMembership, 'SUSPENDED'],
      [membershipClosed, tenantA, customerClosedMembership, 'CLOSED'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, NULL)`,
        [
          id,
          tenantId,
          customerId,
          status,
          createdAt,
          status === 'SUSPENDED' ? createdAt : null,
          status === 'CLOSED' ? createdAt : null,
        ],
      );
    }
    await addStaff(tenantA, ownerA, 'OWNER');
    await addStaff(tenantB, ownerB, 'OWNER');
    await addStaff(tenantA, cashierA, 'CASHIER', storeA);
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('persists only a 32-byte hash and denies runtime table scans', async () => {
    const issued = await issue(customerX);
    const row = await ownerPool.query<{ hash: string; encoded: string }>(
      `SELECT encode(token_hash, 'hex') AS hash, encode(token_hash, 'escape') AS encoded
       FROM customer_qr_token WHERE id = $1`,
      [issued.id],
    );
    expect(row.rows).toEqual([{ hash: hash(issued.token), encoded: expect.any(String) }]);
    expect(JSON.stringify(row.rows)).not.toContain(issued.token);
    await expect(runtimePool.query('SELECT * FROM customer_qr_token')).rejects.toThrow(
      /permission denied/iu,
    );
  });

  it('keeps the exact expiry boundary and rejects at expiresAt', async () => {
    const beforeBoundary = await issue(customerNoMembership, new Date(baseTime + 1_000_000));
    await expect(
      consume(repository, beforeBoundary.token, {
        at: new Date(beforeBoundary.expiresAt.getTime() - 1),
      }),
    ).resolves.toMatchObject({ status: 'MEMBERSHIP_REQUIRED' });

    const atBoundary = await issue(customerNoMembership, new Date(baseTime + 2_000_000));
    await expect(
      consume(repository, atBoundary.token, { at: atBoundary.expiresAt }),
    ).resolves.toBeNull();
  });

  it('revokes active tokens explicitly and automatically on replacement', async () => {
    const explicit = await issue(customerNoMembership, new Date(baseTime + 3_000_000));
    await expect(
      repository.revokeForCustomer(customerNoMembership, new Date(explicit.issuedAt.getTime() + 1)),
    ).resolves.toBe(1);
    await expect(
      consume(repository, explicit.token, { at: new Date(explicit.issuedAt.getTime() + 2) }),
    ).resolves.toBeNull();

    const first = await issue(customerNoMembership, new Date(baseTime + 4_000_000));
    const second = await issue(customerNoMembership, new Date(baseTime + 4_000_001));
    await expect(
      consume(repository, first.token, { at: new Date(baseTime + 4_000_002) }),
    ).resolves.toBeNull();
    await expect(
      consume(repository, second.token, { at: new Date(baseTime + 4_000_003) }),
    ).resolves.toMatchObject({ status: 'MEMBERSHIP_REQUIRED' });
  });

  it('returns only the Membership in the scanning tenant and preserves all lifecycle states', async () => {
    const active = await issue(customerX, new Date(baseTime + 5_000_000));
    await expect(
      consume(repository, active.token, { at: new Date(baseTime + 5_000_001) }),
    ).resolves.toMatchObject({
      membershipId: membershipA,
      membershipStatus: 'ACTIVE',
    });

    const suspended = await issue(customerSuspendedMembership, new Date(baseTime + 5_100_000));
    await expect(
      consume(repository, suspended.token, { at: new Date(baseTime + 5_100_001) }),
    ).resolves.toMatchObject({
      membershipId: membershipSuspended,
      membershipStatus: 'SUSPENDED',
    });

    const closed = await issue(customerClosedMembership, new Date(baseTime + 5_200_000));
    await expect(
      consume(repository, closed.token, { at: new Date(baseTime + 5_200_001) }),
    ).resolves.toMatchObject({ membershipId: membershipClosed, membershipStatus: 'CLOSED' });

    const states = await ownerPool.query<{ id: string; status: string }>(
      'SELECT id, status FROM membership WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[membershipA, membershipSuspended, membershipClosed]],
    );
    expect(new Map(states.rows.map(({ id, status }) => [id, status]))).toEqual(
      new Map([
        [membershipA, 'ACTIVE'],
        [membershipSuspended, 'SUSPENDED'],
        [membershipClosed, 'CLOSED'],
      ]),
    );
  });

  it('creates no Membership or consent and only writes QR state plus one context', async () => {
    const before = await ownerPool.query<{
      tenants: string;
      stores: string;
      staffMemberships: string;
      customers: string;
      memberships: string;
      consents: string;
    }>(
      `SELECT
         (SELECT count(*) FROM tenant WHERE id = ANY($1::uuid[]))::text AS tenants,
         (SELECT count(*) FROM store WHERE tenant_id = ANY($1::uuid[]))::text AS stores,
         (SELECT count(*) FROM staff_membership WHERE tenant_id = ANY($1::uuid[]))::text
           AS "staffMemberships",
         (SELECT count(*) FROM customer WHERE id = ANY($2::uuid[]))::text AS customers,
         (SELECT count(*) FROM membership WHERE customer_id = ANY($2::uuid[]))::text AS memberships,
         (SELECT count(*) FROM consent_decision WHERE tenant_id = ANY($1::uuid[]))::text AS consents`,
      [
        [tenantA, tenantB],
        [customerX, customerNoMembership, customerSuspendedMembership, customerClosedMembership],
      ],
    );
    const issued = await issue(customerNoMembership, new Date(baseTime + 6_000_000));
    const resolved = await consume(repository, issued.token, {
      at: new Date(baseTime + 6_000_001),
    });
    const after = await ownerPool.query<{
      tenants: string;
      stores: string;
      staffMemberships: string;
      customers: string;
      memberships: string;
      consents: string;
    }>(
      `SELECT
         (SELECT count(*) FROM tenant WHERE id = ANY($1::uuid[]))::text AS tenants,
         (SELECT count(*) FROM store WHERE tenant_id = ANY($1::uuid[]))::text AS stores,
         (SELECT count(*) FROM staff_membership WHERE tenant_id = ANY($1::uuid[]))::text
           AS "staffMemberships",
         (SELECT count(*) FROM customer WHERE id = ANY($2::uuid[]))::text AS customers,
         (SELECT count(*) FROM membership WHERE customer_id = ANY($2::uuid[]))::text AS memberships,
         (SELECT count(*) FROM consent_decision WHERE tenant_id = ANY($1::uuid[]))::text AS consents`,
      [
        [tenantA, tenantB],
        [customerX, customerNoMembership, customerSuspendedMembership, customerClosedMembership],
      ],
    );
    expect(resolved).toMatchObject({ status: 'MEMBERSHIP_REQUIRED', membershipId: null });
    expect(after.rows).toEqual(before.rows);
  });

  it('allows exactly one of 12 concurrent resolutions and one context', async () => {
    const issued = await issue(customerX, new Date(baseTime + 7_000_000));
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        consume(concurrentRepository, issued.token, { at: new Date(baseTime + 7_000_001) }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    const contexts = await ownerPool.query<{ count: string }>(
      'SELECT count(*) FROM qr_operation_context WHERE qr_token_id = $1',
      [issued.id],
    );
    expect(contexts.rows[0]?.count).toBe('1');
  });

  it('serializes 12 concurrent emissions and leaves only the final token active', async () => {
    const emissions = Array.from({ length: 12 }, (_, index) => {
      const issuedAt = new Date(baseTime + 12_000_000 + (11 - index));
      const token = opaqueToken();
      return {
        id: randomUUID(),
        customerId: customerConcurrentIssue,
        token,
        tokenHash: hash(token),
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 60_000),
      };
    });

    await Promise.all(
      emissions.map(({ id, customerId, tokenHash, issuedAt, expiresAt }) =>
        concurrentRepository.issueForCustomer({
          id,
          customerId,
          tokenHash,
          issuedAt,
          expiresAt,
        }),
      ),
    );

    const persisted = await ownerPool.query<{
      id: string;
      issued_at: Date;
      revoked_at: Date | null;
      consumed_at: Date | null;
    }>(
      `SELECT id, issued_at, revoked_at, consumed_at
       FROM customer_qr_token
       WHERE customer_id = $1`,
      [customerConcurrentIssue],
    );
    expect(persisted.rows).toHaveLength(12);
    const active = persisted.rows.filter(
      ({ revoked_at, consumed_at }) => revoked_at === null && consumed_at === null,
    );
    expect(active).toHaveLength(1);
    expect(
      persisted.rows.every(
        ({ issued_at, revoked_at }) => revoked_at === null || revoked_at >= issued_at,
      ),
    ).toBe(true);

    const activeEmission = emissions.find(({ id }) => id === active[0]!.id)!;
    const resolutionTime = new Date(baseTime + 12_000_100);
    await expect(
      consume(concurrentRepository, activeEmission.token, { at: resolutionTime }),
    ).resolves.toMatchObject({ status: 'MEMBERSHIP_REQUIRED' });
    await expect(
      consume(concurrentRepository, activeEmission.token, { at: resolutionTime }),
    ).resolves.toBeNull();
  });

  it('orders concurrent issue and revoke mutations on the same Customer', async () => {
    const issuedAt = new Date(baseTime + 13_000_100);
    const token = opaqueToken();
    const [, revoked] = await Promise.all([
      concurrentRepository.issueForCustomer({
        id: randomUUID(),
        customerId: customerConcurrentIssueRevoke,
        tokenHash: hash(token),
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 60_000),
      }),
      concurrentRepository.revokeForCustomer(
        customerConcurrentIssueRevoke,
        new Date(baseTime + 13_000_000),
      ),
    ]);

    const rows = await ownerPool.query<{
      issued_at: Date;
      revoked_at: Date | null;
      consumed_at: Date | null;
    }>(
      `SELECT issued_at, revoked_at, consumed_at
       FROM customer_qr_token
       WHERE customer_id = $1`,
      [customerConcurrentIssueRevoke],
    );
    expect(rows.rows).toHaveLength(1);
    expect(revoked === 0 || revoked === 1).toBe(true);
    expect(rows.rows[0]!.revoked_at === null).toBe(revoked === 0);
    expect(
      rows.rows[0]!.revoked_at === null || rows.rows[0]!.revoked_at >= rows.rows[0]!.issued_at,
    ).toBe(true);
  });

  it('rechecks tenant, active store, Staff state, role and store scope before token lookup', async () => {
    const issued = await issue(customerX, new Date(baseTime + 8_000_000));
    await expect(
      consume(repository, issued.token, { storeId: storeA2, staffMembershipId: cashierA }),
    ).rejects.toMatchObject({ code: 'QR_SCOPE_INVALID' });
    await expect(
      consume(repository, issued.token, {
        tenantId: tenantB,
        storeId: storeB,
        staffMembershipId: ownerA,
      }),
    ).rejects.toMatchObject({ code: 'QR_SCOPE_INVALID' });
    await expect(
      consume(repository, issued.token, { storeId: randomUUID() }),
    ).rejects.toMatchObject({
      code: 'QR_SCOPE_INVALID',
    });

    await ownerPool.query(
      `UPDATE store SET status = 'SUSPENDED', suspended_at = $2, updated_at = $2
       WHERE id = $1`,
      [storeA, new Date(baseTime + 8_000_001)],
    );
    await expect(consume(repository, issued.token)).rejects.toMatchObject({
      code: 'QR_SCOPE_INVALID',
    });
    await ownerPool.query(
      `UPDATE store SET status = 'ACTIVE', suspended_at = NULL, updated_at = $2 WHERE id = $1`,
      [storeA, new Date(baseTime + 8_000_002)],
    );

    await ownerPool.query(
      "UPDATE staff_membership SET status = 'SUSPENDED', updated_at = $2 WHERE id = $1",
      [ownerA, new Date(baseTime + 8_000_003)],
    );
    await expect(consume(repository, issued.token)).rejects.toMatchObject({
      code: 'QR_SCOPE_INVALID',
    });
    await ownerPool.query(
      "UPDATE staff_membership SET status = 'ACTIVE', updated_at = $2 WHERE id = $1",
      [ownerA, new Date(baseTime + 8_000_004)],
    );

    const ownerUser = await ownerPool.query<{ staff_user_id: string }>(
      'SELECT staff_user_id FROM staff_membership WHERE id = $1',
      [ownerA],
    );
    await ownerPool.query(
      "UPDATE staff_user SET status = 'REVOKED', updated_at = $2 WHERE id = $1",
      [ownerUser.rows[0]!.staff_user_id, new Date(baseTime + 8_000_005)],
    );
    await expect(consume(repository, issued.token)).rejects.toMatchObject({
      code: 'QR_SCOPE_INVALID',
    });
    await ownerPool.query(
      "UPDATE staff_user SET status = 'ACTIVE', updated_at = $2 WHERE id = $1",
      [ownerUser.rows[0]!.staff_user_id, new Date(baseTime + 8_000_006)],
    );
    await expect(
      consume(repository, issued.token, { at: new Date(baseTime + 8_000_007) }),
    ).resolves.toMatchObject({ membershipId: membershipA });
  });

  it('rolls back token consumption when context insertion fails', async () => {
    const first = await issue(customerX, new Date(baseTime + 9_000_000));
    const duplicateResolutionId = randomUUID();
    await consume(repository, first.token, {
      resolutionId: duplicateResolutionId,
      at: new Date(baseTime + 9_000_001),
    });
    const second = await issue(customerX, new Date(baseTime + 9_100_000));
    await expect(
      consume(repository, second.token, {
        resolutionId: duplicateResolutionId,
        at: new Date(baseTime + 9_100_001),
      }),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      consume(repository, second.token, { at: new Date(baseTime + 9_100_002) }),
    ).resolves.toMatchObject({ membershipId: membershipA });
  });

  it('enforces composite tenant FKs for store, Staff and Membership', async () => {
    const issued = await issue(customerX, new Date(baseTime + 10_000_000));
    const values = [
      randomUUID(),
      tenantA,
      storeB,
      ownerA,
      customerX,
      membershipA,
      issued.id,
      new Date(baseTime + 10_000_001),
      new Date(baseTime + 10_180_001),
    ];
    await expect(
      ownerPool.query(
        `INSERT INTO qr_operation_context (
           id, tenant_id, store_id, staff_membership_id, customer_id,
           membership_id, qr_token_id, resolution_status, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'MEMBERSHIP_FOUND', $8, $9)`,
        values,
      ),
    ).rejects.toMatchObject({ code: '23503' });

    values[0] = randomUUID();
    values[2] = storeA;
    values[3] = ownerB;
    await expect(
      ownerPool.query(
        `INSERT INTO qr_operation_context (
           id, tenant_id, store_id, staff_membership_id, customer_id,
           membership_id, qr_token_id, resolution_status, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'MEMBERSHIP_FOUND', $8, $9)`,
        values,
      ),
    ).rejects.toMatchObject({ code: '23503' });

    values[0] = randomUUID();
    values[3] = ownerA;
    values[5] = membershipB;
    await expect(
      ownerPool.query(
        `INSERT INTO qr_operation_context (
           id, tenant_id, store_id, staff_membership_id, customer_id,
           membership_id, qr_token_id, resolution_status, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'MEMBERSHIP_FOUND', $8, $9)`,
        values,
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('isolates contexts with forced RLS and leaks no context through max=1 or rollback', async () => {
    const tokenA = await issue(customerX, new Date(baseTime + 11_000_000));
    await consume(repository, tokenA.token, { at: new Date(baseTime + 11_000_001) });
    const tokenB = await issue(customerX, new Date(baseTime + 11_100_000));
    await consume(repository, tokenB.token, {
      tenantId: tenantB,
      storeId: storeB,
      staffMembershipId: ownerB,
      at: new Date(baseTime + 11_100_001),
    });
    const blockedInsertToken = await issue(customerX, new Date(baseTime + 11_200_000));

    expect((await runtimePool.query('SELECT id FROM qr_operation_context')).rows).toEqual([]);
    await withCustomerTenantTransaction(runtimePool, customerX, tenantA, async (client) => {
      expect((await client.query('SELECT id FROM qr_operation_context')).rows).toEqual([]);
    });
    await expect(
      withCustomerTenantTransaction(runtimePool, customerX, tenantA, (client) =>
        client.query(
          `INSERT INTO qr_operation_context (
             id, tenant_id, store_id, staff_membership_id, customer_id,
             membership_id, qr_token_id, resolution_status, created_at, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'MEMBERSHIP_FOUND', $8, $9)`,
          [
            randomUUID(),
            tenantA,
            storeA,
            ownerA,
            customerX,
            membershipA,
            blockedInsertToken.id,
            new Date(baseTime + 11_200_001),
            new Date(baseTime + 11_380_001),
          ],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const rows = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM qr_operation_context',
      );
      expect(rows.rowCount).toBeGreaterThan(0);
      expect(rows.rows.every(({ tenant_id }) => tenant_id === tenantA)).toBe(true);
      expect(rows.rows.some(({ tenant_id }) => tenant_id === tenantB)).toBe(false);
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      const rows = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM qr_operation_context',
      );
      expect(rows.rowCount).toBeGreaterThan(0);
      expect(rows.rows.every(({ tenant_id }) => tenant_id === tenantB)).toBe(true);
    });
    expect((await runtimePool.query('SELECT id FROM qr_operation_context')).rows).toEqual([]);

    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantB]);
      expect((await client.query('SELECT id FROM qr_operation_context')).rowCount).toBeGreaterThan(
        0,
      );
      await client.query('ROLLBACK');
      expect((await client.query('SELECT id FROM qr_operation_context')).rows).toEqual([]);
    } finally {
      client.release();
    }
  });
});
