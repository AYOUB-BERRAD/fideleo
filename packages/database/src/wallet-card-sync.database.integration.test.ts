import {
  createLedgerEntry,
  createLoyaltyAccount,
  encodeWalletCardCode,
  type ClaimedWalletCardSync,
} from '@fideleo/domain';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';
import { PostgresWalletCardDesignRepository } from './wallet-card-design';
import { PostgresWalletCardSyncRepository } from './wallet-card-sync';
import { PostgresWalletCardRepository } from './wallet-cards';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid78-sync-${randomUUID().slice(0, 8)}`;
const setupTime = new Date('2026-12-01T09:00:00.000Z');
const hash = (code: string) => createHash('sha256').update(code, 'utf8').digest('hex');
const stateHash = (seed: string) => createHash('sha256').update(seed).digest('hex');

describe('PostgreSQL Wallet card sync (FID-78)', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
  const workerPool = new Pool({ connectionString: workerUrl, max: 2 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const cards = new PostgresWalletCardRepository(runtimePool);
  const sync = new PostgresWalletCardSyncRepository(workerPool, runtimePool);
  const ledger = new PostgresLoyaltyLedgerRepository(runtimePool);
  const tenantId = randomUUID();
  const programId = randomUUID();
  const versionId = randomUUID();
  const customerX = randomUUID();
  const customerY = randomUUID();
  const membershipX = randomUUID();
  const membershipY = randomUUID();
  let accountX = '';
  // Les déclencheurs datent la mise en file avec l'horloge PostgreSQL : on part de l'heure réelle.
  let tick = Date.now();
  const now = () => new Date((tick += 1000));
  const owner = `${testPrefix}-worker`;

  async function issue(customerId: string, membershipId: string): Promise<string> {
    const id = randomUUID();
    await cards.issue({
      id,
      customerId,
      membershipId,
      codeHash: hash(encodeWalletCardCode(randomBytes(16))),
      issuedAt: now(),
    });
    return id;
  }

  function register(
    customerId: string,
    walletCardId: string,
    provider = 'GOOGLE_WALLET',
    startSynced = false,
  ) {
    return withCustomerTransaction(runtimePool, customerId, (client) =>
      client.query('SELECT fideleo_register_wallet_card_sync($1, $2, $3, $4)', [
        walletCardId,
        provider,
        now(),
        startSynced,
      ]),
    );
  }

  async function claimFor(walletCardId: string): Promise<ClaimedWalletCardSync | undefined> {
    const claims = await sync.claimDue({ owner, now: now(), leaseMs: 60_000, limit: 100 });
    // Les autres cartes réservées par ce passage sont rendues aussitôt.
    for (const other of claims.filter((claim) => claim.walletCardId !== walletCardId))
      await sync.complete({
        claim: other,
        owner,
        now: now(),
        completion: { outcome: 'SYNCED', stateHash: stateHash('other') },
      });
    return claims.find((claim) => claim.walletCardId === walletCardId);
  }

  async function syncRow(walletCardId: string) {
    const result = await ownerPool.query<{
      status: string;
      dirty_version: string;
      synced_version: string;
      attempt_count: number;
      due: boolean;
      last_error_code: string | null;
    }>(
      `SELECT status, dirty_version::text, synced_version::text, attempt_count,
              due_at IS NOT NULL AS due, last_error_code
       FROM wallet_card_sync WHERE wallet_card_id = $1`,
      [walletCardId],
    );
    return result.rows[0];
  }

  async function credit(quantity: bigint): Promise<void> {
    await ledger.transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId: accountX,
          entryKind: 'CREDIT',
          quantity,
          sourceKey: `${testPrefix}:${randomUUID()}`,
          occurredAt: new Date(tick),
          recordedAt: now(),
        }),
      ),
    );
  }

  beforeAll(async () => {
    await ownerPool.query(
      `INSERT INTO tenant (
         id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       ) VALUES ($1, 'Café Sync', $2, 'ACTIVE', 'fr-FR', $3, $4, $4, NULL)`,
      [tenantId, `${testPrefix}-tenant`, { primaryColor: '#00838F' }, setupTime],
    );
    for (const [id, membershipId] of [
      [customerX, membershipX],
      [customerY, membershipY],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [id, `${testPrefix}-${id}`, `${id}@example.test`, setupTime],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [membershipId, tenantId, id, setupTime],
      );
    }
    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, 'Points café', 'ACTIVE', $3, $3)`,
      [programId, tenantId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, 'POINTS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
      [versionId, tenantId, programId, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_POINTS', units: 1 }, setupTime],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        tenantId,
        programId,
        versionId,
        setupTime,
      ]),
    );
    for (const [name, cost] of [
      ['Café offert', 10],
      ['Petit-déjeuner', 50],
    ] as const) {
      const rewardId = randomUUID();
      const rewardVersionId = randomUUID();
      await ownerPool.query(
        `INSERT INTO reward(id,tenant_id,program_id,name,status,revision,created_at,updated_at,archived_at)
         VALUES($1,$2,$3,$4,'ACTIVE',1,$5,$5,NULL)`,
        [rewardId, tenantId, programId, name, setupTime],
      );
      await ownerPool.query(
        `INSERT INTO reward_version(id,tenant_id,reward_id,version,unit,status,description,cost_units,
          conditions,revision,valid_from,valid_to,created_at,updated_at,published_at,retired_at)
         VALUES($1,$2,$3,1,'POINTS','DRAFT',$4,$5,$6,1,$7,NULL,$7,$7,NULL,NULL)`,
        [rewardVersionId, tenantId, rewardId, name, cost, { kind: 'ALWAYS' }, setupTime],
      );
      await ownerPool.query(
        `UPDATE reward_version SET status='PUBLISHED',published_at=$2,updated_at=$2 WHERE id=$1`,
        [rewardVersionId, setupTime],
      );
    }
    const account = await ledger.transaction(tenantId, (transaction) =>
      transaction.ensureAccount({
        candidate: createLoyaltyAccount({
          id: randomUUID(),
          tenantId,
          membershipId: membershipX,
          programId,
          unit: 'POINTS',
          now: now(),
        }),
      }),
    );
    accountX = account.id;
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), workerPool.end(), ownerPool.end()]);
  });

  it('registers only cards owned by the current Customer, idempotently', async () => {
    const card = await issue(customerX, membershipX);
    await expect(register(customerY, card)).rejects.toMatchObject({ code: '42501' });
    await expect(register(customerX, card, 'SAMSUNG_WALLET')).rejects.toMatchObject({
      code: '42501',
    });
    await register(customerX, card);
    await register(customerX, card);
    expect(await syncRow(card)).toMatchObject({ status: 'ACTIVE', dirty_version: '1', due: true });
  });

  it('reads the card state, then marks it dirty again on each ledger change', async () => {
    const card = await issue(customerX, membershipX);
    await register(customerX, card);
    const claim = await claimFor(card);
    expect(claim).toMatchObject({ provider: 'GOOGLE_WALLET', tenantId, attemptCount: 0 });
    if (!claim) throw new Error('expected claim');

    // Bail exclusif : un second passage ne reprend pas la carte.
    await expect(claimFor(card)).resolves.toBeUndefined();

    expect(await sync.loadSource(claim, now())).toEqual({
      tenantId,
      walletCardId: card,
      membershipStatus: 'ACTIVE',
      cardRevoked: false,
      merchantName: 'Café Sync',
      programName: 'Points café',
      mode: 'POINTS',
      availableUnits: 0n,
      nextReward: { name: 'Café offert', costUnits: 10n },
      holderDisplayName: null,
      brandColor: '#00838F',
      logoUrl: null,
      designVersion: 0,
      cardCode: null,
      withdrawalCode: expect.stringMatching(/^[0-9]{4}$/u),
      storeLocations: [],
      googleReviewUrl: null,
    });
    await sync.complete({
      claim,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('zero') },
    });
    expect(await syncRow(card)).toMatchObject({ synced_version: '1', due: false });

    await credit(15n);
    expect(await syncRow(card)).toMatchObject({ dirty_version: '2', due: true });
    const next = await claimFor(card);
    if (!next) throw new Error('expected second claim');
    expect(next).toMatchObject({ dirtyVersion: 2n, syncedStateHash: stateHash('zero') });
    await expect(sync.loadSource(next, now())).resolves.toMatchObject({
      availableUnits: 15n,
      nextReward: { name: 'Café offert', costUnits: 10n },
    });
    await sync.complete({
      claim: next,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('fifteen') },
    });

    await credit(40n);
    const third = await claimFor(card);
    if (!third) throw new Error('expected third claim');
    await expect(sync.loadSource(third, now())).resolves.toMatchObject({
      availableUnits: 55n,
      nextReward: { name: 'Petit-déjeuner', costUnits: 50n },
    });
    // Un changement pendant le traitement garde la carte due.
    await credit(1n);
    await sync.complete({
      claim: third,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('fifty-five') },
    });
    expect(await syncRow(card)).toMatchObject({
      synced_version: '3',
      dirty_version: '4',
      due: true,
    });
  });

  it('starts synchronized when the save link already carries the displayed state', async () => {
    const card = await issue(customerX, membershipX);
    await register(customerX, card, 'GOOGLE_WALLET', true);
    expect(await syncRow(card)).toMatchObject({
      dirty_version: '1',
      synced_version: '1',
      due: false,
    });
    await expect(claimFor(card)).resolves.toBeUndefined();
    await credit(1n);
    const claim = await claimFor(card);
    // Sans empreinte, le premier changement est toujours envoyé.
    expect(claim).toMatchObject({ dirtyVersion: 2n, syncedStateHash: null });
    if (!claim) throw new Error('expected claim');
    await sync.complete({
      claim,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('after-credit') },
    });
  });

  it('stores the design per business and resyncs every card when it changes (FID-114)', async () => {
    const designs = new PostgresWalletCardDesignRepository(runtimePool);
    const staffId = randomUUID();
    const membershipId = randomUUID();
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, 'Design', 'ACTIVE', $3, $3)`,
      [staffId, `${testPrefix}-designer`, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at)
       VALUES ($1, $2, $3, 'OWNER', 'ACTIVE', true, $4, $4)`,
      [membershipId, tenantId, staffId, setupTime],
    );
    const card = await issue(customerX, membershipX);
    await register(customerX, card, 'GOOGLE_WALLET', true);
    await expect(designs.find(tenantId)).resolves.toMatchObject({
      merchantName: 'Café Sync',
      version: 0,
      design: { cardColor: '#00838F' },
      logoPng: null,
    });
    await expect(designs.find(randomUUID())).resolves.toBeNull();

    const design = {
      cardColor: '#3B2116',
      stampColor: '#F4C98B',
      font: 'ELEGANT',
      pattern: 'ZELLIGE',
      stampIcon: 'TASSE',
    } as const;
    const logoPng = Buffer.from([1, 2, 3]);
    const input = { tenantId, design, staffMembershipId: membershipId };
    await expect(designs.save({ ...input, logoPng, now: now() })).resolves.toMatchObject({
      version: 1,
      design,
      logoPng,
    });
    expect(await syncRow(card)).toMatchObject({ dirty_version: '2', due: true });
    const claim = await claimFor(card);
    if (!claim) throw new Error('expected claim');
    await expect(sync.loadSource(claim, now())).resolves.toMatchObject({
      brandColor: '#3B2116',
      designVersion: 1,
    });
    await sync.complete({
      claim,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('design') },
    });
    // Sans logo dans la demande, le logo reste ; null le retire.
    await expect(designs.save({ ...input, logoPng: undefined, now: now() })).resolves.toMatchObject(
      { version: 2, logoPng },
    );
    await expect(designs.save({ ...input, logoPng: null, now: now() })).resolves.toMatchObject({
      version: 3,
      logoPng: null,
    });
    // Un autre commerce ne lit rien.
    await withTenantTransaction(runtimePool, randomUUID(), async (client) => {
      expect((await client.query('SELECT 1 FROM wallet_card_design')).rows).toEqual([]);
    });
    await ownerPool.query('DELETE FROM wallet_card_design WHERE tenant_id = $1', [tenantId]);
  });

  it('carries the active stores located in the directory and resyncs when they change (FID-84)', async () => {
    const card = await issue(customerX, membershipX);
    await register(customerX, card);
    const first = await claimFor(card);
    if (!first) throw new Error('expected claim');
    await sync.complete({
      claim: first,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('no-location') },
    });
    const hours = {
      monday: [],
      tuesday: [],
      wednesday: [],
      thursday: [],
      friday: [],
      saturday: [],
      sunday: [],
    };
    const located = randomUUID();
    const unlocated = randomUUID();
    for (const [id, code] of [
      [located, 'sync-located'],
      [unlocated, 'sync-unlocated'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO store (id, tenant_id, name, code, timezone, status, hours, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'Africa/Casablanca', 'ACTIVE', $5, $6, $6)`,
        [id, tenantId, `Sync ${code}`, code, hours, setupTime],
      );
    for (const [id, latitude, longitude] of [
      [located, 31.5085, -9.7595],
      [unlocated, null, null],
    ] as const)
      await ownerPool.query(
        `INSERT INTO directory_store_publication (store_id, tenant_id, published, version, category,
           city, address, benefits, latitude, longitude, visibility, updated_at)
         VALUES ($1, $2, false, 1, 'FOOD', 'Essaouira', 'Médina', 'Café offert', $3, $4, 'ALWAYS', $5)`,
        [id, tenantId, latitude, longitude, setupTime],
      );
    expect(await syncRow(card)).toMatchObject({ dirty_version: '2', due: true });
    const located1 = await claimFor(card);
    if (!located1) throw new Error('expected located claim');
    await expect(sync.loadSource(located1, now())).resolves.toMatchObject({
      storeLocations: [{ latitude: 31.5085, longitude: -9.7595 }],
    });
    await sync.complete({
      claim: located1,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('located') },
    });

    // Un magasin suspendu disparaît de la carte, qui repart en synchronisation.
    await ownerPool.query(
      `UPDATE store SET status = 'SUSPENDED', suspended_at = $2 WHERE id = $1`,
      [located, new Date()],
    );
    expect(await syncRow(card)).toMatchObject({ dirty_version: '3', due: true });
    const suspended = await claimFor(card);
    if (!suspended) throw new Error('expected suspended claim');
    await expect(sync.loadSource(suspended, now())).resolves.toMatchObject({ storeLocations: [] });
    await sync.complete({
      claim: suspended,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('suspended') },
    });

    // Lecture limitée au Tenant courant ; le worker n'y a pas accès.
    await withTenantTransaction(runtimePool, randomUUID(), async (client) => {
      const other = await client.query('SELECT * FROM fideleo_wallet_card_store_locations($1)', [
        tenantId,
      ]);
      expect(other.rows).toEqual([]);
    });
    await expect(
      workerPool.query('SELECT * FROM fideleo_wallet_card_store_locations($1)', [tenantId]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('offers the Google review link of the last visited store, after a visit only (FID-86)', async () => {
    // Membership dédiée : la visite crédite des points que les autres tests n'attendent pas.
    const customerZ = randomUUID();
    const membershipZ = randomUUID();
    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
      [customerZ, `${testPrefix}-${customerZ}`, `${customerZ}@example.test`, setupTime],
    );
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
      [membershipZ, tenantId, customerZ, setupTime],
    );
    const card = await issue(customerZ, membershipZ);
    await register(customerZ, card);
    const reviewStore = randomUUID();
    const reviewUrl = 'https://g.page/r/CsyncReview/review';
    await ownerPool.query(
      `INSERT INTO store (id, tenant_id, name, code, timezone, status, hours, google_review_url,
         created_at, updated_at)
       VALUES ($1, $2, 'Sync avis', 'sync-review', 'Africa/Casablanca', 'ACTIVE', $3, $4, $5, $5)`,
      [
        reviewStore,
        tenantId,
        {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
        reviewUrl,
        setupTime,
      ],
    );
    // Aucune visite : la carte ne sollicite pas d'avis.
    const before = await claimFor(card);
    if (!before) throw new Error('expected claim before visit');
    await expect(sync.loadSource(before, now())).resolves.toMatchObject({ googleReviewUrl: null });
    await sync.complete({
      claim: before,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('review-before') },
    });

    // Une visite acceptée (même chemin que la caisse) : le lien du magasin visité apparaît.
    await new PostgresActivityCommandGateway(runtimePool).record({
      tenantId,
      idempotencyKey: `${testPrefix}:review-visit`,
      requestId: randomUUID(),
      actorRef: `${testPrefix}:staff`,
      membershipId: membershipZ,
      storeId: reviewStore,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${testPrefix}:review-visit`,
      // Horloge réelle : une Activity ne peut pas être reçue avant d'avoir eu lieu.
      occurredAt: new Date(Date.now() - 1000),
      observedMinor: null,
      currency: null,
    });
    const visited = await claimFor(card);
    if (!visited) throw new Error('expected claim after visit');
    await expect(sync.loadSource(visited, now())).resolves.toMatchObject({
      googleReviewUrl: reviewUrl,
    });
    await sync.complete({
      claim: visited,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('review-visited') },
    });

    // Le commerçant retire le lien : les cartes du commerce repartent en synchronisation.
    const dirty = (await syncRow(card))!.dirty_version;
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('UPDATE store SET google_review_url = NULL WHERE id = $1', [reviewStore]),
    );
    expect(await syncRow(card)).toMatchObject({
      dirty_version: String(BigInt(dirty) + 1n),
      due: true,
    });
    const removed = await claimFor(card);
    if (!removed) throw new Error('expected claim after removal');
    await expect(sync.loadSource(removed, now())).resolves.toMatchObject({
      googleReviewUrl: null,
    });
    await sync.complete({
      claim: removed,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('review-removed') },
    });

    // Seuls les liens https sont stockés.
    await expect(
      withTenantTransaction(runtimePool, tenantId, (client) =>
        client.query('UPDATE store SET google_review_url = $2 WHERE id = $1', [
          reviewStore,
          'http://g.page/r/insecure',
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'store_google_review_url_check' });
  });

  it('backs off on retry, stops on failure and restarts on the next change', async () => {
    const card = await issue(customerX, membershipX);
    await register(customerX, card);
    const claim = await claimFor(card);
    if (!claim) throw new Error('expected claim');
    await sync.complete({
      claim,
      owner: `${owner}-other`,
      now: now(),
      completion: { outcome: 'FAILED', code: 'STALE_OWNER' },
    });
    expect(await syncRow(card)).toMatchObject({ status: 'ACTIVE', attempt_count: 0 });

    await sync.complete({
      claim,
      owner,
      now: now(),
      completion: {
        outcome: 'RETRY',
        code: 'WALLET_PROVIDER_THROTTLED',
        retryAt: new Date(tick + 3_600_000),
      },
    });
    expect(await syncRow(card)).toMatchObject({
      attempt_count: 1,
      last_error_code: 'WALLET_PROVIDER_THROTTLED',
    });
    await expect(claimFor(card)).resolves.toBeUndefined();

    tick += 3_600_000;
    const retried = await claimFor(card);
    if (!retried) throw new Error('expected retried claim');
    expect(retried.attemptCount).toBe(1);
    await sync.complete({
      claim: retried,
      owner,
      now: now(),
      completion: { outcome: 'FAILED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' },
    });
    expect(await syncRow(card)).toMatchObject({ status: 'FAILED', due: false });

    await ownerPool.query(
      `UPDATE membership SET status = 'SUSPENDED', suspended_at = $2, updated_at = $2
       WHERE id = $1`,
      [membershipX, now()],
    );
    expect(await syncRow(card)).toMatchObject({ status: 'ACTIVE', attempt_count: 0, due: true });
    const restarted = await claimFor(card);
    if (!restarted) throw new Error('expected restarted claim');
    await expect(sync.loadSource(restarted, now())).resolves.toMatchObject({
      membershipStatus: 'SUSPENDED',
      cardRevoked: false,
    });
  });

  it('keeps a change made during a failing call active and due', async () => {
    const card = await issue(customerY, membershipY);
    await register(customerY, card);
    const claim = await claimFor(card);
    if (!claim) throw new Error('expected claim');
    await ownerPool.query(
      'UPDATE wallet_card SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL',
      [card, now()],
    );
    await sync.complete({
      claim,
      owner,
      now: now(),
      completion: { outcome: 'FAILED', code: 'WALLET_PROVIDER_REJECTED' },
    });
    expect(await syncRow(card)).toMatchObject({
      status: 'ACTIVE',
      dirty_version: '2',
      synced_version: '0',
      attempt_count: 0,
      due: true,
      last_error_code: 'WALLET_PROVIDER_REJECTED',
    });
    const next = await claimFor(card);
    if (!next) throw new Error('expected claim for the newer version');
    expect(next.dirtyVersion).toBe(2n);
    await expect(sync.loadSource(next, now())).resolves.toMatchObject({ cardRevoked: true });
    await sync.complete({
      claim: next,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('revoked') },
    });
  });

  it('marks the replaced card dirty when the code rotates', async () => {
    const first = await issue(customerY, membershipY);
    await register(customerY, first);
    const claim = await claimFor(first);
    if (!claim) throw new Error('expected claim');
    await sync.complete({
      claim,
      owner,
      now: now(),
      completion: { outcome: 'SYNCED', stateHash: stateHash('first') },
    });
    await issue(customerY, membershipY);
    expect(await syncRow(first)).toMatchObject({ dirty_version: '2', due: true });
    const rotated = await claimFor(first);
    if (!rotated) throw new Error('expected rotated claim');
    await expect(sync.loadSource(rotated, now())).resolves.toMatchObject({
      cardRevoked: true,
      availableUnits: 0n,
    });
  });

  it('keeps the queue private to the worker and the tenant', async () => {
    await expect(
      runtimePool.query('SELECT * FROM fideleo_claim_wallet_card_syncs($1, now(), 60000, 1)', [
        owner,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(workerPool.query('SELECT 1 FROM wallet_card_sync LIMIT 1')).rejects.toMatchObject({
      code: '42501',
    });
    expect((await runtimePool.query('SELECT 1 FROM wallet_card_sync')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, randomUUID(), async (client) => {
      expect((await client.query('SELECT 1 FROM wallet_card_sync')).rows).toEqual([]);
    });
  });
});
