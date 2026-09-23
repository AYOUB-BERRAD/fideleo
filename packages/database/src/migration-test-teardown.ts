import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';

async function databaseSessionPids(adminPool: Pool, database: string): Promise<number[]> {
  const sessions = await adminPool.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity
     WHERE datname = $1 AND pid <> pg_backend_pid()
     ORDER BY pid`,
    [database],
  );
  return sessions.rows.map(({ pid }) => pid);
}

async function waitForDatabaseSessionsToClose(
  adminPool: Pool,
  database: string,
): Promise<number[]> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const pids = await databaseSessionPids(adminPool, database);
    if (pids.length === 0) return pids;
    await delay(25);
  }
  return databaseSessionPids(adminPool, database);
}

export async function closePoolsAndDropTestDatabase(
  adminPool: Pool,
  database: string,
  pools: Pool[],
): Promise<void> {
  const errors: unknown[] = [];
  let forcedTerminationStarted = false;
  const recordUnexpectedPoolError = (error: Error & { code?: string }) => {
    if (forcedTerminationStarted && error.code === '57P01') return;
    if (!errors.includes(error)) errors.push(error);
  };
  for (const pool of pools) pool.on('error', recordUnexpectedPoolError);

  const closedPools = await Promise.allSettled(pools.map((pool) => pool.end()));
  for (const result of closedPools) {
    if (result.status === 'rejected' && !errors.includes(result.reason)) {
      errors.push(result.reason);
    }
  }

  let remainingPids: number[] | undefined;
  try {
    remainingPids = await waitForDatabaseSessionsToClose(adminPool, database);
  } catch (error) {
    errors.push(error);
  }

  if (remainingPids && remainingPids.length > 0) {
    forcedTerminationStarted = true;
    try {
      await adminPool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [database],
      );
      remainingPids = await waitForDatabaseSessionsToClose(adminPool, database);
    } catch (error) {
      errors.push(error);
    }
  }

  if (remainingPids && remainingPids.length > 0) {
    errors.push(
      new Error(
        `Database ${database} still has active sessions after teardown: ${remainingPids.join(', ')}.`,
      ),
    );
  }

  try {
    await adminPool.query(`DROP DATABASE IF EXISTS ${database}`);
    const databaseStillExists = await adminPool.query<{ exists: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      [database],
    );
    if (databaseStillExists.rows[0]?.exists) {
      errors.push(new Error(`Database ${database} was not removed during teardown.`));
    }
  } catch (error) {
    errors.push(error);
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, `Database ${database} teardown failed.`);
  }
}
