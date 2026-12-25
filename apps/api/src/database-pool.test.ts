import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pg = vi.hoisted(() => ({
  created: [] as { options: unknown; end: ReturnType<typeof vi.fn>; error?: () => void }[],
}));

vi.mock('pg', () => ({
  Pool: class {
    readonly end = vi.fn(async () => undefined);
    readonly totalCount = 3;
    error?: () => void;
    constructor(readonly options: unknown) {
      pg.created.push(this);
    }
    on(_event: string, listener: () => void) {
      this.error = listener;
    }
    query() {
      return this.totalCount;
    }
  },
}));

import { apiPool } from './database-pool';

const environment = { DATABASE_URL: 'postgresql://localhost/one', DATABASE_POOL_MAX: 7 };

describe('shared API pool (FID-99)', () => {
  beforeEach(() => {
    pg.created.length = 0;
  });
  afterEach(() => vi.restoreAllMocks());

  it('opens one bounded pool and closes it with its last holder', async () => {
    const first = apiPool(environment);
    const second = apiPool(environment);
    expect(pg.created).toHaveLength(1);
    expect(pg.created[0]?.options).toMatchObject({ max: 7, connectionTimeoutMillis: 10_000 });
    expect(first.query('SELECT 1')).toBe(3);

    await first.end();
    await first.end();
    expect(pg.created[0]?.end).not.toHaveBeenCalled();
    await second.end();
    expect(pg.created[0]?.end).toHaveBeenCalledTimes(1);

    await apiPool(environment).end();
    expect(pg.created).toHaveLength(2);
  });

  it('survives a lost idle connection', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pool = apiPool(environment);
    pg.created[0]?.error?.();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('DATABASE_POOL_CONNECTION_LOST'));
    await pool.end();
  });
});
