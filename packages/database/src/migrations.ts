import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';

const migrationFilePattern = /^(\d{4})_[a-z0-9_]+\.sql$/u;
const migrationLockId = 1_719_040_001;

export interface Migration {
  version: string;
  filename: string;
  checksum: string;
  sql: string;
}

export interface MigrationResult {
  applied: string[];
  pending: string[];
}

export async function discoverMigrations(directory: string): Promise<Migration[]> {
  const filenames = (await readdir(directory))
    .filter((filename) => filename.endsWith('.sql'))
    .sort();
  const versions = new Set<string>();

  return Promise.all(
    filenames.map(async (filename) => {
      const match = migrationFilePattern.exec(filename);
      if (!match?.[1]) {
        throw new Error(`Invalid migration filename: ${filename}`);
      }
      if (versions.has(match[1])) {
        throw new Error(`Duplicate migration version: ${match[1]}`);
      }
      versions.add(match[1]);
      const sql = await readFile(path.join(directory, filename), 'utf8');
      return {
        version: match[1],
        filename,
        checksum: createHash('sha256').update(sql).digest('hex'),
        sql,
      };
    }),
  );
}

async function ensureMigrationHistory(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS fideleo_schema_migrations (
      version text PRIMARY KEY,
      filename text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function runMigrations(
  pool: Pool,
  directory: string,
  apply = true,
): Promise<MigrationResult> {
  const migrations = await discoverMigrations(directory);
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [migrationLockId]);
    await ensureMigrationHistory(client);
    const appliedRows = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM fideleo_schema_migrations ORDER BY version',
    );
    const appliedByVersion = new Map(
      appliedRows.rows.map(({ version, checksum }) => [version, checksum]),
    );

    for (const migration of migrations) {
      const existingChecksum = appliedByVersion.get(migration.version);
      if (existingChecksum && existingChecksum !== migration.checksum) {
        throw new Error(`Applied migration changed: ${migration.filename}`);
      }
    }

    const pending = migrations.filter((migration) => !appliedByVersion.has(migration.version));
    const applied: string[] = [];
    if (apply) {
      for (const migration of pending) {
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO fideleo_schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
            [migration.version, migration.filename, migration.checksum],
          );
          await client.query('COMMIT');
          applied.push(migration.filename);
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
    }

    return { applied, pending: apply ? [] : pending.map(({ filename }) => filename) };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [migrationLockId]).catch(() => undefined);
    client.release();
  }
}
