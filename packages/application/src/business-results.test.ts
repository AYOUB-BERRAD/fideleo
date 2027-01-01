import { ResultsError, type BusinessResultsReader, type ResultsCounts } from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { GetBusinessResults } from './business-results';

const tenantId = '10000000-0000-4000-8000-000000000001';
const storeId = '20000000-0000-4000-8000-000000000001';
const empty: ResultsCounts = {
  visits: 0,
  activeMembers: 0,
  returningMembers: 0,
  newMembers: 0,
  rewardsFulfilled: 0,
  daily: [],
};

function reader(timezone: string | null, queries: unknown[] = []): BusinessResultsReader {
  return {
    timezone: () => Promise.resolve(timezone),
    counts: (query) => {
      queries.push(query);
      return Promise.resolve({ ...empty, visits: 2, activeMembers: 1 });
    },
    returnCohort: (query) => {
      queries.push(query);
      return Promise.resolve({ members: 4, returned: 1 });
    },
    storeCounts: (query) => {
      queries.push(query);
      return Promise.resolve([
        {
          storeId,
          name: 'Centre',
          visits: 3,
          activeMembers: 2,
          returningMembers: 1,
          newMembers: 0,
          rewardsFulfilled: 0,
        },
      ]);
    },
  };
}

describe('GetBusinessResults (FID-87)', () => {
  it('reads the period in the store time zone', async () => {
    const queries: unknown[] = [];
    // 23:30 UTC le 16 = déjà le 17 à Tokyo : la période peut finir le 17.
    const results = await new GetBusinessResults({
      reader: reader('Asia/Tokyo', queries),
      now: () => new Date('2026-12-16T23:30:00.000Z'),
    }).execute({ tenantId, storeId, from: '2026-12-17', to: '2026-12-17' });
    expect(queries).toEqual([
      {
        tenantId,
        storeId,
        timezone: 'Asia/Tokyo',
        period: { from: '2026-12-17', to: '2026-12-17', days: 1 },
      },
    ]);
    expect(results).toMatchObject({ visits: 2, activeMembers: 1, returnRate: 0 });
  });

  it('refuses an unknown store and falls back to Casablanca without any store', async () => {
    const now = () => new Date('2026-12-17T10:00:00.000Z');
    await expect(
      new GetBusinessResults({ reader: reader(null), now }).execute({
        tenantId,
        storeId,
        from: '2026-12-01',
        to: '2026-12-17',
      }),
    ).rejects.toMatchObject({ code: 'RESULTS_STORE_NOT_FOUND' });
    const results = await new GetBusinessResults({ reader: reader(null), now }).execute({
      tenantId,
      storeId: null,
      from: '2026-12-01',
      to: '2026-12-17',
    });
    expect(results.timezone).toBe('Africa/Casablanca');
    await expect(
      new GetBusinessResults({ reader: reader('UTC'), now }).execute({
        tenantId,
        storeId: null,
        from: '2026-12-18',
        to: '2026-12-18',
      }),
    ).rejects.toBeInstanceOf(ResultsError);
  });

  it('measures the return on a mature cohort and only the authorized stores (FID-61)', async () => {
    const queries: unknown[] = [];
    const analytics = await new GetBusinessResults({
      reader: reader('UTC', queries),
      now: () => new Date('2026-12-31T10:00:00.000Z'),
    }).analytics({
      tenantId,
      storeId,
      storeIds: [storeId],
      from: '2026-12-25',
      to: '2026-12-31',
    });
    expect(queries).toEqual([
      {
        tenantId,
        storeId,
        timezone: 'UTC',
        period: { from: '2026-11-24', to: '2026-11-30', days: 7 },
      },
      {
        tenantId,
        storeIds: [storeId],
        period: { from: '2026-12-25', to: '2026-12-31', days: 7 },
      },
    ]);
    expect(analytics.returnCohort).toEqual({
      from: '2026-11-24',
      to: '2026-11-30',
      windowDays: 30,
      members: 4,
      returned: 1,
      rate: 0.25,
    });
    expect(analytics.stores[0]).toMatchObject({ name: 'Centre', returnRate: 0.5 });
  });
});
