import {
  StoreTerminalError,
  type ActivatedStoreTerminal,
  type AuthenticatedStoreTerminal,
  type StoreTerminal,
  type StoreTerminalRepository,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import {
  ActivateStoreTerminal,
  AuthenticateStoreTerminal,
  CreateStoreTerminal,
  hashStoreTerminalSecret,
  RevokeStoreTerminal,
} from './store-terminals';

const now = new Date('2026-12-15T12:00:00.000Z');
const tenantId = 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d';
const storeId = 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e';

class RecordingRepository implements StoreTerminalRepository {
  readonly created: Parameters<StoreTerminalRepository['create']>[0][] = [];
  readonly activations: Parameters<StoreTerminalRepository['activate']>[0][] = [];
  readonly authentications: Parameters<StoreTerminalRepository['authenticate']>[0][] = [];
  readonly revocations: Parameters<StoreTerminalRepository['revoke']>[0][] = [];
  activationResult: ActivatedStoreTerminal | null = {
    terminalId: 't1',
    tenantId,
    storeId,
    label: 'Comptoir',
    tenantName: 'Café Atlas',
    storeName: 'Gauthier',
    activatedAt: now,
  };

  create(input: Parameters<StoreTerminalRepository['create']>[0]): Promise<StoreTerminal> {
    this.created.push(input);
    return Promise.resolve({
      id: input.terminalId,
      tenantId: input.tenantId,
      storeId: input.storeId,
      staffMembershipId: input.staffMembershipId,
      label: input.label,
      status: 'PENDING',
      activationExpiresAt: input.activationExpiresAt,
      createdAt: input.now,
      activatedAt: null,
      lastSeenAt: null,
      revokedAt: null,
    });
  }

  list(): Promise<readonly StoreTerminal[]> {
    return Promise.resolve([]);
  }

  revoke(input: Parameters<StoreTerminalRepository['revoke']>[0]): Promise<boolean> {
    this.revocations.push(input);
    return Promise.resolve(true);
  }

  activate(
    input: Parameters<StoreTerminalRepository['activate']>[0],
  ): Promise<ActivatedStoreTerminal | null> {
    this.activations.push(input);
    return Promise.resolve(this.activationResult);
  }

  authenticate(
    input: Parameters<StoreTerminalRepository['authenticate']>[0],
  ): Promise<AuthenticatedStoreTerminal | null> {
    this.authentications.push(input);
    return Promise.resolve({
      terminalId: 't1',
      tenantId,
      storeId,
      label: 'Comptoir',
      activatedAt: now,
    });
  }
}

function dependencies(repository: RecordingRepository) {
  let id = 0;
  let fill = 0;
  return {
    repository,
    newId: () => `id-${++id}`,
    now: () => now,
    randomBytes: (size: number) => new Uint8Array(size).fill(++fill),
  };
}

describe('FID-80 store terminal use cases', () => {
  it('creates a terminal with one-time link and code, storing only their hashes', async () => {
    const repository = new RecordingRepository();
    const created = await new CreateStoreTerminal(dependencies(repository)).execute({
      tenantId,
      storeId,
      label: '  Comptoir ',
      creatorMembershipId: 'owner-1',
      requestId: 'request-1',
    });
    expect(created.activationToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(created.activationCode).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/u);
    expect(created.activationExpiresAt).toEqual(new Date('2026-12-16T12:00:00.000Z'));
    const record = repository.created[0]!;
    expect(record.label).toBe('Comptoir');
    expect(record.activationTokenHash).toBe(hashStoreTerminalSecret(created.activationToken));
    expect(record.activationCodeHash).toBe(
      hashStoreTerminalSecret(created.activationCode.replace('-', '')),
    );
    expect(JSON.stringify(record)).not.toContain(created.activationToken);
  });

  it('activates by link or by typed code and returns a credential once', async () => {
    const repository = new RecordingRepository();
    const activate = new ActivateStoreTerminal(dependencies(repository));
    const token = 'B'.repeat(43);
    const byLink = await activate.execute({ activationToken: token });
    expect(byLink.credential).toMatch(/^fdt_[A-Za-z0-9_-]{43}$/u);
    expect(repository.activations[0]).toMatchObject({
      activationTokenHash: hashStoreTerminalSecret(token),
      activationCodeHash: null,
      credentialHash: hashStoreTerminalSecret(byLink.credential),
    });

    await activate.execute({ activationCode: 'ab7k-2qx9' });
    expect(repository.activations[1]).toMatchObject({
      activationTokenHash: null,
      activationCodeHash: hashStoreTerminalSecret('AB7K2QX9'),
    });
  });

  it('answers every activation failure with the same error', async () => {
    const repository = new RecordingRepository();
    const activate = new ActivateStoreTerminal(dependencies(repository));
    for (const input of [
      {},
      { activationToken: 'short' },
      { activationCode: 'AB7K-2QXU' },
      { activationToken: 'B'.repeat(43), activationCode: 'AB7K-2QX9' },
    ]) {
      await expect(activate.execute(input)).rejects.toMatchObject({
        code: 'STORE_TERMINAL_ACTIVATION_INVALID',
      });
    }
    expect(repository.activations).toHaveLength(0);

    repository.activationResult = null;
    await expect(activate.execute({ activationCode: 'AB7K-2QX9' })).rejects.toBeInstanceOf(
      StoreTerminalError,
    );
  });

  it('authenticates only well-formed credentials, by hash', async () => {
    const repository = new RecordingRepository();
    const authenticate = new AuthenticateStoreTerminal(dependencies(repository));
    expect(await authenticate.execute('not-a-credential')).toBeNull();
    expect(repository.authentications).toHaveLength(0);
    const credential = `fdt_${'C'.repeat(43)}`;
    expect(await authenticate.execute(credential)).toMatchObject({ terminalId: 't1' });
    expect(repository.authentications[0]).toEqual({
      credentialHash: hashStoreTerminalSecret(credential),
      now,
    });
  });

  it('revokes with an audit id and the current time', async () => {
    const repository = new RecordingRepository();
    await new RevokeStoreTerminal(dependencies(repository)).execute({
      tenantId,
      terminalId: 't1',
      actorMembershipId: 'owner-1',
      requestId: 'request-1',
    });
    expect(repository.revocations[0]).toMatchObject({ auditId: 'id-1', now });
  });
});
