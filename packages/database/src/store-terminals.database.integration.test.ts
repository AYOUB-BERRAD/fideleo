import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresStaffAccessRepository } from './staff-access';
import { PostgresStoreTerminalRepository } from './store-terminals';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid80-db-${randomUUID().slice(0, 8)}`;
const baseTime = Date.parse('2026-12-15T10:00:00.000Z');

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function secret(): string {
  return randomBytes(32).toString('base64url');
}

describe('PostgreSQL store terminals (FID-80)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresStoreTerminalRepository(runtimePool);
  const staffAccess = new PostgresStaffAccessRepository(runtimePool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeA2 = randomUUID();
  const storeSuspended = randomUUID();
  const storeB = randomUUID();
  const ownerA = randomUUID();
  const cashierA = randomUUID();
  const ownerB = randomUUID();
  let tick = baseTime;
  const now = () => new Date((tick += 1_000));

  async function cleanup(): Promise<void> {
    const tenants = `SELECT id FROM tenant WHERE slug LIKE $1`;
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

  async function addStaff(
    tenantId: string,
    membershipId: string,
    role: 'OWNER' | 'CASHIER',
    scopedStoreId?: string,
  ): Promise<void> {
    const userId = randomUUID();
    const createdAt = new Date(baseTime - 60_000);
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, `${testPrefix}-${membershipId}`, `${role} FID-80`, createdAt],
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

  async function create(
    input: { tenantId?: string; storeId?: string; creator?: string; label?: string } = {},
  ) {
    const activationToken = secret();
    const activationCode = randomBytes(4).toString('hex').toUpperCase();
    const at = now();
    const terminal = await repository.create({
      terminalId: randomUUID(),
      staffUserId: randomUUID(),
      staffMembershipId: randomUUID(),
      storeScopeId: randomUUID(),
      tenantId: input.tenantId ?? tenantA,
      storeId: input.storeId ?? storeA,
      label: input.label ?? 'Comptoir',
      creatorMembershipId: input.creator ?? ownerA,
      activationTokenHash: hash(activationToken),
      activationCodeHash: hash(activationCode),
      activationExpiresAt: new Date(at.getTime() + 86_400_000),
      auditId: randomUUID(),
      requestId: randomUUID(),
      now: at,
    });
    return { terminal, activationToken, activationCode };
  }

  function activate(input: { token?: string; code?: string; at?: Date }) {
    const credential = `fdt_${secret()}`;
    return repository
      .activate({
        activationTokenHash: input.token === undefined ? null : hash(input.token),
        activationCodeHash: input.code === undefined ? null : hash(input.code),
        credentialHash: hash(credential),
        auditId: randomUUID(),
        now: input.at ?? now(),
      })
      .then((activated) => ({ activated, credential }));
  }

  function authenticate(credential: string) {
    return repository.authenticate({ credentialHash: hash(credential), now: now() });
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
    for (const [id, tenantId, code, status] of [
      [storeA, tenantA, 'store-a', 'ACTIVE'],
      [storeA2, tenantA, 'store-a2', 'ACTIVE'],
      [storeSuspended, tenantA, 'store-s', 'SUSPENDED'],
      [storeB, tenantB, 'store-b', 'ACTIVE'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, created_at, updated_at,
           suspended_at
         ) VALUES ($1, $2, $3, $4, 'Africa/Casablanca', $5, $6, $7, $7, $8)`,
        [
          id,
          tenantId,
          `FID-80 ${code}`,
          code,
          status,
          hours,
          createdAt,
          status === 'SUSPENDED' ? createdAt : null,
        ],
      );
    await addStaff(tenantA, ownerA, 'OWNER');
    await addStaff(tenantA, cashierA, 'CASHIER', storeA);
    await addStaff(tenantB, ownerB, 'OWNER');
  });

  afterAll(async () => {
    await cleanup();
    await runtimePool.end();
    await ownerPool.end();
  });

  it('creates a pending terminal whose CASHIER membership grants nothing yet', async () => {
    const { terminal } = await create({ label: 'Caisse 1' });
    expect(terminal).toMatchObject({
      tenantId: tenantA,
      storeId: storeA,
      label: 'Caisse 1',
      status: 'PENDING',
      activatedAt: null,
    });
    const membership = await ownerPool.query<{ role: string; status: string; all_stores: boolean }>(
      'SELECT role, status, all_stores FROM staff_membership WHERE id = $1',
      [terminal.staffMembershipId],
    );
    expect(membership.rows[0]).toEqual({ role: 'CASHIER', status: 'SUSPENDED', all_stores: false });
    const audit = await ownerPool.query<{ action: string; actor_ref: string }>(
      'SELECT action, actor_ref FROM audit_event WHERE resource_id = $1',
      [terminal.id],
    );
    expect(audit.rows).toEqual([
      { action: 'store-terminal.created', actor_ref: `staff-membership:${ownerA}` },
    ]);
  });

  it('refuses a non-owner creator, a suspended store and another tenant store', async () => {
    await expect(create({ creator: cashierA })).rejects.toMatchObject({
      code: 'STORE_TERMINAL_SCOPE_INVALID',
    });
    await expect(create({ storeId: storeSuspended })).rejects.toMatchObject({
      code: 'STORE_TERMINAL_STORE_INACTIVE',
    });
    await expect(create({ storeId: storeB })).rejects.toMatchObject({
      code: 'STORE_TERMINAL_STORE_INACTIVE',
    });
    await expect(create({ tenantId: tenantB, creator: ownerA })).rejects.toMatchObject({
      code: 'STORE_TERMINAL_SCOPE_INVALID',
    });
  });

  it('activates once by link, then authenticates as a store-scoped CASHIER', async () => {
    const { terminal, activationToken, activationCode } = await create();
    const first = await activate({ token: activationToken });
    expect(first.activated).toMatchObject({
      terminalId: terminal.id,
      tenantId: tenantA,
      storeId: storeA,
      tenantName: 'FID-80 tenant-a',
      storeName: 'FID-80 store-a',
    });
    // Le lien et le code sont consommés ensemble.
    expect((await activate({ token: activationToken })).activated).toBeNull();
    expect((await activate({ code: activationCode })).activated).toBeNull();

    expect(await authenticate(first.credential)).toMatchObject({
      terminalId: terminal.id,
      tenantId: tenantA,
      storeId: storeA,
    });
    expect(await authenticate(`fdt_${secret()}`)).toBeNull();

    const access = await staffAccess.findAccess(
      { provider: 'fideleo-terminal', subject: terminal.id, displayName: 'Comptoir' },
      tenantA,
    );
    expect(access).toMatchObject({
      membership: { role: 'CASHIER', status: 'ACTIVE', allStores: false },
      storeIds: [storeA],
    });
    const actions = await ownerPool.query<{ action: string; details: { method?: string } }>(
      'SELECT action, details FROM audit_event WHERE resource_id = $1 ORDER BY occurred_at',
      [terminal.id],
    );
    expect(actions.rows.map(({ action }) => action)).toEqual([
      'store-terminal.created',
      'store-terminal.activated',
    ]);
    expect(actions.rows[1]?.details.method).toBe('link');
  });

  it('activates by code and refuses an expired activation', async () => {
    const { activationCode } = await create();
    expect((await activate({ code: activationCode })).activated).not.toBeNull();

    const expired = await create();
    const late = new Date(tick + 2 * 86_400_000);
    const expiredLink = expired.activationToken;
    expect((await activate({ token: expiredLink, at: late })).activated).toBeNull();
    const listed = await repository.list({ tenantId: tenantA, storeId: storeA });
    expect(listed.find(({ id }) => id === expired.terminal.id)?.status).toBe('PENDING');
  });

  it('revokes immediately and idempotently, from the owner only', async () => {
    const { terminal, activationToken } = await create();
    const { credential } = await activate({ token: activationToken });
    expect(await authenticate(credential)).not.toBeNull();

    await expect(
      repository.revoke({
        tenantId: tenantA,
        terminalId: terminal.id,
        actorMembershipId: cashierA,
        auditId: randomUUID(),
        requestId: randomUUID(),
        now: now(),
      }),
    ).rejects.toMatchObject({ code: 'STORE_TERMINAL_SCOPE_INVALID' });

    const revoke = () =>
      repository.revoke({
        tenantId: tenantA,
        terminalId: terminal.id,
        actorMembershipId: ownerA,
        auditId: randomUUID(),
        requestId: randomUUID(),
        now: now(),
      });
    expect(await revoke()).toBe(true);
    expect(await revoke()).toBe(false);
    expect(await authenticate(credential)).toBeNull();
    const access = await staffAccess.findAccess(
      { provider: 'fideleo-terminal', subject: terminal.id, displayName: 'Comptoir' },
      tenantA,
    );
    expect(access?.membership.status).toBe('REVOKED');
    expect(access?.user.status).toBe('REVOKED');

    await expect(
      repository.revoke({
        tenantId: tenantB,
        terminalId: terminal.id,
        actorMembershipId: ownerB,
        auditId: randomUUID(),
        requestId: randomUUID(),
        now: now(),
      }),
    ).rejects.toMatchObject({ code: 'STORE_TERMINAL_NOT_FOUND' });
  });

  it('lists terminals per tenant without exposing any hash', async () => {
    await create({ storeId: storeA2, label: 'Terrasse' });
    const listedA = await repository.list({ tenantId: tenantA });
    expect(listedA.length).toBeGreaterThan(0);
    expect(listedA.every(({ tenantId }) => tenantId === tenantA)).toBe(true);
    expect(
      (await repository.list({ tenantId: tenantA, storeId: storeA2 })).map((t) => t.label),
    ).toEqual(['Terrasse']);
    expect(await repository.list({ tenantId: tenantB })).toEqual([]);
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('SELECT credential_hash FROM store_terminal'),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps terminal identities, memberships and scopes out of the runtime role', async () => {
    const { terminal } = await create();
    await expect(
      runtimePool.query(
        `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
         VALUES ($1, 'fideleo-terminal', $2, 'Faux', 'ACTIVE', now(), now())`,
        [randomUUID(), randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(`UPDATE staff_membership SET role = 'MANAGER' WHERE id = $1`, [
          terminal.staffMembershipId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `INSERT INTO staff_store_scope (id, tenant_id, staff_membership_id, store_id, created_at)
           VALUES ($1, $2, $3, $4, now())`,
          [randomUUID(), tenantA, terminal.staffMembershipId, storeA2],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
