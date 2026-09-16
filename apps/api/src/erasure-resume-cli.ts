import { ResumePendingCustomerErasures } from '@fideleo/application';
import { parseMigrationEnvironment, parseWorkOsEnvironment } from '@fideleo/config';
import { PostgresCustomerErasureRecoveryRepository } from '@fideleo/database';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { WorkOsCustomerIdentityProvider } from './customer-sessions';

async function main(): Promise<void> {
  const database = parseMigrationEnvironment(process.env);
  const workOs = parseWorkOsEnvironment(process.env);
  const pool = new Pool({ connectionString: database.DATABASE_MIGRATION_URL });
  try {
    const service = new ResumePendingCustomerErasures(
      new PostgresCustomerErasureRecoveryRepository(pool),
      new WorkOsCustomerIdentityProvider(
        workOs.WORKOS_CUSTOMER_CLIENT_ID,
        workOs.WORKOS_CUSTOMER_API_KEY,
      ),
      randomUUID,
    );
    process.stdout.write(`${JSON.stringify(await service.execute())}\n`);
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Customer erasure resume failed.');
  process.exitCode = 1;
});
