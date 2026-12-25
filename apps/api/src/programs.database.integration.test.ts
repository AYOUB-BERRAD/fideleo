import { randomUUID } from 'node:crypto';
import {
  CreateLoyaltyProgram,
  CreateProgramDraft,
  GetProgramVersion,
  ListProgramVersions,
  PreviewProgramDraft,
  PublishProgramDraft,
  ReplaceProgramRules,
  UpdateProgramDraft,
} from '@fideleo/application';
import { ProgramError } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PostgresProgramRepository,
  withCustomerTenantTransaction,
  withTenantTransaction,
} from '@fideleo/database';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid28-db-${randomUUID().slice(0, 8)}`;

describe('PostgreSQL versioned loyalty programs', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresProgramRepository(runtimePool);
  const concurrentRepository = new PostgresProgramRepository(concurrencyPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantCreationRace = randomUUID();
  const customerX = randomUUID();
  let tick = Date.parse('2026-09-16T10:00:00.000Z');
  let programA = '';
  let programB = '';
  let pointsVersion = '';
  let visitsVersion = '';

  const dependencies = (selectedRepository = repository) => ({
    repository: selectedRepository,
    newId: randomUUID,
    now: () => new Date(++tick),
  });

  beforeAll(async () => {
    const createdAt = new Date('2026-09-16T09:00:00.000Z');
    for (const [id, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
      [tenantCreationRace, 'creation-race'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [
          id,
          `FID-28 tenant ${suffix}`,
          `${testPrefix}-${suffix}`,
          { primaryColor: '#123ABC' },
          createdAt,
        ],
      );
    }
    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
      [customerX, `${testPrefix}-customer`, `${testPrefix}@example.test`, createdAt],
    );
    const create = new CreateLoyaltyProgram(dependencies());
    programA = (await create.execute({ tenantId: tenantA, name: 'Programme A' })).id;
    programB = (await create.execute({ tenantId: tenantB, name: 'Programme B' })).id;
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('guarantees the first active V1 program under 12 concurrent creations', async () => {
    const create = new CreateLoyaltyProgram(dependencies(concurrentRepository));
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        create.execute({ tenantId: tenantCreationRace, name: `Concurrent ${index}` }),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toHaveLength(11);
    expect(
      rejected.every(
        ({ reason }) => reason instanceof ProgramError && reason.code === 'PROGRAM_ALREADY_EXISTS',
      ),
    ).toBe(true);
    const rows = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM loyalty_program
       WHERE tenant_id = $1 AND status = 'ACTIVE'`,
      [tenantCreationRace],
    );
    expect(rows.rows[0]?.count).toBe('1');
  });

  it('creates and edits a POINTS DRAFT, then previews deterministically without side effects', async () => {
    const createDraft = new CreateProgramDraft(dependencies());
    const replaceRules = new ReplaceProgramRules(dependencies());
    const updateDraft = new UpdateProgramDraft(dependencies());
    const preview = new PreviewProgramDraft(dependencies());
    const draft = await createDraft.execute({
      tenantId: tenantA,
      programId: programA,
      mode: 'POINTS',
      timezone: 'Africa/Nouakchott',
      effectiveFrom: new Date('2026-09-01T00:00:00Z'),
    });
    pointsVersion = draft.version.id;
    await updateDraft.execute({
      tenantId: tenantA,
      programId: programA,
      versionId: pointsVersion,
      timezone: 'Europe/Paris',
    });
    const configured = await replaceRules.execute({
      tenantId: tenantA,
      programId: programA,
      versionId: pointsVersion,
      rules: [
        {
          priority: 20,
          trigger: 'QUALIFYING_ACTIVITY',
          config: { type: 'FIXED_POINTS', units: 2 },
        },
        {
          priority: 10,
          trigger: 'QUALIFYING_ACTIVITY',
          config: { type: 'FIXED_POINTS', units: 3 },
        },
      ],
    });
    const before = await ownerPool.query<{
      versions: string;
      rules: string;
      accounts: string;
      entries: string;
    }>(
      `SELECT
         (SELECT count(*) FROM program_version WHERE tenant_id = $1)::text AS versions,
         (SELECT count(*) FROM earning_rule WHERE tenant_id = $1)::text AS rules,
         (SELECT count(*) FROM loyalty_account WHERE tenant_id = $1)::text AS accounts,
         (SELECT count(*) FROM ledger_entry WHERE tenant_id = $1)::text AS entries`,
      [tenantA],
    );
    const first = await preview.execute(tenantA, programA, pointsVersion);
    const second = await preview.execute(tenantA, programA, pointsVersion);
    const after = await ownerPool.query<{
      versions: string;
      rules: string;
      accounts: string;
      entries: string;
    }>(
      `SELECT
         (SELECT count(*) FROM program_version WHERE tenant_id = $1)::text AS versions,
         (SELECT count(*) FROM earning_rule WHERE tenant_id = $1)::text AS rules,
         (SELECT count(*) FROM loyalty_account WHERE tenant_id = $1)::text AS accounts,
         (SELECT count(*) FROM ledger_entry WHERE tenant_id = $1)::text AS entries`,
      [tenantA],
    );
    expect(first).toEqual(second);
    expect(first).toMatchObject({ mode: 'POINTS', units: 5 });
    expect(first.explanations.map(({ priority }) => priority)).toEqual([10, 20]);
    expect(after.rows).toEqual(before.rows);
    expect(configured.rules).toHaveLength(2);
    const operationalTables = await ownerPool.query<{ name: string; relation: string | null }>(
      `SELECT name, to_regclass('public.' || name)::text AS relation
       FROM unnest(ARRAY['activity', 'point_lot', 'ledger_allocation']) AS names(name)`,
    );
    expect(operationalTables.rows).toEqual([
      { name: 'activity', relation: 'activity' },
      { name: 'point_lot', relation: 'point_lot' },
      { name: 'ledger_allocation', relation: 'ledger_allocation' },
    ]);
  });

  it('rejects invalid and mode-incompatible rules', async () => {
    const replaceRules = new ReplaceProgramRules(dependencies());
    await expect(
      replaceRules.execute({
        tenantId: tenantA,
        programId: programA,
        versionId: pointsVersion,
        rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
      }),
    ).rejects.toMatchObject({ code: 'PROGRAM_RULE_INCOMPATIBLE' });
    await expect(
      ownerPool.query(
        `INSERT INTO earning_rule (
           id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
         ) VALUES ($1, $2, $3, 30, 'QUALIFYING_ACTIVITY', $4, now(), now())`,
        [randomUUID(), tenantA, pointsVersion, { type: 'FIXED_POINTS', units: 1.5 }],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('allows bounded DRAFT expiration and rejects invalid values or incompatible mode', async () => {
    await withTenantTransaction(runtimePool, tenantA, (client) =>
      client.query('UPDATE program_version SET expires_after_days = 30 WHERE id = $1', [
        pointsVersion,
      ]),
    );
    expect(
      (await new GetProgramVersion(dependencies()).execute(tenantA, programA, pointsVersion))
        .version.expiresAfterDays,
    ).toBe(30);
    for (const invalid of [0, -1, 36_501]) {
      await expect(
        withTenantTransaction(runtimePool, tenantA, (client) =>
          client.query('UPDATE program_version SET expires_after_days = $2 WHERE id = $1', [
            pointsVersion,
            invalid,
          ]),
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query("UPDATE program_version SET mode = 'VISITS' WHERE id = $1", [pointsVersion]),
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await withTenantTransaction(runtimePool, tenantA, (client) =>
      client.query('UPDATE program_version SET expires_after_days = NULL WHERE id = $1', [
        pointsVersion,
      ]),
    );
    const snapshot = await new GetProgramVersion(dependencies()).execute(
      tenantA,
      programA,
      pointsVersion,
    );
    expect(snapshot.version).toMatchObject({ mode: 'POINTS', expiresAfterDays: null });
  });

  it('denies direct runtime publication before using the canonical publication path', async () => {
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `UPDATE program_version
           SET status = 'PUBLISHED', published_at = now(), updated_at = now()
           WHERE id = $1`,
          [pointsVersion],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const snapshot = await new GetProgramVersion(dependencies()).execute(
      tenantA,
      programA,
      pointsVersion,
    );
    expect(snapshot.version.status).toBe('DRAFT');
  });

  it('publishes the first version, publishes VISITS second, and preserves the old snapshot', async () => {
    const publish = new PublishProgramDraft(dependencies());
    const firstBefore = await new GetProgramVersion(dependencies()).execute(
      tenantA,
      programA,
      pointsVersion,
    );
    const firstPublished = await publish.execute({
      tenantId: tenantA,
      programId: programA,
      versionId: pointsVersion,
      expectedPublishedVersion: 0,
    });
    expect(firstPublished.version.status).toBe('PUBLISHED');
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `UPDATE program_version
           SET status = 'RETIRED', retired_at = now(), updated_at = now()
           WHERE id = $1`,
          [pointsVersion],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(
      (await new GetProgramVersion(dependencies()).execute(tenantA, programA, pointsVersion))
        .version.status,
    ).toBe('PUBLISHED');

    const createDraft = new CreateProgramDraft(dependencies());
    const replaceRules = new ReplaceProgramRules(dependencies());
    const visits = await createDraft.execute({
      tenantId: tenantA,
      programId: programA,
      mode: 'VISITS',
      timezone: 'Africa/Nouakchott',
      effectiveFrom: new Date('2026-09-01T00:00:00Z'),
    });
    visitsVersion = visits.version.id;
    await replaceRules.execute({
      tenantId: tenantA,
      programId: programA,
      versionId: visitsVersion,
      rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
    });
    const visitPreview = await new PreviewProgramDraft(dependencies()).execute(
      tenantA,
      programA,
      visitsVersion,
    );
    expect(visitPreview).toMatchObject({ mode: 'VISITS', units: 1 });
    const secondPublished = await publish.execute({
      tenantId: tenantA,
      programId: programA,
      versionId: visitsVersion,
      expectedPublishedVersion: 1,
    });
    expect(secondPublished.version.status).toBe('PUBLISHED');

    const firstAfter = await new GetProgramVersion(dependencies()).execute(
      tenantA,
      programA,
      pointsVersion,
    );
    expect(firstAfter.version.status).toBe('RETIRED');
    expect(firstAfter.version).toMatchObject({
      id: firstBefore.version.id,
      tenantId: firstBefore.version.tenantId,
      programId: firstBefore.version.programId,
      version: firstBefore.version.version,
      mode: firstBefore.version.mode,
      timezone: firstBefore.version.timezone,
      effectiveFrom: firstBefore.version.effectiveFrom,
      expiresAfterDays: firstBefore.version.expiresAfterDays,
      createdAt: firstBefore.version.createdAt,
      status: 'RETIRED',
    });
    expect(firstAfter.rules).toEqual(firstBefore.rules);
  });

  it('enforces PUBLISHED/RETIRED version and rule immutability in PostgreSQL for runtime', async () => {
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE program_version SET expires_after_days = 30 WHERE id = $1', [
          pointsVersion,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE program_version SET expires_after_days = 30 WHERE id = $1', [
          visitsVersion,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query("UPDATE program_version SET timezone = 'UTC' WHERE id = $1", [pointsVersion]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query("UPDATE program_version SET timezone = 'UTC' WHERE id = $1", [visitsVersion]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `UPDATE earning_rule SET config = '{"type":"FIXED_VISIT"}'::jsonb
           WHERE program_version_id = $1`,
          [visitsVersion],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `UPDATE earning_rule SET config = '{"type":"FIXED_POINTS","units":9}'::jsonb
           WHERE program_version_id = $1`,
          [pointsVersion],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM earning_rule WHERE program_version_id = $1', [pointsVersion]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM earning_rule WHERE program_version_id = $1', [visitsVersion]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM program_version WHERE id = $1', [pointsVersion]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM program_version WHERE id = $1', [visitsVersion]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(runtimePool.query('TRUNCATE loyalty_program')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(runtimePool.query('TRUNCATE program_version')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(runtimePool.query('TRUNCATE earning_rule')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('rejects stale If-Match without mutation', async () => {
    const versionsBefore = await new ListProgramVersions(dependencies()).execute(tenantA, programA);
    const draft = await new CreateProgramDraft(dependencies()).execute({
      tenantId: tenantA,
      programId: programA,
      mode: 'VISITS',
      timezone: 'UTC',
      effectiveFrom: new Date('2026-09-01T00:00:00Z'),
    });
    await new ReplaceProgramRules(dependencies()).execute({
      tenantId: tenantA,
      programId: programA,
      versionId: draft.version.id,
      rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
    });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('SELECT fideleo_publish_program_version($1, $2, $3, 1, now())', [
          tenantA,
          programA,
          draft.version.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: 'P2801' });
    await expect(
      new PublishProgramDraft(dependencies()).execute({
        tenantId: tenantA,
        programId: programA,
        versionId: draft.version.id,
        expectedPublishedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'PROGRAM_VERSION_PRECONDITION_FAILED' });
    const versionsAfter = await new ListProgramVersions(dependencies()).execute(tenantA, programA);
    expect(versionsAfter.find(({ version }) => version.id === visitsVersion)?.version.status).toBe(
      'PUBLISHED',
    );
    expect(
      versionsAfter.find(({ version }) => version.id === draft.version.id)?.version.status,
    ).toBe('DRAFT');
    expect(versionsAfter.length).toBe(versionsBefore.length + 1);
  });

  it('never replaces the current rules by a version that starts later (FID-99)', async () => {
    const draft = await new CreateProgramDraft(dependencies()).execute({
      tenantId: tenantA,
      programId: programA,
      mode: 'VISITS',
      timezone: 'UTC',
      effectiveFrom: new Date('2026-12-01T00:00:00Z'),
    });
    await new ReplaceProgramRules(dependencies()).execute({
      tenantId: tenantA,
      programId: programA,
      versionId: draft.version.id,
      rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
    });
    await expect(
      new PublishProgramDraft(dependencies()).execute({
        tenantId: tenantA,
        programId: programA,
        versionId: draft.version.id,
        expectedPublishedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'PROGRAM_INVALID' });
    const versions = await new ListProgramVersions(dependencies()).execute(tenantA, programA);
    expect(versions.find(({ version }) => version.id === visitsVersion)?.version.status).toBe(
      'PUBLISHED',
    );
  });

  it('allows exactly one of 12 simultaneous publications with the same precondition', async () => {
    const createDraft = new CreateProgramDraft(dependencies(concurrentRepository));
    const replaceRules = new ReplaceProgramRules(dependencies(concurrentRepository));
    const drafts = [];
    for (let index = 0; index < 12; index += 1) {
      const draft = await createDraft.execute({
        tenantId: tenantA,
        programId: programA,
        mode: 'POINTS',
        timezone: 'UTC',
        effectiveFrom: new Date(`2026-08-${String(index + 1).padStart(2, '0')}T00:00:00Z`),
      });
      await replaceRules.execute({
        tenantId: tenantA,
        programId: programA,
        versionId: draft.version.id,
        rules: [
          {
            priority: 1,
            trigger: 'QUALIFYING_ACTIVITY',
            config: { type: 'FIXED_POINTS', units: 1 },
          },
        ],
      });
      drafts.push(draft);
    }

    const results = await Promise.allSettled(
      drafts.map((draft) =>
        new PublishProgramDraft(dependencies(concurrentRepository)).execute({
          tenantId: tenantA,
          programId: programA,
          versionId: draft.version.id,
          expectedPublishedVersion: 2,
        }),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected).toHaveLength(11);
    expect(
      rejected.every(
        ({ reason }) =>
          reason instanceof ProgramError && reason.code === 'PROGRAM_VERSION_PRECONDITION_FAILED',
      ),
    ).toBe(true);
    const published = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM program_version
       WHERE tenant_id = $1 AND program_id = $2 AND status = 'PUBLISHED'`,
      [tenantA, programA],
    );
    expect(published.rows[0]?.count).toBe('1');
    const historicalRules = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM earning_rule
       WHERE tenant_id = $1 AND program_version_id IN ($2, $3)`,
      [tenantA, pointsVersion, visitsVersion],
    );
    expect(historicalRules.rows[0]?.count).toBe('3');
    expect(await new ListProgramVersions(dependencies()).execute(tenantB, programB)).toEqual([]);
  });

  it('enforces Business-only tenant RLS, rollback isolation, and composite FKs', async () => {
    expect((await runtimePool.query('SELECT id FROM loyalty_program')).rows).toEqual([]);
    expect((await runtimePool.query('SELECT id FROM program_version')).rows).toEqual([]);
    expect((await runtimePool.query('SELECT id FROM earning_rule')).rows).toEqual([]);
    await expect(
      runtimePool.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, now())', [
        tenantA,
        programA,
        pointsVersion,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantB, (client) =>
        client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, now())', [
          tenantA,
          programA,
          pointsVersion,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const rows = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM loyalty_program',
      );
      expect(rows.rows).toEqual([{ tenant_id: tenantA }]);
    });
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      const rows = await client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM loyalty_program',
      );
      expect(rows.rows).toEqual([{ tenant_id: tenantB }]);
    });
    await expect(
      withCustomerTenantTransaction(runtimePool, customerX, tenantA, (client) =>
        client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, now())', [
          tenantA,
          programA,
          pointsVersion,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await withCustomerTenantTransaction(runtimePool, customerX, tenantA, async (client) => {
      expect((await client.query('SELECT id FROM loyalty_program')).rows).toEqual([]);
      expect((await client.query('SELECT id FROM program_version')).rows).toEqual([]);
      expect((await client.query('SELECT id FROM earning_rule')).rows).toEqual([]);
      await expect(
        client.query(
          `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
           VALUES ($1, $2, 'Forbidden', 'ACTIVE', now(), now())`,
          [randomUUID(), tenantA],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });

    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      expect((await client.query('SELECT id FROM loyalty_program')).rows).toHaveLength(1);
      await client.query('ROLLBACK');
      expect((await client.query('SELECT id FROM loyalty_program')).rows).toEqual([]);
    } finally {
      client.release();
    }

    await expect(
      withTenantTransaction(runtimePool, tenantA, (transaction) =>
        transaction.query(
          `INSERT INTO program_version (
             id, tenant_id, program_id, version, mode, status, timezone, effective_from,
             expires_after_days, created_at, updated_at, published_at, retired_at
           ) VALUES ($1, $2, $3, 999, 'POINTS', 'DRAFT', 'UTC', now(),
             NULL, now(), now(), NULL, NULL)`,
          [randomUUID(), tenantA, programB],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });

    await expect(
      withTenantTransaction(runtimePool, tenantB, (transaction) =>
        transaction.query(
          `INSERT INTO earning_rule (
             id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
           ) VALUES ($1, $2, $3, 999, 'QUALIFYING_ACTIVITY', $4, now(), now())`,
          [randomUUID(), tenantB, pointsVersion, { type: 'FIXED_POINTS', units: 1 }],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps the runtime role constrained and all three tables FORCE RLS', async () => {
    const tables = ['earning_rule', 'loyalty_program', 'program_version'];
    const relations = await ownerPool.query<{
      relname: string;
      relforcerowsecurity: boolean;
      relrowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname = ANY($1::text[]) ORDER BY relname`,
      [tables],
    );
    expect(relations.rows).toHaveLength(3);
    expect(relations.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
    const role = await ownerPool.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'fideleo_app'",
    );
    expect(role.rows).toEqual([{ rolbypassrls: false, rolsuper: false }]);

    const privileges = await ownerPool.query<{ allowed: boolean; column_name: string }>(
      `SELECT column_name,
              has_column_privilege('fideleo_app', 'public.program_version', column_name, 'UPDATE')
                AS allowed
       FROM unnest(ARRAY['mode', 'timezone', 'effective_from', 'updated_at', 'status',
         'published_at', 'retired_at', 'expires_after_days']) AS columns(column_name)
       ORDER BY column_name`,
    );
    expect(
      Object.fromEntries(privileges.rows.map(({ column_name, allowed }) => [column_name, allowed])),
    ).toEqual({
      effective_from: true,
      expires_after_days: true,
      mode: true,
      published_at: false,
      retired_at: false,
      status: false,
      timezone: true,
      updated_at: true,
    });
    const publicationFunction = await ownerPool.query<{
      app_can_execute: boolean;
      public_can_execute: boolean;
    }>(
      `SELECT
         has_function_privilege(
           'fideleo_app',
           'fideleo_publish_program_version(uuid,uuid,uuid,integer,timestamptz)',
           'EXECUTE'
         ) AS app_can_execute,
         EXISTS (
           SELECT 1
           FROM pg_proc AS procedure,
             aclexplode(COALESCE(procedure.proacl, acldefault('f', procedure.proowner))) AS acl
           WHERE procedure.oid =
             'fideleo_publish_program_version(uuid,uuid,uuid,integer,timestamptz)'::regprocedure
             AND acl.grantee = 0
             AND acl.privilege_type = 'EXECUTE'
         ) AS public_can_execute`,
    );
    expect(publicationFunction.rows).toEqual([
      { app_can_execute: true, public_can_execute: false },
    ]);
  });
});
