import {
  WalletCardAccessError,
  WalletCardProviderSimulator,
  type ActiveWalletCardRecord,
  type Customer,
  type WalletCardRepository,
  type WalletCardResolution,
  type WalletCardSource,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import {
  deriveWalletCardCode,
  hashWalletCardCode,
  IssueWalletCard,
  ResolveWalletCard,
  RevokeWalletCards,
  WALLET_CARD_RESOLUTION_TTL_MS,
} from './wallet-cards';

const now = new Date('2026-12-14T10:00:00.000Z');
const customer = { id: '6f1c2b8e-1d2a-4c3b-9e4f-5a6b7c8d9e0f' } as Customer;
const membershipId = '0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';

const source: WalletCardSource = {
  tenantId: 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d',
  walletCardId: 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e',
  membershipStatus: 'ACTIVE',
  cardRevoked: false,
  merchantName: 'Café Sync',
  programName: 'Points café',
  mode: 'POINTS',
  availableUnits: 4n,
  nextReward: { name: 'Café offert', costUnits: 10n },
  holderDisplayName: null,
  brandColor: '#00838F',
  logoUrl: null,
  cardCode: null,
};

class RecordingRepository implements WalletCardRepository {
  readonly issued: Parameters<WalletCardRepository['issue']>[0][] = [];
  readonly resolved: Parameters<WalletCardRepository['resolve']>[0][] = [];
  readonly registered: Parameters<WalletCardRepository['registerSync']>[0][] = [];
  constructor(
    private readonly resolution: WalletCardResolution | null = null,
    private readonly loaded: WalletCardSource | null = source,
  ) {}
  async loadSource() {
    return this.loaded;
  }
  async registerSync(input: Parameters<WalletCardRepository['registerSync']>[0]) {
    this.registered.push(input);
  }
  async issue(input: Parameters<WalletCardRepository['issue']>[0]) {
    this.issued.push(input);
    return { tenantId: source.tenantId, revision: 3n };
  }
  active: ActiveWalletCardRecord | null = null;
  async findActive() {
    return this.active;
  }
  async revoke() {
    return 1;
  }
  async resolve(input: Parameters<WalletCardRepository['resolve']>[0]) {
    this.resolved.push(input);
    return this.resolution;
  }
}

const dependencies = (repository: WalletCardRepository) => ({
  repository,
  newId: () => source.walletCardId,
  now: () => now,
  randomBytes: (size: number) => new Uint8Array(size).fill(0x42),
});

describe('wallet card use cases', () => {
  it('issues a base32 code and persists only its SHA-256 hash', async () => {
    const repository = new RecordingRepository();
    const issued = await new IssueWalletCard(dependencies(repository)).execute(
      customer,
      membershipId,
    );
    expect(issued.code).toMatch(/^FDC1-[A-Z2-7]{26}$/u);
    expect(issued).toMatchObject({ tenantId: source.tenantId, revision: 3n, issuedAt: now });
    expect(repository.issued).toEqual([
      {
        id: source.walletCardId,
        customerId: customer.id,
        membershipId,
        codeHash: hashWalletCardCode(issued.code),
        issuedAt: now,
      },
    ]);
    expect(JSON.stringify(repository.issued)).not.toContain(issued.code);
    expect(issued.googleWalletSaveUrl).toBeNull();
    expect(issued.appleWalletSaveUrl).toBeNull();
    expect(repository.registered).toEqual([]);
  });

  it('gives back the installed card when the customer scans the poster again (ADR-014 §10)', async () => {
    const repository = new RecordingRepository();
    const googleWallet = new WalletCardProviderSimulator('GOOGLE_WALLET');
    const codeSecret = 's'.repeat(32);
    const use = new IssueWalletCard({ ...dependencies(repository), codeSecret, googleWallet });
    const first = await use.execute(customer, membershipId);
    expect(first.code).toBe(deriveWalletCardCode(codeSecret, source.walletCardId));

    const issuedAt = new Date('2026-12-01T10:00:00.000Z');
    repository.active = {
      id: source.walletCardId,
      tenantId: source.tenantId,
      codeHash: hashWalletCardCode(first.code),
      revision: 3n,
      issuedAt,
    };
    const second = await use.execute(customer, membershipId);
    expect(second).toMatchObject({ code: first.code, issuedAt, revision: 3n });
    expect(second.googleWalletSaveUrl).toBe(first.googleWalletSaveUrl);
    expect(repository.issued).toHaveLength(1);
  });

  it('renews a card whose code cannot be derived from the current secret', async () => {
    const repository = new RecordingRepository();
    repository.active = {
      id: source.walletCardId,
      tenantId: source.tenantId,
      codeHash: hashWalletCardCode(`FDC1-${'B'.repeat(26)}`),
      revision: 3n,
      issuedAt: now,
    };
    await new IssueWalletCard({
      ...dependencies(repository),
      codeSecret: 's'.repeat(32),
    }).execute(customer, membershipId);
    expect(repository.issued).toHaveLength(1);
  });

  it('returns a Google Wallet link carrying the QR and registers the card as synchronized', async () => {
    const repository = new RecordingRepository();
    const googleWallet = new WalletCardProviderSimulator('GOOGLE_WALLET');
    const issued = await new IssueWalletCard({
      ...dependencies(repository),
      googleWallet,
    }).execute(customer, membershipId);
    expect(issued.googleWalletSaveUrl).toBe(
      `https://wallet.invalid/save/card-${source.walletCardId}`,
    );
    expect(googleWallet.card(`card-${source.walletCardId}`)?.barcode?.value).toBe(issued.code);
    expect(repository.registered).toEqual([
      {
        customerId: customer.id,
        walletCardId: source.walletCardId,
        provider: 'GOOGLE_WALLET',
        registeredAt: now,
        startSynced: true,
      },
    ]);
    expect(JSON.stringify(repository.registered)).not.toContain(issued.code);
  });

  it('adds the Apple Wallet link next to Google, and survives an Apple failure (FID-91)', async () => {
    const repository = new RecordingRepository();
    const issued = await new IssueWalletCard({
      ...dependencies(repository),
      googleWallet: new WalletCardProviderSimulator('GOOGLE_WALLET'),
      appleWallet: new WalletCardProviderSimulator('APPLE_WALLET'),
    }).execute(customer, membershipId);
    expect(issued.appleWalletSaveUrl).toBe(
      `https://wallet.invalid/save/card-${source.walletCardId}`,
    );
    expect(repository.registered.map((entry) => entry.provider)).toEqual([
      'GOOGLE_WALLET',
      'APPLE_WALLET',
    ]);

    const broken = new WalletCardProviderSimulator('APPLE_WALLET');
    broken.saveLink = async () => {
      throw new Error('Passinstance down');
    };
    const degraded = await new IssueWalletCard({
      ...dependencies(new RecordingRepository()),
      googleWallet: new WalletCardProviderSimulator('GOOGLE_WALLET'),
      appleWallet: broken,
    }).execute(customer, membershipId);
    expect(degraded.googleWalletSaveUrl).not.toBeNull();
    expect(degraded.appleWalletSaveUrl).toBeNull();
  });

  it('still issues the card when no link can be produced', async () => {
    const repository = new RecordingRepository(null, null);
    const issued = await new IssueWalletCard({
      ...dependencies(repository),
      googleWallet: new WalletCardProviderSimulator('GOOGLE_WALLET'),
    }).execute(customer, membershipId);
    expect(issued.googleWalletSaveUrl).toBeNull();
  });

  it('registers the card before reading the state put in the link', async () => {
    const order: string[] = [];
    const repository = new RecordingRepository();
    const tracked: WalletCardRepository = {
      issue: (input) => repository.issue(input),
      findActive: () => repository.findActive(),
      revoke: () => repository.revoke(),
      resolve: (input) => repository.resolve(input),
      registerSync: async (input) => {
        order.push('register');
        await repository.registerSync(input);
      },
      loadSource: async () => {
        order.push('load');
        return repository.loadSource();
      },
    };
    await new IssueWalletCard({
      ...dependencies(tracked),
      googleWallet: new WalletCardProviderSimulator('GOOGLE_WALLET'),
    }).execute(customer, membershipId);
    expect(order).toEqual(['register', 'load']);
  });

  it('normalizes a typed code and bounds the resolution context', async () => {
    const resolution = {
      resolutionId: source.walletCardId,
      membershipId,
      membershipStatus: 'ACTIVE' as const,
      expiresAt: new Date(now.getTime() + WALLET_CARD_RESOLUTION_TTL_MS),
    };
    const repository = new RecordingRepository(resolution);
    const code = `FDC1-${'B'.repeat(26)}`;
    await expect(
      new ResolveWalletCard(dependencies(repository)).execute({
        code: ` ${code.toLowerCase()} `,
        tenantId: 't',
        storeId: 's',
        staffMembershipId: 'm',
      }),
    ).resolves.toEqual(resolution);
    expect(repository.resolved[0]).toMatchObject({
      codeHash: hashWalletCardCode(code),
      expiresAt: new Date(now.getTime() + 180_000),
    });
  });

  it('shares one error for malformed and unknown codes', async () => {
    const repository = new RecordingRepository(null);
    const resolve = new ResolveWalletCard(dependencies(repository));
    const input = { tenantId: 't', storeId: 's', staffMembershipId: 'm' };
    await expect(resolve.execute({ ...input, code: 'FDC1-short' })).rejects.toMatchObject({
      code: 'WALLET_CARD_CODE_INVALID',
    });
    expect(repository.resolved).toHaveLength(0);
    await expect(
      resolve.execute({ ...input, code: `FDC1-${'C'.repeat(26)}` }),
    ).rejects.toBeInstanceOf(WalletCardAccessError);
  });

  it('revokes through the repository with the current time', async () => {
    await expect(
      new RevokeWalletCards(dependencies(new RecordingRepository())).execute(
        customer,
        membershipId,
      ),
    ).resolves.toBe(1);
  });
});
