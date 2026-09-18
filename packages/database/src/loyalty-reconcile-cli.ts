import { parseMigrationEnvironment } from '@fideleo/config';
import { Pool } from 'pg';
import { PostgresLoyaltyReconciler } from './loyalty-fifo';

async function main(): Promise<void> {
  const [tenantId, accountId] = process.argv.slice(2);
  if (!tenantId || !accountId) {
    throw new Error('Usage: loyalty-reconcile <tenant-id> <account-id>');
  }
  const environment = parseMigrationEnvironment(process.env);
  const pool = new Pool({ connectionString: environment.DATABASE_MIGRATION_URL });
  try {
    const result = await new PostgresLoyaltyReconciler(pool).reconcile(
      tenantId,
      accountId,
      new Date(),
    );
    console.log(
      JSON.stringify({
        balance: result.balance.toString(),
        available: result.available.toString(),
        debt: result.debt.toString(),
        createdLots: result.createdLots,
        createdAllocations: result.createdAllocations,
      }),
    );
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error(JSON.stringify({ code: 'LOYALTY_RECONCILIATION_FAILED', status: 'failed' }));
  process.exitCode = 1;
});
