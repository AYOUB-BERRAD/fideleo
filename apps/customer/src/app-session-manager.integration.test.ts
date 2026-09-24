import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native-qrcode-svg', () => ({
  default: function MockQrCode() {
    return null;
  },
}));

const harness = vi.hoisted(() => ({
  api: {
    current: vi.fn(),
    exchange: vi.fn(),
    memberships: vi.fn(),
    merchants: vi.fn(),
    join: vi.fn(),
    issueQrToken: vi.fn(),
    recover: vi.fn(),
    refresh: vi.fn(),
    revoke: vi.fn(),
    rewardGrants: vi.fn(),
    rewards: vi.fn(),
  },
  authResult: null as Record<string, unknown> | null,
  authorizations: {
    clear: vi.fn(),
    load: vi.fn(),
    save: vi.fn(),
  },
  storage: {
    value: null as {
      accessToken: string;
      expiresAt: string;
      refreshToken: string;
    } | null,
    async clear() {
      this.value = null;
    },
    async load() {
      return this.value;
    },
    async save(session: { accessToken: string; expiresAt: string; refreshToken: string }) {
      this.value = session;
    },
  },
}));

vi.mock('expo-auth-session', () => ({
  CodeChallengeMethod: { S256: 'S256' },
  ResponseType: { Code: 'code' },
  makeRedirectUri: () => 'fideleo://callback',
  useAuthRequest: () => [
    { codeVerifier: 'v'.repeat(43), state: 'state' },
    harness.authResult,
    vi.fn(),
  ],
}));

vi.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: vi.fn() }));
vi.mock('./api', () => ({
  GeneratedCustomerApi: class {
    constructor() {
      return harness.api;
    }
  },
}));
vi.mock('./config', () => ({
  readCustomerAuthConfig: () => ({
    apiBaseUrl: 'http://api.test/v1',
    clientId: 'client',
    issuer: 'https://issuer.test',
  }),
}));
vi.mock('./oauth', () => ({
  createCustomerRedirectUri: () => 'fideleo://callback',
  validateAuthorizationCallback: () => ({ code: 'code-b', codeVerifier: 'b'.repeat(43) }),
}));
vi.mock('./session-storage', () => ({
  ExpoSecureCustomerAuthorizationStorage: class {
    constructor() {
      return harness.authorizations;
    }
  },
  ExpoSecureCustomerSessionStorage: class {
    constructor() {
      return harness.storage;
    }
  },
  ExpoSecureCustomerRedemptionIntentStorage: class {
    async load() {
      return null;
    }
    async save() {}
    async clear() {}
  },
}));
import App from '../App';

const sessionA = {
  accessToken: 'access-a',
  expiresAt: '2099-09-20T10:00:00.000Z',
  refreshToken: 'refresh-a',
};
const expiredSessionA = { ...sessionA, expiresAt: '2020-09-20T10:00:00.000Z' };
const sessionB = {
  accessToken: 'access-b',
  expiresAt: '2099-09-20T10:00:00.000Z',
  refreshToken: 'refresh-b',
};
const customerA = customer('00000000-0000-4000-8000-000000000001', 'a@example.test');
const customerB = customer('00000000-0000-4000-8000-000000000002', 'b@example.test');

function customer(id: string, verifiedEmail: string) {
  return {
    authenticatedAt: null,
    customer: {
      createdAt: '2026-09-01T10:00:00.000Z',
      emailVerifiedAt: '2026-09-01T10:00:00.000Z',
      id,
      status: 'ACTIVE' as const,
      updatedAt: '2026-09-01T10:00:00.000Z',
      verifiedEmail,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function button(root: ReactTestInstance, title: string) {
  return root.findAll(
    (node) =>
      (String(node.type) === 'Button' && node.props.title === title) ||
      (String(node.type) === 'Pressable' && node.props.accessibilityLabel === title),
  )[0]!;
}

function press(root: ReactTestInstance, title: string) {
  return act(async () => {
    await button(root, title).props.onPress();
  });
}

function startPress(root: ReactTestInstance, title: string) {
  return act(async () => {
    void button(root, title).props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function contains(renderer: ReactTestRenderer, value: string) {
  return JSON.stringify(renderer.toJSON()).includes(value);
}

describe('mounted Customer app with the real session manager', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    harness.authResult = null;
    harness.storage.value = { ...sessionA };
    harness.api.current.mockResolvedValue(customerA);
    harness.api.exchange.mockResolvedValue({ customer: customerB.customer, session: sessionB });
    harness.api.revoke.mockResolvedValue(undefined);
    harness.api.recover.mockResolvedValue(undefined);
    harness.api.memberships.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.merchants.mockResolvedValue({ items: [], nextCursor: null });
    harness.authorizations.clear.mockResolvedValue(undefined);
    harness.authorizations.load.mockResolvedValue({
      codeVerifier: 'b'.repeat(43),
      createdAt: '2026-09-20T10:00:00.000Z',
      state: 'state',
    });
  });

  it('keeps Customer B persisted and visible when Customer A refresh completes late', async () => {
    const refreshA = deferred<{
      customer: (typeof customerA)['customer'];
      session: typeof sessionA;
    }>();
    harness.api.refresh.mockReturnValueOnce(refreshA.promise);
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(React.createElement(App));
    });
    expect(contains(renderer, 'a@example.test')).toBe(true);

    harness.storage.value = { ...expiredSessionA };
    await startPress(renderer.root, 'Actualiser mes fidélités');
    await vi.waitFor(() =>
      expect(harness.api.refresh).toHaveBeenCalledWith({ refreshToken: 'refresh-a' }),
    );

    await press(renderer.root, 'Se déconnecter');
    await vi.waitFor(() => expect(harness.storage.value).toBeNull());
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await vi.waitFor(() => expect(contains(renderer, 'b@example.test')).toBe(true));
    expect(harness.storage.value).toEqual(sessionB);

    await act(async () =>
      refreshA.resolve({ customer: customerA.customer, session: { ...sessionA } }),
    );
    expect(harness.storage.value).toEqual(sessionB);
    expect(contains(renderer, 'a@example.test')).toBe(false);

    await vi.waitFor(() =>
      expect(harness.api.memberships).toHaveBeenLastCalledWith('access-b', undefined),
    );
    expect(contains(renderer, 'a@example.test')).toBe(false);
  });
});
