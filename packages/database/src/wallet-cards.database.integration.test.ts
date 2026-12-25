import { encodeWalletCardCode, WalletCardAccessError } from '@fideleo/domain';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';
import { PostgresWalletCardRepository } from './wallet-cards';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid78-db-${randomUUID().slice(0, 8)}`;
const baseTime = Date.parse('2026-12-14T10:00:00.000Z');

function hash(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

function newCode(): string {
  return encodeWalletCardCode(randomBytes(16));
}

describe('PostgreSQL Wallet cards (FID-78)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresWalletCardRepository(runtimePool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeA2 = randomUUID();
  const storeB = randomUUID();
  const customerX = randomUUID();
  const customerY = randomUUID();
  const membershipXA = randomUUID();
  const membershipXB = randomUUID();
  const membershipYA = randomUUID();
  const ownerA = randomUUID();
  const cashierA = randomUUID();
  const marketingA = randomUUID();
  let tick = baseTime;
  const now = () => new Date(++tick);

  async function cleanup(): Promise<void> {
    const tenants = `SELECT id FROM tenant WHERE slug LIKE $1`;
    for (const table of [
      'wallet_card_resolution',
      'wallet_card_sync',
      'wallet_card',
      'wallet_card_revision',
      'membership',
      'staff_store_scope',
      'staff_membership',
      'store',
    ])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  async function addStaff(
    tenantId: string,
    membershipId: string,
    role: 'OWNER' | 'CASHIER' | 'MARKETING',
    scopedStoreId?: string,
  ): Promise<void> {
    const userId = randomUUID();
    const createdAt = new Date(baseTime - 60_000);
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, `${testPrefix}-${membershipId}`, `${role} FID-78`, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores, created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
      [membershipId, tenantId, userId, role, role === 'OWNER', createdAt],
    );
    if (scopedStoreId)
      await ownerPool.query(
        `INSERT INTO staff_store_scope (id, tenant_id, staff_membership_id, store_id, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantId, membershipId, scopedStoreId, createdAt],
      );
  }

  async function issue(customerId: string, membershipId: string, code = newCode()) {
    const issuedAt = now();
    const record = await repository.issue({
      id: randomUUID(),
      customerId,
      membershipId,
      codeHash: hash(code),
      issuedAt,
    });
    return { code, record };
  }

  function resolve(
    code: string,
    input: { tenantId?: string; storeId?: string; staffMembershipId?: string } = {},
  ) {
    const at = now();
    return repository.resolve({
      codeHash: hash(code),
      tenantId: input.tenantId ?? tenantA,
      storeId: input.storeId ?? storeA,
      staffMembershipId: input.staffMembershipId ?? cashierA,
      resolutionId: randomUUID(),
      now: at,
      expiresAt: new Date(at.getTime() + 180_000),
    });
  }

  beforeAll(async () => {
    await cleanup();
    const createdAt = new Date(baseTime - 60_000);
    for (const [id, suffix] of [
      [tenantA, 'tenant-a'],
      [tenantB, 'tenant-b'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-78 ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, createdAt],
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
      [storeA2, tenantA, 'store-a2'],
      [storeB, tenantB, 'store-b'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'Africa/Casablanca', 'ACTIVE', $5, $6, $6)`,
        [id, tenantId, `FID-78 ${code}`, code, hours, createdAt],
      );
    for (const [id, suffix] of [
      [customerX, 'customer-x'],
      [customerY, 'customer-y'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [id, `${testPrefix}-${suffix}`, `${suffix}@example.test`, createdAt],
      );
    for (const [id, tenantId, customerId] of [
      [membershipXA, tenantA, customerX],
      [membershipXB, tenantB, customerX],
      [membershipYA, tenantA, customerY],
    ] as const)
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [id, tenantId, customerId, createdAt],
      );
    await addStaff(tenantA, ownerA, 'OWNER');
    await addStaff(tenantA, cashierA, 'CASHIER', storeA);
    await addStaff(tenantA, marketingA, 'MARKETING');
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtimePool.end(), ownerPool.end()]);
  });

  it('stores only the code hash and resolves the Membership in its own tenant', async () => {
    const { code, record } = await issue(customerX, membershipXA);
    expect(record).toEqual({ tenantId: tenantA, revision: 1n });
    const stored = await ownerPool.query<{ hash: string }>(
      `SELECT encode(code_hash, 'hex') AS hash FROM wallet_card WHERE membership_id = $1`,
      [membershipXA],
    );
    expect(stored.rows).toEqual([{ hash: hash(code) }]);
    expect(JSON.stringify(stored.rows)).not.toContain(code);

    await expect(resolve(code)).resolves.toMatchObject({
      membershipId: membershipXA,
      membershipStatus: 'ACTIVE',
    });
    // Le code reste valide : une carte Wallet est lue à chaque passage.
    await expect(
      resolve(code, { staffMembershipId: ownerA, storeId: storeA2 }),
    ).resolves.toMatchObject({ membershipId: membershipXA });
    const audit = await ownerPool.query(
      'SELECT store_id FROM wallet_card_resolution WHERE membership_id = $1 ORDER BY created_at',
      [membershipXA],
    );
    expect(audit.rows).toEqual([{ store_id: storeA }, { store_id: storeA2 }]);
  });

  it('never resolves a card of another tenant', async () => {
    const { code } = await issue(customerX, membershipXB);
    await expect(resolve(code)).resolves.toBeNull();
  });

  it('rotates the code on reissue, revokes it on demand and bumps the card revision', async () => {
    const first = await issue(customerY, membershipYA);
    const second = await issue(customerY, membershipYA);
    expect(second.record.revision).toBe(first.record.revision + 1n);
    await expect(resolve(first.code)).resolves.toBeNull();
    await expect(resolve(second.code)).resolves.toMatchObject({ membershipId: membershipYA });

    await expect(
      repository.revoke({ customerId: customerY, membershipId: membershipYA, revokedAt: now() }),
    ).resolves.toBe(1);
    await expect(resolve(second.code)).resolves.toBeNull();
    const revision = await ownerPool.query<{ revision: string }>(
      'SELECT revision::text FROM wallet_card_revision WHERE membership_id = $1',
      [membershipYA],
    );
    expect(revision.rows).toEqual([{ revision: String(second.record.revision + 1n) }]);
    await expect(
      repository.revoke({ customerId: customerY, membershipId: membershipYA, revokedAt: now() }),
    ).resolves.toBe(0);
  });

  it('finds the active card only for its owner (ADR-014 §10)', async () => {
    const owned = { customerId: customerY, membershipId: membershipYA };
    await expect(repository.findActive(owned)).resolves.toBeNull();
    const { code, record } = await issue(customerY, membershipYA);
    await expect(repository.findActive(owned)).resolves.toMatchObject({
      codeHash: hash(code),
      tenantId: tenantA,
      revision: record.revision,
    });
    await expect(repository.findActive({ ...owned, customerId: customerX })).rejects.toMatchObject({
      code: 'WALLET_CARD_SCOPE_INVALID',
    });
    await repository.revoke({ ...owned, revokedAt: now() });
    await expect(repository.findActive(owned)).resolves.toBeNull();
  });

  it("refuses to issue or revoke another Customer's card", async () => {
    await expect(issue(customerY, membershipXA)).rejects.toMatchObject({
      code: 'WALLET_CARD_SCOPE_INVALID',
    });
    await expect(
      repository.revoke({ customerId: customerY, membershipId: membershipXA, revokedAt: now() }),
    ).rejects.toBeInstanceOf(WalletCardAccessError);
  });

  it('registers a card for Wallet updates only for its owner', async () => {
    const id = randomUUID();
    await repository.issue({
      id,
      customerId: customerX,
      membershipId: membershipXA,
      codeHash: hash(newCode()),
      issuedAt: now(),
    });
    // Sans programme publié, la carte n'a rien à afficher.
    await expect(
      repository.loadSource({ tenantId: tenantA, walletCardId: id, now: now() }),
    ).resolves.toBeNull();
    const register = (customerId: string) =>
      repository.registerSync({
        customerId,
        walletCardId: id,
        provider: 'GOOGLE_WALLET',
        registeredAt: now(),
        startSynced: true,
      });
    await expect(register(customerY)).rejects.toMatchObject({
      code: 'WALLET_CARD_SCOPE_INVALID',
    });
    await register(customerX);
    const row = await ownerPool.query(
      `SELECT dirty_version::text, synced_version::text, due_at, synced_state_hash AS hash
       FROM wallet_card_sync WHERE wallet_card_id = $1`,
      [id],
    );
    expect(row.rows).toEqual([
      { dirty_version: '1', synced_version: '1', due_at: null, hash: null },
    ]);
  });

  it('refuses issuance for an inactive Membership and reports the status when read', async () => {
    const { code } = await issue(customerX, membershipXA);
    await ownerPool.query(
      `UPDATE membership SET status = 'SUSPENDED', suspended_at = $2, updated_at = $2
       WHERE id = $1`,
      [membershipXA, new Date(baseTime)],
    );
    try {
      await expect(issue(customerX, membershipXA)).rejects.toMatchObject({
        code: 'WALLET_CARD_MEMBERSHIP_INACTIVE',
      });
      await expect(resolve(code)).resolves.toMatchObject({ membershipStatus: 'SUSPENDED' });
    } finally {
      await ownerPool.query(
        `UPDATE membership SET status = 'ACTIVE', reactivated_at = $2, updated_at = $2
         WHERE id = $1`,
        [membershipXA, new Date(baseTime + 1)],
      );
    }
  });

  it('refuses staff outside the store scope or without a cashier role', async () => {
    const { code } = await issue(customerX, membershipXA);
    await expect(resolve(code, { storeId: storeA2 })).rejects.toMatchObject({
      code: 'WALLET_CARD_SCOPE_INVALID',
    });
    await expect(resolve(code, { staffMembershipId: marketingA })).rejects.toMatchObject({
      code: 'WALLET_CARD_SCOPE_INVALID',
    });
    await expect(resolve(code, { tenantId: tenantB, storeId: storeB })).rejects.toMatchObject({
      code: 'WALLET_CARD_SCOPE_INVALID',
    });
  });

  it('keeps cards behind RLS and write-protected for the runtime role', async () => {
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      const rows = await client.query('SELECT id FROM wallet_card WHERE tenant_id = $1', [tenantA]);
      expect(rows.rows).toEqual([]);
    });
    await withCustomerTransaction(runtimePool, customerX, async (client) => {
      const rows = await client.query('SELECT id FROM wallet_card');
      expect(rows.rows).toEqual([]);
    });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE wallet_card SET revoked_at = NULL'),
      ),
    ).rejects.toThrow(/permission denied/iu);
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM wallet_card_resolution'),
      ),
    ).rejects.toThrow(/permission denied/iu);
  });
});
