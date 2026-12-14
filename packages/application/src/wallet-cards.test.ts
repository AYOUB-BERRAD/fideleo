import {
  WalletCardAccessError,
  type Customer,
  type WalletCardRepository,
  type WalletCardResolution,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import {
  hashWalletCardCode,
  IssueWalletCard,
  ResolveWalletCard,
  RevokeWalletCards,
  WALLET_CARD_RESOLUTION_TTL_MS,
} from './wallet-cards';

const now = new Date('2026-12-14T10:00:00.000Z');
const customer = { id: '6f1c2b8e-1d2a-4c3b-9e4f-5a6b7c8d9e0f' } as Customer;
const membershipId = '0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';

class RecordingRepository implements WalletCardRepository {
  readonly issued: Parameters<WalletCardRepository['issue']>[0][] = [];
  readonly resolved: Parameters<WalletCardRepository['resolve']>[0][] = [];
  constructor(private readonly resolution: WalletCardResolution | null = null) {}
  async issue(input: Parameters<WalletCardRepository['issue']>[0]) {
    this.issued.push(input);
    return { tenantId: 'tenant', revision: 3n };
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
  newId: () => 'id-1',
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
    expect(issued).toMatchObject({ tenantId: 'tenant', revision: 3n, issuedAt: now });
    expect(repository.issued).toEqual([
      {
        id: 'id-1',
        customerId: customer.id,
        membershipId,
        codeHash: hashWalletCardCode(issued.code),
        issuedAt: now,
      },
    ]);
    expect(JSON.stringify(repository.issued)).not.toContain(issued.code);
  });

  it('normalizes a typed code and bounds the resolution context', async () => {
    const resolution = {
      resolutionId: 'id-1',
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
