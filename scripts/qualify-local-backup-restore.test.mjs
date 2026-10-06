import { describe, expect, it } from 'vitest';
import {
  assertLocalPostgresUrl,
  createTemporaryDatabaseStatement,
  dockerPostgresArguments,
  quoteTemporaryDatabase,
  temporaryDatabaseNames,
} from '../packages/database/scripts/qualify-local-backup-restore.mjs';

describe('local backup/restore qualification safety', () => {
  it('accepts only explicit local PostgreSQL URLs', () => {
    expect(
      assertLocalPostgresUrl('postgresql://owner:password@127.0.0.1:5432/fideleo').hostname,
    ).toBe('127.0.0.1');
    expect(() =>
      assertLocalPostgresUrl('postgresql://owner:password@database.example.test:5432/fideleo'),
    ).toThrow('LOCAL_POSTGRES_REQUIRED');
    expect(() =>
      assertLocalPostgresUrl(
        'postgresql://owner:password@localhost:5432/fideleo?host=database.example.test',
      ),
    ).toThrow('LOCAL_POSTGRES_REQUIRED');
    expect(() =>
      assertLocalPostgresUrl('postgresql://owner:password@localhost:5432/fideleo?port=6543'),
    ).toThrow('LOCAL_POSTGRES_REQUIRED');
    expect(() =>
      assertLocalPostgresUrl('postgresql://owner:password@localhost:5432/fideleo?user=other'),
    ).toThrow('LOCAL_POSTGRES_REQUIRED');
    expect(() => assertLocalPostgresUrl('postgresql://127.0.0.1/fideleo')).toThrow(
      'LOCAL_POSTGRES_CREDENTIALS_REQUIRED',
    );
  });

  it('generates and quotes only run-scoped database names', () => {
    const names = temporaryDatabaseNames('f3657777-9940-4594-afde-fb8be282a276');
    expect(names.source).not.toBe(names.restored);
    expect(quoteTemporaryDatabase(names.source)).toBe(`"${names.source}"`);
    expect(createTemporaryDatabaseStatement(names.source)).toBe(
      `CREATE DATABASE "${names.source}" TEMPLATE template0`,
    );
    expect(() => quoteTemporaryDatabase('fideleo')).toThrow('UNSAFE_TEMPORARY_DATABASE_NAME');
    expect(() => temporaryDatabaseNames('not-a-uuid')).toThrow('INVALID_RUN_ID');
  });

  it('never places the PostgreSQL password in docker command arguments', () => {
    const connection = assertLocalPostgresUrl(
      'postgresql://owner:sentinel-password@localhost:5432/fideleo',
    );
    const args = dockerPostgresArguments(
      'local-postgres',
      connection,
      'pg_dump',
      'fid68_local_restore_source_f365777799404594afdefb8be282a276',
    );
    expect(args).toContain('PGPASSWORD');
    expect(args).not.toContain('--no-privileges');
    expect(JSON.stringify(args)).not.toContain('sentinel-password');
  });
});
