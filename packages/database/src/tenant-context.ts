import type { Pool, PoolClient } from 'pg';

export type TenantDatabaseOperation<T> = (client: PoolClient) => Promise<T>;

/**
 * Annule la transaction en cours (FID-103). Si ROLLBACK échoue, la connexion est cassée : l'erreur est
 * renvoyée pour que `release` la ferme au lieu de la rendre au pool, et l'erreur d'origine reste vue.
 */
export async function rollback(client: PoolClient): Promise<Error | undefined> {
  try {
    await client.query('ROLLBACK');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error('ROLLBACK failed.');
  }
}

interface DatabasePrincipalContext {
  tenantId?: string;
  customerId?: string;
}

async function withPrincipalTransaction<T>(
  pool: Pool,
  context: DatabasePrincipalContext,
  operation: TenantDatabaseOperation<T>,
  snapshot = false,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query(snapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
    if (context.tenantId !== undefined) {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [context.tenantId]);
    }
    if (context.customerId !== undefined) {
      await client.query("SELECT set_config('app.customer_id', $1, true)", [context.customerId]);
    }
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    broken = await rollback(client);
    throw error;
  } finally {
    client.release(broken);
  }
}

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
  return withPrincipalTransaction(pool, { tenantId }, operation);
}

/** Runs a cross-tenant Customer-owned view with no tenant context. */
export function withCustomerTransaction<T>(
  pool: Pool,
  customerId: string,
  operation: TenantDatabaseOperation<T>,
): Promise<T> {
  return withPrincipalTransaction(pool, { customerId }, operation);
}

/** Runs an explicit Customer join with both independently checked RLS dimensions. */
export function withCustomerTenantTransaction<T>(
  pool: Pool,
  customerId: string,
  tenantId: string,
  operation: TenantDatabaseOperation<T>,
): Promise<T> {
  return withPrincipalTransaction(pool, { customerId, tenantId }, operation);
}

/** One coherent snapshot for the Customer 360 read and existing authoritative position routine. */
export function withTenantSnapshotTransaction<T>(
  pool: Pool,
  tenantId: string,
  operation: TenantDatabaseOperation<T>,
): Promise<T> {
  return withPrincipalTransaction(pool, { tenantId }, operation, true);
}

/**
 * FID-83 : console superadmin. Transaction sans enseigne ni client : seules les tables plateforme
 * (offres, réglages, audit plateforme) y sont lisibles ; les tables d'enseigne n'y montrent rien.
 */
export function withPlatformTransaction<T>(
  pool: Pool,
  operation: TenantDatabaseOperation<T>,
): Promise<T> {
  return withPrincipalTransaction(pool, {}, operation);
}
