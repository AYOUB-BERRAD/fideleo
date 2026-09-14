import type { Pool, PoolClient } from 'pg';

export type TenantDatabaseOperation<T> = (client: PoolClient) => Promise<T>;

/**
 * Runs tenant-owned database work with a transaction-local PostgreSQL context.
 * Future API, worker, job, and export adapters must use this boundary for every
 * tenant-owned operation; calling tenant-owned tables without it intentionally
 * exposes no rows through RLS.
 */
export async function withTenantTransaction<T>(
  pool: Pool,
  tenantId: string,
  operation: TenantDatabaseOperation<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
