import type { ApiEnvironment } from '@fideleo/config';
import { Pool } from 'pg';

interface SharedPool {
  pool: Pool;
  holders: number;
}

const sharedPools = new Map<string, SharedPool>();

/**
 * Renvoie le pool PostgreSQL commun à tout le processus API (FID-99).
 *
 * Chaque contrôleur ouvrait son propre pool de 10 connexions : l'API seule pouvait en demander plus
 * de 300, au-delà de la limite de PostgreSQL. Le nombre total est maintenant borné par
 * `DATABASE_POOL_MAX`. Chaque détenteur appelle `end()` à l'arrêt ; le pool réel n'est fermé que
 * lorsque le dernier détenteur l'a rendu.
 */
export function apiPool(
  environment: Pick<ApiEnvironment, 'DATABASE_URL' | 'DATABASE_POOL_MAX'>,
): Pool {
  const key = environment.DATABASE_URL;
  let shared = sharedPools.get(key);
  if (!shared) {
    const pool = new Pool({
      connectionString: environment.DATABASE_URL,
      max: environment.DATABASE_POOL_MAX,
      connectionTimeoutMillis: 10_000,
      // Une requête bloquée ou une transaction oubliée ne garde pas sa connexion (FID-103).
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    // Sans écouteur, une connexion inactive coupée par PostgreSQL arrête tout le processus.
    pool.on('error', () => {
      console.error(JSON.stringify({ code: 'DATABASE_POOL_CONNECTION_LOST', service: 'api' }));
    });
    shared = { pool, holders: 0 };
    sharedPools.set(key, shared);
  }
  shared.holders += 1;
  return leaseOf(key, shared);
}

function leaseOf(key: string, shared: SharedPool): Pool {
  let released = false;
  const end = async (): Promise<void> => {
    if (released) return;
    released = true;
    shared.holders -= 1;
    if (shared.holders > 0) return;
    sharedPools.delete(key);
    await shared.pool.end();
  };
  return new Proxy(shared.pool, {
    get(target, property) {
      if (property === 'end') return end;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...values: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}
