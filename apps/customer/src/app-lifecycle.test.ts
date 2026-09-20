import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const harness = vi.hoisted(() => ({
  api: {
    memberships: vi.fn(),
    recover: vi.fn(),
    rewardGrants: vi.fn(),
    rewards: vi.fn(),
    redemptions: vi.fn(),
    reserve: vi.fn(),
    cancelRedemption: vi.fn(),
  },
  authResult: null as Record<string, unknown> | null,
  authorizations: {
    clear: vi.fn(),
    load: vi.fn(),
    save: vi.fn(),
  },
  sessions: {
    accessToken: vi.fn(),
    completeAuthorization: vi.fn(),
    logout: vi.fn(),
    restore: vi.fn(),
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
  validateAuthorizationCallback: () => ({ code: 'code', codeVerifier: 'v'.repeat(43) }),
}));
vi.mock('./session-manager', () => ({
  CustomerSessionManager: class {
    constructor() {
      return harness.sessions;
    }
  },
}));
vi.mock('./session-storage', () => ({
  ExpoSecureCustomerAuthorizationStorage: class {
    constructor() {
      return harness.authorizations;
    }
  },
  ExpoSecureCustomerSessionStorage: class {},
}));
import App from '../App';

const customerA = session('00000000-0000-4000-8000-000000000001', 'a@example.com');
const customerB = session('00000000-0000-4000-8000-000000000002', 'b@example.com');
const membershipA = membership('00000000-0000-4000-8000-000000000011');
const membershipB = membership('00000000-0000-4000-8000-000000000012');

function session(id: string, email: string) {
  return {
    authenticatedAt: '2026-09-20T10:00:00.000Z',
    customer: {
      createdAt: '2026-09-01T10:00:00.000Z',
      emailVerifiedAt: '2026-09-01T10:00:00.000Z',
      id,
      status: 'ACTIVE' as const,
      updatedAt: '2026-09-01T10:00:00.000Z',
      verifiedEmail: email,
    },
  };
}

function membership(membershipId: string) {
  return {
    closedAt: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    membershipId,
    reactivatedAt: null,
    status: 'ACTIVE' as const,
    suspendedAt: null,
    tenantId: `10000000-0000-4000-8000-${membershipId.slice(-12)}`,
    updatedAt: '2026-09-01T10:00:00.000Z',
  };
}

function grant(name: string, grantId: string) {
  return {
    conditions: { kind: 'TERMS' as const, summary: `Condition longue ${name}` },
    costUnits: '9007199254740993',
    description: `Description longue ${name}`,
    expiresAt: null,
    grantedAt: '2026-09-20T10:00:00.000Z',
    grantId,
    name,
    rewardId: grantId.replace(/.$/u, 'a'),
    rewardVersion: 1,
    rewardVersionId: grantId.replace(/.$/u, 'b'),
    unit: 'POINTS' as const,
    validity: 'VALID' as const,
  };
}

function reward(name: string, rewardId: string) {
  return {
    conditions: { kind: 'TERMS' as const, summary: `Condition longue ${name}` },
    costUnits: '42',
    description: `Description longue ${name}`,
    insufficientUnits: false,
    name,
    rewardId,
    rewardVersionId: rewardId.replace(/.$/u, 'b'),
    stores: [],
    unit: 'POINTS' as const,
    version: 1,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function button(root: ReactTestInstance, title: string) {
  return root.findAll((node) => String(node.type) === 'Button' && node.props.title === title)[0]!;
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

async function mount() {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(React.createElement(App));
  });
  return renderer;
}

async function loadMemberships(renderer: ReactTestRenderer) {
  await press(renderer.root, 'Charger mes adhésions');
}

async function select(renderer: ReactTestRenderer, target: ReturnType<typeof membership>) {
  await press(renderer.root, `Catalogue ${target.tenantId}`);
}

describe('C10 mounted customer lifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    harness.authResult = null;
    harness.sessions.restore.mockResolvedValue(customerA);
    harness.sessions.accessToken.mockResolvedValue('access-token');
    harness.sessions.logout.mockResolvedValue(undefined);
    harness.authorizations.clear.mockResolvedValue(undefined);
    harness.authorizations.load.mockResolvedValue({
      codeVerifier: 'v'.repeat(43),
      createdAt: '2026-09-20T10:00:00.000Z',
      state: 'state',
    });
    harness.api.memberships.mockResolvedValue({
      items: [membershipA, membershipB],
      nextCursor: null,
    });
    harness.api.rewards.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.redemptions.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.reserve.mockResolvedValue({});
    harness.api.cancelRedemption.mockResolvedValue({});
  });

  it('purges Customer A immediately during a slow failed logout and starts Customer B empty', async () => {
    const logout = deferred<void>();
    harness.sessions.logout.mockReturnValue(logout.promise);
    harness.api.rewardGrants.mockResolvedValue({
      items: [grant('Droit Customer A', '20000000-0000-4000-8000-000000000001')],
      nextCursor: null,
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes avantages');
    expect(contains(renderer, 'Droit Customer A')).toBe(true);

    act(() => {
      void button(renderer.root, 'Se déconnecter').props.onPress();
    });
    expect(contains(renderer, 'Droit Customer A')).toBe(false);
    expect(contains(renderer, 'Se connecter avec AuthKit')).toBe(true);

    await act(async () => logout.reject(new Error('network unavailable')));
    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    expect(contains(renderer, 'b@example.com')).toBe(true);
    expect(contains(renderer, 'Droit Customer A')).toBe(false);
    expect(contains(renderer, membershipA.tenantId)).toBe(false);
  });

  it('reuses one durable reservation intention after a lost response', async () => {
    const item = {
      ...reward('Café réservable', '30000000-0000-4000-8000-000000000001'),
      stores: [
        {
          storeId: '40000000-0000-4000-8000-000000000001',
          storeName: 'Centre',
          mode: 'BOUNDED' as const,
          remainingQuantity: '1',
          reservedQuantity: '0',
          availableQuantity: '1',
          exhausted: false,
        },
      ],
    };
    harness.api.rewards.mockResolvedValue({ items: [item], nextCursor: null });
    harness.api.reserve.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({});
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Afficher les récompenses');
    await press(renderer.root, 'Réserver chez Centre');
    await press(renderer.root, 'Réserver chez Centre');
    expect(harness.api.reserve).toHaveBeenCalledTimes(2);
    const first = harness.api.reserve.mock.calls[0]!;
    const second = harness.api.reserve.mock.calls[1]!;
    expect(second[2].intentKey).toBe(first[2].intentKey);
    expect(second[3]).toBe(first[3]);
    expect(harness.api.redemptions).toHaveBeenCalledTimes(1);
  });

  it('ignores a C10 response that arrives after logout and Customer B login', async () => {
    const oldRequest = deferred<ReturnType<typeof page>>();
    harness.api.rewardGrants.mockReturnValueOnce(oldRequest.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await startPress(renderer.root, 'Mes avantages');
    await press(renderer.root, 'Se déconnecter');
    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await act(async () =>
      oldRequest.resolve(
        page([grant('Réponse tardive A', '20000000-0000-4000-8000-000000000002')]),
      ),
    );
    expect(contains(renderer, 'Réponse tardive A')).toBe(false);
  });

  it('keeps B when A responds late and rejects the first A in an A-B-A sequence', async () => {
    const oldA = deferred<ReturnType<typeof page>>();
    const currentB = deferred<ReturnType<typeof page>>();
    const currentA = deferred<ReturnType<typeof page>>();
    harness.api.rewardGrants
      .mockReturnValueOnce(oldA.promise)
      .mockReturnValueOnce(currentB.promise)
      .mockReturnValueOnce(currentA.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await startPress(renderer.root, 'Mes avantages');
    await select(renderer, membershipB);
    await startPress(renderer.root, 'Mes avantages');
    await act(async () =>
      currentB.resolve(page([grant('Droit B', '20000000-0000-4000-8000-000000000003')])),
    );
    await act(async () =>
      oldA.resolve(page([grant('Ancien droit A', '20000000-0000-4000-8000-000000000004')])),
    );
    expect(contains(renderer, 'Droit B')).toBe(true);
    expect(contains(renderer, 'Ancien droit A')).toBe(false);

    await select(renderer, membershipA);
    await startPress(renderer.root, 'Mes avantages');
    await act(async () =>
      currentA.resolve(page([grant('Nouveau droit A', '20000000-0000-4000-8000-000000000005')])),
    );
    expect(contains(renderer, 'Nouveau droit A')).toBe(true);
    expect(contains(renderer, 'Ancien droit A')).toBe(false);
  });

  it('ignores obsolete Membership and C08 responses after a context change', async () => {
    const oldMemberships = deferred<{ items: (typeof membershipA)[]; nextCursor: null }>();
    harness.api.memberships.mockReturnValueOnce(oldMemberships.promise);
    const renderer = await mount();
    await startPress(renderer.root, 'Charger mes adhésions');
    await press(renderer.root, 'Se déconnecter');
    await act(async () => oldMemberships.resolve({ items: [membershipA], nextCursor: null }));
    expect(contains(renderer, membershipA.tenantId)).toBe(false);

    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    harness.api.memberships.mockResolvedValue({
      items: [membershipA, membershipB],
      nextCursor: null,
    });
    await loadMemberships(renderer);

    const oldCatalogue = deferred<{ items: ReturnType<typeof reward>[]; nextCursor: null }>();
    const currentCatalogue = deferred<{ items: ReturnType<typeof reward>[]; nextCursor: null }>();
    harness.api.rewards
      .mockReturnValueOnce(oldCatalogue.promise)
      .mockReturnValueOnce(currentCatalogue.promise);
    await select(renderer, membershipA);
    await startPress(renderer.root, 'Afficher les récompenses');
    await select(renderer, membershipB);
    await startPress(renderer.root, 'Afficher les récompenses');
    await act(async () =>
      currentCatalogue.resolve({
        items: [reward('Catalogue B', '30000000-0000-4000-8000-000000000001')],
        nextCursor: null,
      }),
    );
    await act(async () =>
      oldCatalogue.resolve({
        items: [reward('Catalogue A tardif', '30000000-0000-4000-8000-000000000002')],
        nextCursor: null,
      }),
    );
    expect(contains(renderer, 'Catalogue B')).toBe(true);
    expect(contains(renderer, 'Catalogue A tardif')).toBe(false);
  });

  it('does not merge an old Membership page into the new selection', async () => {
    harness.api.rewardGrants.mockResolvedValueOnce(
      page([grant('A page 1', '20000000-0000-4000-8000-000000000006')], 'next-a'),
    );
    const oldPage = deferred<ReturnType<typeof page>>();
    harness.api.rewardGrants
      .mockReturnValueOnce(oldPage.promise)
      .mockResolvedValueOnce(page([grant('B page 1', '20000000-0000-4000-8000-000000000007')]));
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes avantages');
    await startPress(renderer.root, 'Afficher plus de droits');
    await select(renderer, membershipB);
    await press(renderer.root, 'Mes avantages');
    await act(async () =>
      oldPage.resolve(page([grant('A page 2 tardive', '20000000-0000-4000-8000-000000000008')])),
    );
    expect(contains(renderer, 'B page 1')).toBe(true);
    expect(contains(renderer, 'A page 2 tardive')).toBe(false);
  });

  it('does not let an obsolete error or finally overwrite the current request state', async () => {
    const oldRequest = deferred<ReturnType<typeof page>>();
    const currentRequest = deferred<ReturnType<typeof page>>();
    harness.api.rewardGrants
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(currentRequest.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await startPress(renderer.root, 'Mes avantages');
    await select(renderer, membershipB);
    await startPress(renderer.root, 'Mes avantages');
    await act(async () => oldRequest.reject(new Error('obsolete')));
    expect(contains(renderer, 'Vos droits sont indisponibles')).toBe(false);
    expect(button(renderer.root, 'Chargement…').props.disabled).toBe(true);
    await act(async () => currentRequest.resolve(page([])));
    expect(contains(renderer, 'Aucun droit attribué.')).toBe(true);
  });

  it('renders a single scrollable list with long grants, pagination and logout in its footer', async () => {
    const firstPage = Array.from({ length: 14 }, (_, index) =>
      grant(
        `Droit long ${index + 1}`,
        `20000000-0000-4000-8000-${String(index + 20).padStart(12, '0')}`,
      ),
    );
    const duplicate = firstPage[13]!;
    harness.api.rewardGrants
      .mockResolvedValueOnce(page(firstPage, 'next'))
      .mockResolvedValueOnce(
        page([duplicate, grant('Dernier droit', '20000000-0000-4000-8000-000000000099')]),
      );
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes avantages');

    const list = renderer.root.findByProps({ testID: 'customer-content-list' });
    expect(String(list.type)).toContain('FlatList');
    expect(list.props.data).toHaveLength(14);
    expect(list.props.initialNumToRender).toBe(6);
    expect(contains(renderer, 'Droit long 1')).toBe(true);
    expect(contains(renderer, 'Droit long 14')).toBe(true);
    expect(button(renderer.root, 'Afficher plus de droits')).toBeDefined();
    expect(button(renderer.root, 'Se déconnecter')).toBeDefined();

    await press(renderer.root, 'Afficher plus de droits');
    expect(renderer.root.findByProps({ testID: 'customer-content-list' }).props.data).toHaveLength(
      15,
    );
    expect(contains(renderer, 'Dernier droit')).toBe(true);
  });
});

function page(items: ReturnType<typeof grant>[], nextCursor: string | null = null) {
  return { items, nextCursor };
}
