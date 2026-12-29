import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { withTenantTransaction } from './tenant-context';

function poolWith(failing: readonly string[]) {
  const release = vi.fn();
  const query = vi.fn(async (sql: string) => {
    if (failing.includes(sql)) throw new Error(`lost during ${sql}`);
    return { rows: [] };
  });
  return { pool: { connect: async () => ({ query, release }) } as unknown as Pool, release };
}

describe('Connexion rendue au pool (FID-103)', () => {
  const failure = () => Promise.reject(new Error('original'));

  it('ferme une connexion cassée et garde l’erreur d’origine', async () => {
    const { pool, release } = poolWith(['ROLLBACK']);
    await expect(withTenantTransaction(pool, 'tenant', failure)).rejects.toThrow('original');
    expect(release).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
  });

  it('rend une connexion saine après une annulation ou une réussite', async () => {
    const { pool, release } = poolWith([]);
    await expect(withTenantTransaction(pool, 'tenant', failure)).rejects.toThrow('original');
    await expect(withTenantTransaction(pool, 'tenant', async () => 1)).resolves.toBe(1);
    expect(release.mock.calls).toEqual([[undefined], [undefined]]);
  });
});
