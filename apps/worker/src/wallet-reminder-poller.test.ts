import {
  buildWalletCardContent,
  defaultWalletReminderSettings,
  maximumWalletReminderAttempts,
  WalletCardProviderSimulator,
  type ClaimedWalletReminder,
  type WalletCardContent,
  type WalletCardProvider,
  type WalletCardSource,
  type WalletReminderCompletion,
  type WalletReminderRepository,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { WalletReminderPoller } from './wallet-reminder-poller';

const tenantId = '00000000-0000-4000-8000-000000000001';
const walletCardId = '00000000-0000-4000-8000-000000000002';
const fixedNow = new Date('2026-12-17T10:00:00.000Z');

const source: WalletCardSource = {
  tenantId,
  walletCardId,
  membershipStatus: 'ACTIVE',
  cardRevoked: false,
  merchantName: 'Café Relance',
  programName: 'Carte café',
  mode: 'VISITS',
  availableUnits: 4n,
  nextReward: { name: 'Café offert', costUnits: 8n },
  holderDisplayName: null,
  brandColor: '#00838F',
  logoUrl: null,
  cardCode: null,
};

function reminder(overrides: Partial<ClaimedWalletReminder> = {}): ClaimedWalletReminder {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    tenantId,
    walletCardId,
    provider: 'GOOGLE_WALLET',
    kind: 'WELCOME',
    attemptCount: 0,
    createdAt: new Date(fixedNow.getTime() - 60_000),
    settings: { ...defaultWalletReminderSettings },
    lastSentAt: null,
    sentLast7Days: 0,
    lastVisitAt: null,
    timezone: 'Africa/Casablanca',
    walletConsent: false,
    merchantMessage: null,
    ...overrides,
  };
}

class MemoryRepository implements WalletReminderRepository {
  readonly completions: WalletReminderCompletion[] = [];
  readonly scans: number[] = [];
  constructor(
    private readonly claims: ClaimedWalletReminder[],
    private readonly content: WalletCardContent | null | Error = buildWalletCardContent(source),
  ) {}
  async enqueueWinbacks(input: { limit: number }) {
    this.scans.push(input.limit);
    return 2;
  }
  async enqueueBirthdays() {
    return 1;
  }
  async enqueueRewardReady() {}
  async claimDue(input: { limit: number }) {
    return this.claims.splice(0, input.limit);
  }
  async loadContent() {
    if (this.content instanceof Error) throw this.content;
    return this.content;
  }
  async complete(input: { completion: WalletReminderCompletion }) {
    this.completions.push(input.completion);
  }
}

function poller(
  repository: WalletReminderRepository,
  provider: WalletCardProvider,
  clock: () => Date = () => fixedNow,
) {
  return new WalletReminderPoller(
    repository,
    new Map([[provider.kind, provider]]),
    { owner: 'test', leaseMs: 60_000, batchSize: 10, winbackScanMs: 900_000, winbackBatchSize: 50 },
    clock,
  );
}

const answering = (result: Awaited<ReturnType<WalletCardProvider['notify']>> | Error) =>
  ({
    kind: 'GOOGLE_WALLET',
    saveLink: async () => ({ outcome: 'REJECTED', code: 'UNUSED' }),
    upsert: async () => ({ outcome: 'REJECTED', retryable: false, code: 'UNUSED' }),
    notify: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
  }) satisfies WalletCardProvider;

describe('WalletReminderPoller (FID-88)', () => {
  it('sends the welcome message with a stable id and a one-week display', async () => {
    const repository = new MemoryRepository([reminder()]);
    const provider = new WalletCardProviderSimulator();
    const metrics = await poller(repository, provider).processOnce();
    expect(metrics).toMatchObject({ enqueued: 3, claimed: 1, sent: 1 });
    expect(repository.completions).toEqual([{ outcome: 'SENT' }]);
    expect(provider.sentMessages(buildWalletCardContent(source).cardId)).toEqual([
      {
        id: 'fideleo-reminder-00000000-0000-4000-8000-0000000000aa',
        header: 'Bienvenue chez Café Relance',
        body: 'Votre carte est prête. Montrez-la à chaque passage pour cumuler vos tampons.',
        arabic: {
          header: 'مرحبًا بك في Café Relance',
          body: 'بطاقتك جاهزة. أظهرها في كل زيارة لجمع الطوابع.',
        },
        darija: {
          header: 'مرحبا بيك عند Café Relance',
          body: 'الكارط ديالك واجدة. ورّيها كل مرة تجي باش تجمع الطوابع.',
        },
        displayFrom: fixedNow,
        displayUntil: new Date('2026-12-24T10:00:00.000Z'),
      },
    ]);
  });

  it('sends the merchant text as written, only with the WALLET consent (FID-89)', async () => {
    const message = { header: 'Offre du jour', body: 'Un café offert pour deux achetés.' };
    const repository = new MemoryRepository([
      reminder({ kind: 'MERCHANT', walletConsent: true, merchantMessage: message }),
      reminder({
        id: '00000000-0000-4000-8000-0000000000bb',
        kind: 'MERCHANT',
        walletConsent: false,
        merchantMessage: message,
      }),
    ]);
    const provider = new WalletCardProviderSimulator();
    await poller(repository, provider).processOnce();
    expect(repository.completions).toEqual([
      { outcome: 'SENT' },
      { outcome: 'SKIPPED', code: 'WALLET_CONSENT_MISSING' },
    ]);
    expect(provider.sentMessages(buildWalletCardContent(source).cardId)).toEqual([
      expect.objectContaining(message),
    ]);
  });

  it('scans for absent customers at most every 15 minutes', async () => {
    const repository = new MemoryRepository([]);
    let now = fixedNow;
    const run = poller(repository, new WalletCardProviderSimulator(), () => now);
    await run.processOnce();
    now = new Date(fixedNow.getTime() + 60_000);
    await run.processOnce();
    now = new Date(fixedNow.getTime() + 900_000);
    await run.processOnce();
    expect(repository.scans).toEqual([50, 50]);
  });

  it('skips, defers or retries according to the card and the provider', async () => {
    const skipped = new MemoryRepository([reminder({ kind: 'REWARD_READY' })]);
    await poller(skipped, new WalletCardProviderSimulator()).processOnce();
    expect(skipped.completions).toEqual([
      { outcome: 'SKIPPED', code: 'WALLET_REWARD_NOT_AVAILABLE' },
    ]);

    const lastSentAt = new Date(fixedNow.getTime() - 3_600_000);
    const deferred = new MemoryRepository([reminder({ lastSentAt })]);
    await poller(deferred, new WalletCardProviderSimulator()).processOnce();
    expect(deferred.completions).toEqual([
      {
        outcome: 'RETRY',
        code: 'WALLET_REMINDER_RECENTLY_SENT',
        retryAt: new Date(lastSentAt.getTime() + 24 * 3_600_000),
      },
    ]);

    const missing = new MemoryRepository([reminder()], null);
    await poller(missing, new WalletCardProviderSimulator()).processOnce();
    expect(missing.completions).toEqual([
      { outcome: 'SKIPPED', code: 'WALLET_CARD_SOURCE_MISSING' },
    ]);

    const notSaved = new MemoryRepository([reminder()]);
    await poller(
      notSaved,
      answering({ outcome: 'REJECTED', retryable: true, code: 'WALLET_CARD_NOT_SAVED_YET' }),
    ).processOnce();
    expect(notSaved.completions).toEqual([
      {
        outcome: 'RETRY',
        code: 'WALLET_CARD_NOT_SAVED_YET',
        retryAt: new Date(fixedNow.getTime() + 300_000),
      },
    ]);

    const transport = new MemoryRepository([reminder()]);
    await poller(transport, answering(new Error('socket reset'))).processOnce();
    expect(transport.completions[0]).toMatchObject({
      outcome: 'RETRY',
      code: 'WALLET_TRANSPORT_FAILED',
    });
  });

  it('fails for good on a final refusal or after the last attempt, with a safe code', async () => {
    const refused = new MemoryRepository([reminder()]);
    await poller(
      refused,
      answering({ outcome: 'REJECTED', retryable: false, code: 'bad code with spaces' }),
    ).processOnce();
    expect(refused.completions).toEqual([{ outcome: 'FAILED', code: 'WALLET_PROVIDER_ERROR' }]);

    const exhausted = new MemoryRepository([
      reminder({ attemptCount: maximumWalletReminderAttempts - 1 }),
    ]);
    await poller(exhausted, answering({ outcome: 'UNKNOWN', code: 'X' })).processOnce();
    expect(exhausted.completions).toEqual([{ outcome: 'FAILED', code: 'X' }]);

    const unknownProvider = new MemoryRepository([reminder({ provider: 'APPLE_WALLET' })]);
    await poller(unknownProvider, new WalletCardProviderSimulator()).processOnce();
    expect(unknownProvider.completions).toEqual([
      { outcome: 'FAILED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' },
    ]);

    const unavailable = new MemoryRepository([reminder()], new Error('db down'));
    await poller(unavailable, new WalletCardProviderSimulator()).processOnce();
    expect(unavailable.completions[0]).toMatchObject({
      outcome: 'RETRY',
      code: 'WALLET_CARD_SOURCE_UNAVAILABLE',
    });
  });
});
