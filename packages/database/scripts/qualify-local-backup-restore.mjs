import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import pg from 'pg';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const migrationsDirectory = path.join(repositoryRoot, 'packages/database/migrations');
const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const databasePrefix = 'fid68_local_restore_';

export function assertLocalPostgresUrl(value) {
  const url = new URL(value);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !allowedHosts.has(url.hostname) ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error('LOCAL_POSTGRES_REQUIRED');
  }
  if (!url.username || !url.password || !url.pathname.slice(1)) {
    throw new Error('LOCAL_POSTGRES_CREDENTIALS_REQUIRED');
  }
  return url;
}

export function temporaryDatabaseNames(runId) {
  const normalized = runId.replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/u.test(normalized)) throw new Error('INVALID_RUN_ID');
  return {
    source: `${databasePrefix}source_${normalized}`,
    restored: `${databasePrefix}restored_${normalized}`,
  };
}

export function quoteTemporaryDatabase(name) {
  if (!/^fid68_local_restore_(source|restored)_[0-9a-f]{32}$/u.test(name)) {
    throw new Error('UNSAFE_TEMPORARY_DATABASE_NAME');
  }
  return `"${name}"`;
}

export function createTemporaryDatabaseStatement(name) {
  return `CREATE DATABASE ${quoteTemporaryDatabase(name)} TEMPLATE template0`;
}

function databaseUrl(base, database) {
  const value = new URL(base);
  value.pathname = `/${database}`;
  return value.toString();
}

async function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repositoryRoot,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout));
        return;
      }
      reject(
        new Error(
          `${command} exited with ${String(code)}: ${Buffer.concat(stderr).toString('utf8').trim()}`,
        ),
      );
    });
    if (options.input) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

async function resolvePostgresContainer() {
  const dockerContext = (await runProcess('docker', ['context', 'show'])).toString('utf8').trim();
  const dockerEndpoint = (
    await runProcess('docker', [
      'context',
      'inspect',
      '--format',
      '{{.Endpoints.docker.Host}}',
      dockerContext,
    ])
  )
    .toString('utf8')
    .trim();
  if (!dockerEndpoint.startsWith('unix://')) throw new Error('LOCAL_DOCKER_CONTEXT_REQUIRED');
  const explicit = process.env.FID_LOCAL_POSTGRES_CONTAINER?.trim();
  const container =
    explicit ||
    (await runProcess('docker', ['compose', '-f', 'infra/compose.yaml', 'ps', '-q', 'postgres']))
      .toString('utf8')
      .trim();
  if (!container) throw new Error('LOCAL_POSTGRES_CONTAINER_NOT_FOUND');
  const inspection = JSON.parse(
    (await runProcess('docker', ['inspect', '--format', '{{json .}}', container])).toString('utf8'),
  );
  if (inspection?.State?.Running !== true || inspection?.Config?.Image !== 'postgres:18') {
    throw new Error('POSTGRES_18_CONTAINER_REQUIRED');
  }
  return container;
}

function dockerChildEnvironment(connection) {
  return Object.fromEntries(
    Object.entries({
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DOCKER_HOST: process.env.DOCKER_HOST,
      DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
      PGPASSWORD: decodeURIComponent(connection.password),
    }).filter(([, value]) => value !== undefined),
  );
}

export function dockerPostgresArguments(container, connection, command, database) {
  return [
    'exec',
    '-i',
    '-e',
    'PGPASSWORD',
    container,
    command,
    '--host=127.0.0.1',
    `--port=${connection.port || '5432'}`,
    `--username=${decodeURIComponent(connection.username)}`,
    `--dbname=${database}`,
    ...(command === 'pg_dump'
      ? ['--format=custom', '--no-owner']
      : ['--exit-on-error', '--no-owner']),
  ];
}

async function dockerPostgres(container, connection, command, database, input) {
  return runProcess('docker', dockerPostgresArguments(container, connection, command, database), {
    env: dockerChildEnvironment(connection),
    input,
  });
}

async function dockerPostgresSystemIdentifier(container, connection, database) {
  const output = await runProcess(
    'docker',
    [
      'exec',
      '-i',
      '-e',
      'PGPASSWORD',
      container,
      'psql',
      '--host=127.0.0.1',
      `--port=${connection.port || '5432'}`,
      `--username=${decodeURIComponent(connection.username)}`,
      `--dbname=${database}`,
      '--set=ON_ERROR_STOP=1',
      '--tuples-only',
      '--no-align',
      '--command=SELECT system_identifier FROM pg_control_system()',
    ],
    { env: dockerChildEnvironment(connection) },
  );
  const identifier = output.toString('utf8').trim();
  if (!/^[0-9]+$/u.test(identifier)) throw new Error('POSTGRES_SYSTEM_IDENTIFIER_UNAVAILABLE');
  return identifier;
}

async function createFreshDatabase(admin, name, created) {
  const collision = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [name]);
  if (collision.rowCount !== 0) throw new Error('TEMPORARY_DATABASE_COLLISION');
  await admin.query(createTemporaryDatabaseStatement(name));
  const result = await admin.query('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [
    name,
  ]);
  if (!result.rows[0]?.oid) throw new Error('TEMPORARY_DATABASE_IDENTITY_MISSING');
  created.set(name, result.rows[0].oid);
}

async function assertCreatedDatabaseIdentity(admin, name, created) {
  const expectedOid = created.get(name);
  if (!expectedOid) throw new Error('TEMPORARY_DATABASE_NOT_OWNED_BY_RUN');
  const result = await admin.query('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [
    name,
  ]);
  if (result.rows[0]?.oid !== expectedOid) throw new Error('TEMPORARY_DATABASE_IDENTITY_CHANGED');
}

async function dropCreatedDatabase(admin, name, created) {
  if (!created.has(name)) return;
  const current = await admin.query('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [
    name,
  ]);
  if (current.rowCount === 0) {
    created.delete(name);
    return;
  }
  if (current.rows[0]?.oid !== created.get(name)) {
    throw new Error('TEMPORARY_DATABASE_IDENTITY_CHANGED');
  }
  await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()',
    [name],
  );
  await admin.query(`DROP DATABASE ${quoteTemporaryDatabase(name)}`);
  created.delete(name);
}

async function seedSyntheticDataset(pool, ids) {
  const stamp = new Date('2026-10-05T12:00:00.000Z');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO tenant (
       id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at
     ) VALUES ($1,'Synthetic restore tenant',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [ids.tenant, `restore-${ids.tenant.slice(0, 8)}`, { primaryColor: '#123ABC' }, stamp],
    );
    await client.query(
      `INSERT INTO customer (
       id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at,closed_at
     ) VALUES ($1,'synthetic',$2,$3,$4,'ACTIVE',$4,$4,NULL)`,
      [ids.customer, ids.subject, ids.email, stamp],
    );
    await client.query(
      `INSERT INTO membership (
       id,tenant_id,customer_id,status,created_at,updated_at,suspended_at,closed_at,reactivated_at
     ) VALUES ($1,$2,$3,'ACTIVE',$4,$4,NULL,NULL,NULL)`,
      [ids.membership, ids.tenant, ids.customer, stamp],
    );
    await client.query(
      `INSERT INTO loyalty_program (id,tenant_id,name,status,created_at,updated_at)
     VALUES ($1,$2,'Synthetic points','ACTIVE',$3,$3)`,
      [ids.program, ids.tenant, stamp],
    );
    await client.query(
      `INSERT INTO loyalty_account (
       id,tenant_id,membership_id,program_id,unit,balance,version,created_at,updated_at
     ) VALUES ($1,$2,$3,$4,'POINTS',35,2,$5,$5)`,
      [ids.account, ids.tenant, ids.membership, ids.program, stamp],
    );
    await client.query(
      `INSERT INTO ledger_entry (
       id,tenant_id,account_id,entry_kind,quantity,source_key,occurred_at,recorded_at
     ) VALUES
       ($1,$3,$4,'CREDIT',50,'synthetic-credit',$5,$5),
       ($2,$3,$4,'DEBIT',-15,'synthetic-debit',$5,$5)`,
      [ids.credit, ids.debit, ids.tenant, ids.account, stamp],
    );
    await client.query(
      `INSERT INTO point_lot (
         id,tenant_id,account_id,credit_entry_id,granted_quantity,expires_at,created_at
       ) VALUES ($1,$2,$3,$4,50,NULL,$5)`,
      [ids.lot, ids.tenant, ids.account, ids.credit, stamp],
    );
    await client.query(
      `INSERT INTO ledger_allocation (
         id,tenant_id,account_id,debit_entry_id,point_lot_id,quantity,created_at
       ) VALUES ($1,$2,$3,$4,$5,15,$6)`,
      [ids.allocation, ids.tenant, ids.account, ids.debit, ids.lot, stamp],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function verifyRestoredDataset(pool, ids) {
  const result = await pool.query(
    `SELECT
       customer.provider,
       customer.subject,
       customer.verified_email,
       customer.status,
       loyalty_account.balance::text,
       count(ledger_entry.id)::text AS ledger_count,
       coalesce(sum(ledger_entry.quantity),0)::text AS ledger_sum,
       (SELECT count(*) FROM membership WHERE id=$2)::text AS membership_count,
       (SELECT count(*) FROM customer_erasure_journal WHERE customer_id=$1)::text AS journal_count,
       (SELECT count(*) FROM fideleo_schema_migrations)::text AS migration_count,
       (SELECT max(version) FROM fideleo_schema_migrations) AS latest_migration,
       has_function_privilege(
         'fideleo_app','fideleo_worker_operational_health(integer)','EXECUTE'
       ) AS app_health,
       has_function_privilege(
         'fideleo_worker','fideleo_worker_operational_health(integer)','EXECUTE'
       ) AS worker_health,
       has_function_privilege(
         'fideleo_worker','fideleo_record_worker_observation(uuid,bigint,text,text,text,jsonb)',
         'EXECUTE'
       ) AS worker_observation_write,
       has_function_privilege(
         'public','fideleo_record_worker_observation(uuid,bigint,text,text,text,jsonb)','EXECUTE'
       ) AS public_observation_write,
       has_table_privilege('fideleo_app','worker_observation','SELECT') AS app_raw_observation,
       has_table_privilege('fideleo_worker','worker_observation','SELECT') AS worker_raw_observation,
       (SELECT relforcerowsecurity FROM pg_class WHERE oid='membership'::regclass)
         AS membership_force_rls,
       (SELECT relforcerowsecurity FROM pg_class WHERE oid='ledger_entry'::regclass)
         AS ledger_force_rls
     FROM customer
     JOIN membership ON membership.customer_id=customer.id
     JOIN loyalty_account ON loyalty_account.membership_id=membership.id
     JOIN ledger_entry ON ledger_entry.account_id=loyalty_account.id
     WHERE customer.id=$1
     GROUP BY customer.provider,customer.subject,customer.verified_email,customer.status,
              loyalty_account.balance`,
    [ids.customer, ids.membership],
  );
  const row = result.rows[0];
  const expected = {
    provider: 'erased',
    subject: `erased:${ids.customer}`,
    verified_email: `erased+${ids.customer}@example.invalid`,
    status: 'CLOSED',
    balance: '35',
    ledger_count: '2',
    ledger_sum: '35',
    membership_count: '1',
    journal_count: '2',
    migration_count: '46',
    latest_migration: '0046',
    app_health: true,
    worker_health: false,
    worker_observation_write: true,
    public_observation_write: false,
    app_raw_observation: false,
    worker_raw_observation: false,
    membership_force_rls: true,
    ledger_force_rls: true,
  };
  if (JSON.stringify(row) !== JSON.stringify(expected)) throw new Error('RESTORE_INVARIANT_FAILED');
  const leaked = await pool.query(
    `SELECT EXISTS(
       SELECT 1 FROM customer
       WHERE id=$1 AND (subject=$2 OR verified_email=$3)
     ) AS leaked`,
    [ids.customer, ids.subject, ids.email],
  );
  if (leaked.rows[0]?.leaked) throw new Error('ERASURE_REPLAY_FAILED');
}

export async function qualifyLocalBackupRestore() {
  const {
    PostgresCustomerDataRightsRepository,
    PostgresCustomerErasureJournalRepository,
    runMigrations,
  } = await import('../dist/index.js');
  const connection = assertLocalPostgresUrl(
    process.env.DATABASE_MIGRATION_URL ?? 'postgresql://invalid',
  );
  const container = await resolvePostgresContainer();
  const names = temporaryDatabaseNames(randomUUID());
  const adminUrl = databaseUrl(connection, 'postgres');
  const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
  const created = new Map();
  let source;
  let restored;
  let report;
  let operationError;
  let cleanupFailed;
  try {
    const adminSystemIdentifier = (
      await admin.query('SELECT system_identifier::text AS id FROM pg_control_system()')
    ).rows[0]?.id;
    const containerSystemIdentifier = await dockerPostgresSystemIdentifier(
      container,
      connection,
      'postgres',
    );
    if (!adminSystemIdentifier || adminSystemIdentifier !== containerSystemIdentifier) {
      throw new Error('POSTGRES_CLUSTER_MISMATCH');
    }
    await createFreshDatabase(admin, names.source, created);
    source = new pg.Pool({ connectionString: databaseUrl(connection, names.source), max: 2 });
    const serverVersion = await source.query('SHOW server_version_num');
    const postgresMajor = Math.floor(Number(serverVersion.rows[0]?.server_version_num) / 10_000);
    if (postgresMajor !== 18) throw new Error('POSTGRES_18_SERVER_REQUIRED');
    const migration = await runMigrations(source, migrationsDirectory);
    if (migration.applied.length !== 46 || migration.pending.length !== 0) {
      throw new Error('UNEXPECTED_MIGRATION_SET');
    }
    const nodeSystemIdentifier = (
      await source.query('SELECT system_identifier::text AS id FROM pg_control_system()')
    ).rows[0]?.id;
    const dockerSystemIdentifier = await dockerPostgresSystemIdentifier(
      container,
      connection,
      names.source,
    );
    if (!nodeSystemIdentifier || nodeSystemIdentifier !== dockerSystemIdentifier) {
      throw new Error('POSTGRES_CLUSTER_MISMATCH');
    }
    const ids = {
      tenant: randomUUID(),
      customer: randomUUID(),
      membership: randomUUID(),
      program: randomUUID(),
      account: randomUUID(),
      credit: randomUUID(),
      debit: randomUUID(),
      lot: randomUUID(),
      allocation: randomUUID(),
      subject: `synthetic-${randomUUID()}`,
      email: `synthetic-${randomUUID()}@example.test`,
    };
    await seedSyntheticDataset(source, ids);

    await assertCreatedDatabaseIdentity(admin, names.source, created);
    const dumpStarted = performance.now();
    const dump = await dockerPostgres(container, connection, 'pg_dump', names.source);
    const dumpDurationMs = Math.ceil(performance.now() - dumpStarted);
    if (dump.length === 0) throw new Error('EMPTY_BACKUP');

    const rights = new PostgresCustomerDataRightsRepository(source);
    const sourceJournal = new PostgresCustomerErasureJournalRepository(source);
    const erasedAt = new Date('2026-10-05T12:05:00.000Z');
    await rights.requestErasure({
      id: randomUUID(),
      customerId: ids.customer,
      requestedAt: erasedAt,
    });
    await rights.applyErasure({ id: randomUUID(), customerId: ids.customer });
    const tombstone = (await sourceJournal.listAppliedErasures()).find(
      (entry) => entry.customerId === ids.customer,
    );
    if (!tombstone) throw new Error('ERASURE_TOMBSTONE_MISSING');

    await createFreshDatabase(admin, names.restored, created);
    await assertCreatedDatabaseIdentity(admin, names.restored, created);
    const restoreStarted = performance.now();
    await dockerPostgres(container, connection, 'pg_restore', names.restored, dump);
    const restoreDurationMs = Math.ceil(performance.now() - restoreStarted);
    restored = new pg.Pool({ connectionString: databaseUrl(connection, names.restored), max: 2 });
    const preReplay = await restored.query(
      'SELECT subject,verified_email,status FROM customer WHERE id=$1',
      [ids.customer],
    );
    if (
      preReplay.rows[0]?.subject !== ids.subject ||
      preReplay.rows[0]?.verified_email !== ids.email ||
      preReplay.rows[0]?.status !== 'ACTIVE'
    ) {
      throw new Error('BACKUP_DID_NOT_RESTORE_PRE_ERASURE_STATE');
    }

    const replayStarted = performance.now();
    const replay = await new PostgresCustomerErasureJournalRepository(restored).replayErasure(
      tombstone,
      { requested: randomUUID(), applied: randomUUID() },
    );
    const replayDurationMs = Math.ceil(performance.now() - replayStarted);
    if (replay.kind !== 'APPLIED') throw new Error('ERASURE_REPLAY_NOT_APPLIED');
    await verifyRestoredDataset(restored, ids);

    report = {
      status: 'passed',
      scope: 'local-synthetic-logical-backup-restore',
      postgresMajor,
      migrationCount: 46,
      backupBytes: dump.length,
      dumpDurationMs,
      restoreDurationMs,
      erasureReplayDurationMs: replayDurationMs,
      ledgerEntries: 2,
      ledgerBalance: 35,
      rpoMeasured: false,
      rtoMeasured: false,
    };
  } catch (error) {
    operationError = error;
  } finally {
    await restored?.end().catch(() => undefined);
    await source?.end().catch(() => undefined);
    const cleanup = await Promise.allSettled([
      dropCreatedDatabase(admin, names.restored, created),
      dropCreatedDatabase(admin, names.source, created),
    ]);
    await admin.end();
    cleanupFailed = cleanup.some(({ status }) => status === 'rejected');
  }
  if (cleanupFailed) throw new Error('TEMPORARY_DATABASE_CLEANUP_FAILED');
  if (operationError) throw operationError;
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  qualifyLocalBackupRestore()
    .then((report) => console.log(JSON.stringify(report)))
    .catch((error) => {
      console.error(JSON.stringify({ status: 'failed', code: error?.message ?? 'UNKNOWN_ERROR' }));
      process.exitCode = 1;
    });
}
