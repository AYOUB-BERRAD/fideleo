import path from 'node:path';
import { parseMigrationEnvironment } from '@fideleo/config';
import { Pool } from 'pg';
import { runMigrations } from './migrations';

async function main() {
  const command = process.argv[2];
  if (command !== 'up' && command !== 'status') {
    throw new Error('Usage: cli.js <up|status>');
  }

  const environment = parseMigrationEnvironment(process.env);
  const pool = new Pool({ connectionString: environment.DATABASE_MIGRATION_URL });
  try {
    const result = await runMigrations(pool, path.resolve('migrations'), command === 'up');
    console.log(JSON.stringify(result));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
