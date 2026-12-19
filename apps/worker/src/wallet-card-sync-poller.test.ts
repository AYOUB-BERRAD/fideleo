import {
  buildWalletCardContent,
  maximumWalletCardSyncAttempts,
  WalletCardProviderSimulator,
  type ClaimedWalletCardSync,
  type WalletCardProvider,
  type WalletCardSource,
  type WalletCardSyncCompletion,
  type WalletCardSyncRepository,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { walletCardContentHash } from '@fideleo/application';
import { WalletCardSyncPoller } from './wallet-card-sync-poller';

const tenantId = '00000000-0000-4000-8000-000000000001';
const walletCardId = '00000000-0000-4000-8000-000000000002';
const fixedNow = new Date('2026-12-14T10:00:00.000Z');

const source: WalletCardSource = {
  tenantId,
  walletCardId,
  membershipStatus: 'ACTIVE',
  cardRevoked: false,
  merchantName: 'Café Sync',
  programName: 'Points café',
  mode: 'POINTS',
  availableUnits: 15n,
  nextReward: { name: 'Café offert', costUnits: 10n },
  holderDisplayName: null,
  brandColor: '#00838F',
  logoUrl: null,
  cardCode: null,
};

function claim(overrides: Partial<ClaimedWalletCardSync> = {}): ClaimedWalletCardSync {
  return {
    walletCardId,
    provider: 'GOOGLE_WALLET',
    tenantId,
    dirtyVersion: 3n,
    attemptCount: 0,
    syncedStateHash: null,
    ...overrides,
  };
}

class MemoryRepository implements WalletCardSyncRepository {
  readonly completions: WalletCardSyncCompletion[] = [];
  constructor(
    private readonly claims: ClaimedWalletCardSync[],
    private readonly loaded: WalletCardSource | null | Error = source,
  ) {}
  readonly limits: number[] = [];
  async claimDue(input: { limit: number }) {
    this.limits.push(input.limit);
    return this.claims.splice(0, input.limit);
  }
  async loadSource() {
    if (this.loaded instanceof Error) throw this.loaded;
    return this.loaded;
  }
  async complete(input: { completion: WalletCardSyncCompletion }) {
    this.completions.push(input.completion);
  }
}

function poller(repository: WalletCardSyncRepository, provider: WalletCardProvider) {
  return new WalletCardSyncPoller(
    repository,
    new Map([[provider.kind, provider]]),
    { owner: 'test-worker', leaseMs: 60_000, batchSize: 10 },
    () => fixedNow,
  );
}

const failing = (result: Awaited<ReturnType<WalletCardProvider['upsert']>> | Error) =>
  ({
    kind: 'GOOGLE_WALLET',
    saveLink: async () => ({ outcome: 'REJECTED', code: 'UNUSED' }),
    upsert: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    notify: async () => ({ outcome: 'REJECTED', retryable: false, code: 'UNUSED' }),
  }) satisfies WalletCardProvider;

describe('WalletCardSyncPoller (FID-78)', () => {
  it('leases one card at a time, up to the batch size', async () => {
    const repository = new MemoryRepository([claim(), claim(), claim()]);
    const metrics = await new WalletCardSyncPoller(
      repository,
      new Map([['GOOGLE_WALLET', new WalletCardProviderSimulator()]]),
      { owner: 'test-worker', leaseMs: 300_000, batchSize: 2 },
      () => fixedNow,
    ).processOnce();
    expect(metrics.claimed).toBe(2);
    expect(repository.limits).toEqual([1, 1]);
  });

  it('pushes the card without its QR and records the displayed state hash', async () => {
    const repository = new MemoryRepository([claim()]);
    const provider = new WalletCardProviderSimulator('GOOGLE_WALLET');
    const metrics = await poller(repository, provider).processOnce();
    const content = buildWalletCardContent(source);
    expect(metrics).toMatchObject({ claimed: 1, synced: 1 });
    expect(provider.card(`card-${walletCardId}`)).toEqual(content);
    expect(provider.card(`card-${walletCardId}`)?.barcode).toBeNull();
    expect(repository.completions).toEqual([
      { outcome: 'SYNCED', stateHash: walletCardContentHash(content) },
    ]);
  });

  it('skips the provider when the displayed state did not change', async () => {
    const hash = walletCardContentHash(buildWalletCardContent(source));
    const repository = new MemoryRepository([claim({ syncedStateHash: hash })]);
    const metrics = await poller(
      repository,
      failing(new Error('must not be called')),
    ).processOnce();
    expect(metrics).toMatchObject({ unchanged: 1, synced: 0 });
    expect(repository.completions).toEqual([{ outcome: 'SYNCED', stateHash: hash }]);
  });

  it('retries transient and unknown outcomes with backoff, then gives up', async () => {
    const throttled = new MemoryRepository([claim({ attemptCount: 2 })]);
    await poller(
      throttled,
      failing({ outcome: 'REJECTED', retryable: true, code: 'WALLET_PROVIDER_THROTTLED' }),
    ).processOnce();
    expect(throttled.completions).toEqual([
      {
        outcome: 'RETRY',
        code: 'WALLET_PROVIDER_THROTTLED',
        retryAt: new Date(fixedNow.getTime() + 120_000),
      },
    ]);

    const thrown = new MemoryRepository([claim()]);
    await poller(thrown, failing(new Error('socket hang up'))).processOnce();
    expect(thrown.completions[0]).toMatchObject({
      outcome: 'RETRY',
      code: 'WALLET_TRANSPORT_FAILED',
    });

    const exhausted = new MemoryRepository([
      claim({ attemptCount: maximumWalletCardSyncAttempts - 1 }),
    ]);
    await poller(exhausted, failing({ outcome: 'UNKNOWN', code: 'WALLET_HTTP_503' })).processOnce();
    expect(exhausted.completions).toEqual([{ outcome: 'FAILED', code: 'WALLET_HTTP_503' }]);
  });

  it('fails permanently on rejection, missing source or missing provider', async () => {
    const rejected = new MemoryRepository([claim()]);
    await poller(
      rejected,
      failing({ outcome: 'REJECTED', retryable: false, code: 'bad code from provider' }),
    ).processOnce();
    expect(rejected.completions).toEqual([{ outcome: 'FAILED', code: 'WALLET_PROVIDER_ERROR' }]);

    const missing = new MemoryRepository([claim()], null);
    await poller(missing, new WalletCardProviderSimulator()).processOnce();
    expect(missing.completions).toEqual([
      { outcome: 'FAILED', code: 'WALLET_CARD_SOURCE_MISSING' },
    ]);

    const apple = new MemoryRepository([claim({ provider: 'APPLE_WALLET' })]);
    await poller(apple, new WalletCardProviderSimulator('GOOGLE_WALLET')).processOnce();
    expect(apple.completions).toEqual([
      { outcome: 'FAILED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' },
    ]);

    const unavailable = new MemoryRepository([claim()], new Error('connection lost'));
    await poller(unavailable, new WalletCardProviderSimulator()).processOnce();
    expect(unavailable.completions[0]).toMatchObject({
      outcome: 'RETRY',
      code: 'WALLET_CARD_SOURCE_UNAVAILABLE',
    });
  });

  it('asks for the reward reminder when the card shows a reward, and never blocks on it (FID-88)', async () => {
    const asked: string[] = [];
    const sync = (reminders: { enqueueRewardReady(): Promise<void> }, loaded: WalletCardSource) =>
      new WalletCardSyncPoller(
        new MemoryRepository([claim()], loaded),
        new Map([['GOOGLE_WALLET', new WalletCardProviderSimulator()]]),
        { owner: 'test-worker', leaseMs: 60_000, batchSize: 1, rewardReminders: reminders },
        () => fixedNow,
      ).processOnce();
    const recording = {
      enqueueRewardReady: async () => {
        asked.push('reward');
      },
    };
    await sync(recording, { ...source, withdrawalCode: '0427' });
    expect(asked).toEqual(['reward']);
    await sync(recording, { ...source, availableUnits: 3n, withdrawalCode: '0427' });
    expect(asked).toEqual(['reward']);
    await expect(
      sync(
        {
          enqueueRewardReady: async () => {
            throw new Error('database unavailable');
          },
        },
        { ...source, withdrawalCode: '0427' },
      ),
    ).resolves.toMatchObject({ synced: 1 });
  });
});
