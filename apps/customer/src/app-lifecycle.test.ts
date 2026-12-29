import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { BackHandler, Linking } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import type * as CustomerApiModule from './api';

vi.mock('react-native-qrcode-svg', () => ({
  default: function MockQrCode() {
    return null;
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const harness = vi.hoisted(() => ({
  api: {
    memberships: vi.fn(),
    merchants: vi.fn(),
    publicDirectory: vi.fn(),
    join: vi.fn(),
    loyalty: vi.fn(),
    challenges: vi.fn(),
    streaks: vi.fn(),
    issueQrToken: vi.fn(),
    recover: vi.fn(),
    rewardGrants: vi.fn(),
    rewards: vi.fn(),
    redemptions: vi.fn(),
    reserve: vi.fn(),
    cancelRedemption: vi.fn(),
    consentPolicies: vi.fn(),
    consents: vi.fn(),
    recordConsent: vi.fn(),
    requestExport: vi.fn(),
    downloadExport: vi.fn(),
    closeAccount: vi.fn(),
    eraseAccount: vi.fn(),
  },
  authResult: null as Record<string, unknown> | null,
  authorizations: {
    clear: vi.fn(),
    load: vi.fn(),
    save: vi.fn(),
  },
  redemptionIntents: {
    clear: vi.fn(),
    load: vi.fn(),
    save: vi.fn(),
  },
  sessions: {
    accessToken: vi.fn(),
    completeAuthorization: vi.fn(),
    logout: vi.fn(),
    reconcileAfterUncertainLifecycle: vi.fn(),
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
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof CustomerApiModule>();
  return {
    ...actual,
    GeneratedCustomerApi: class {
      constructor() {
        return harness.api;
      }
    },
  };
});
vi.mock('./notification-permissions', () => ({
  readNotificationPermission: vi.fn().mockResolvedValue('DENIED'),
  requestNotificationPermission: vi.fn().mockResolvedValue('DENIED'),
}));
vi.mock('./config', () => ({
  readCustomerAuthConfig: () => ({
    apiBaseUrl: 'http://api.test/v1',
    clientId: 'client',
    issuer: 'https://issuer.test',
  }),
}));
vi.mock('./oauth', () => ({
  createCustomerRedirectUri: () => 'fideleo://auth/callback',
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
  ExpoSecureCustomerRedemptionIntentStorage: class {
    constructor() {
      return harness.redemptionIntents;
    }
  },
}));
import App from '../App';
import { CustomerApiError } from './api';
import {
  readNotificationPermission,
  requestNotificationPermission,
} from './notification-permissions';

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

function merchant(name: string, member: ReturnType<typeof membership>) {
  return {
    tenantId: member.tenantId,
    name,
    programId: member.membershipId.replace(/.$/u, '3'),
    programName: `Programme ${name}`,
    unit: 'POINTS' as const,
    stores: [],
    membershipId: member.membershipId,
    membershipStatus: member.status,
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
    consumed: false,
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

function loyaltyResponse(membershipId: string, balance = '9007199254740993') {
  return {
    membershipId,
    membershipStatus: 'ACTIVE' as const,
    programName: 'Programme Fidélité',
    programStatus: 'ACTIVE' as const,
    unit: 'POINTS' as const,
    balance,
    available: balance,
    debt: '0',
    activeHolds: '0',
    asOf: '2026-09-24T10:00:00.000Z',
    history: { items: [], nextCursor: null },
  };
}

function reservedResponse(overrides: Record<string, unknown> = {}) {
  return {
    cancelledAt: null,
    conditions: { kind: 'ALWAYS' as const },
    costUnits: '42',
    description: 'Réservation',
    expiredAt: null,
    fulfilledAt: null,
    fulfillmentNonce: '0123456789abcdefghijklmnopqrstuv',
    expiresAt: '2099-09-20T10:10:00.000Z',
    grantId: null,
    redemptionId: '50000000-0000-4000-8000-000000000001',
    reservedAt: '2099-09-20T10:00:00.000Z',
    revision: '1',
    rewardId: '30000000-0000-4000-8000-000000000001',
    rewardName: 'Café',
    rewardVersion: 1,
    rewardVersionId: '30000000-0000-4000-8000-00000000000b',
    status: 'RESERVED' as const,
    storeId: '40000000-0000-4000-8000-000000000001',
    storeName: 'Centre',
    unit: 'POINTS' as const,
    ...overrides,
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

function containsText(root: ReactTestInstance, value: string) {
  return root
    .findAll((node) => String(node.type) === 'Text')
    .some((node) =>
      node.children
        .filter((child) => typeof child === 'string')
        .join('')
        .includes(value),
    );
}

async function mount() {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(React.createElement(App));
  });
  return renderer;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function loadMemberships(renderer: ReactTestRenderer) {
  await vi.waitFor(() =>
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          node.props.testID === `membership-${membershipA.membershipId}`,
      ),
    ).toHaveLength(1),
  );
}

async function select(renderer: ReactTestRenderer, target: ReturnType<typeof membership>) {
  const control = renderer.root.find(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.props.testID === `membership-${target.membershipId}`,
  );
  await act(async () => control.props.onPress());
}

describe('C10 mounted customer lifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    harness.authResult = null;
    harness.sessions.restore.mockResolvedValue(customerA);
    harness.sessions.accessToken.mockResolvedValue('access-token');
    harness.sessions.logout.mockResolvedValue(undefined);
    harness.sessions.reconcileAfterUncertainLifecycle.mockResolvedValue({
      status: 'ACTIVE',
      session: customerA,
    });
    harness.authorizations.clear.mockResolvedValue(undefined);
    harness.authorizations.load.mockResolvedValue({
      codeVerifier: 'v'.repeat(43),
      createdAt: '2026-09-20T10:00:00.000Z',
      state: 'state',
    });
    harness.redemptionIntents.load.mockResolvedValue(null);
    harness.redemptionIntents.save.mockResolvedValue(undefined);
    harness.redemptionIntents.clear.mockResolvedValue(undefined);
    harness.api.memberships.mockResolvedValue({
      items: [membershipA, membershipB],
      nextCursor: null,
    });
    harness.api.merchants.mockResolvedValue({
      items: [merchant('Enseigne A', membershipA), merchant('Enseigne B', membershipB)],
      nextCursor: null,
    });
    harness.api.join.mockResolvedValue(membershipA);
    harness.api.loyalty.mockImplementation((_accessToken: string, membershipId: string) =>
      Promise.resolve(loyaltyResponse(membershipId)),
    );
    harness.api.issueQrToken.mockResolvedValue({
      token: ['0123456789', 'abcdefghijklmnopqrstuv'].join(''),
      expiresAt: '2099-09-20T10:01:00.000Z',
    });
    harness.api.rewards.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.redemptions.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.reserve.mockResolvedValue(reservedResponse());
    harness.api.cancelRedemption.mockResolvedValue({});
    harness.api.consentPolicies.mockResolvedValue({
      items: [
        {
          channel: 'EMAIL',
          version: 'email-marketing-v1',
          text: 'Texte marketing serveur.',
        },
      ],
    });
    harness.api.consents.mockResolvedValue({ items: [] });
    harness.api.recordConsent.mockResolvedValue({
      channel: 'EMAIL',
      decision: 'DENIED',
      policyVersion: 'email-marketing-v1',
      recordedAt: '2026-09-24T12:00:00.000Z',
    });
    harness.api.requestExport.mockResolvedValue({
      exportId: '70000000-0000-4000-8000-000000000001',
      downloadUrl: '/v1/me/exports/70000000-0000-4000-8000-000000000001',
      expiresAt: '2026-09-24T12:10:00.000Z',
    });
    harness.api.downloadExport.mockResolvedValue({
      schemaVersion: 1,
      exportedAt: '2026-09-24T12:00:00.000Z',
      customer: { ...customerA.customer, closedAt: null },
      memberships: [],
    });
    harness.api.closeAccount.mockResolvedValue(undefined);
    harness.api.eraseAccount.mockResolvedValue(undefined);
    vi.mocked(readNotificationPermission).mockResolvedValue('DENIED');
    vi.mocked(requestNotificationPermission).mockResolvedValue('DENIED');
    vi.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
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
    expect(contains(renderer, 'Se connecter')).toBe(true);

    harness.api.memberships.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.merchants.mockResolvedValue({ items: [], nextCursor: null });
    await act(async () => logout.reject(new Error('network unavailable')));
    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    expect(contains(renderer, 'b@example.com')).toBe(true);
    expect(contains(renderer, 'Droit Customer A')).toBe(false);
    expect(contains(renderer, membershipA.tenantId)).toBe(false);
  });

  it('keeps the customer signed in without network and restores the session on retry', async () => {
    harness.sessions.restore.mockRejectedValueOnce(new TypeError('Network request failed'));
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Pas de réponse du serveur')).toBe(true));
    expect(contains(renderer, 'Se connecter')).toBe(false);
    await press(renderer.root, 'Réessayer');
    await vi.waitFor(() => expect(contains(renderer, 'a@example.com')).toBe(true));
    expect(harness.sessions.logout).not.toHaveBeenCalled();
  });

  it('shows the cards even when the merchant directory is unavailable', async () => {
    harness.api.merchants.mockRejectedValue(new Error('directory unavailable'));
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Vos fidélités sont à jour.')).toBe(true));
    expect(contains(renderer, 'Impossible de charger vos fidélités')).toBe(false);
  });

  it('goes up one screen with the Android back button and leaves only from home', async () => {
    const back = () => {
      let handled = false;
      act(() => {
        handled = (BackHandler as unknown as { press(): boolean }).press();
      });
      return handled;
    };
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Voir l’historique');
    expect(back()).toBe(true);
    expect(contains(renderer, 'Voir l’historique')).toBe(true);
    expect(back()).toBe(true);
    expect(contains(renderer, 'Voir l’historique')).toBe(false);
    expect(back()).toBe(false);
  });

  it('shows C06 server position and paginates C07 with adjustment provenance', async () => {
    const adjustment = {
      ledgerEntryId: '60000000-0000-4000-8000-000000000001',
      entryKind: 'DEBIT' as const,
      quantity: '-3',
      occurredAt: '2026-09-24T09:30:00.000Z',
      recordedAt: '2026-09-24T09:30:01.000Z',
      source: {
        kind: 'ADJUSTMENT' as const,
        adjustmentId: '61000000-0000-4000-8000-000000000001',
        adjustmentKind: 'RETURN' as const,
        activityId: '62000000-0000-4000-8000-000000000001',
        activityKind: 'PURCHASE' as const,
        activityOccurredAt: '2026-09-24T09:00:00.000Z',
        originalQuantity: '10',
        storeId: '63000000-0000-4000-8000-000000000001',
        storeName: 'Centre Alpha',
      },
    };
    harness.api.loyalty
      .mockResolvedValueOnce({
        membershipId: membershipA.membershipId,
        membershipStatus: 'ACTIVE',
        programName: 'Programme Alpha',
        programStatus: 'ACTIVE',
        unit: 'POINTS',
        balance: '-20',
        available: '0',
        debt: '20',
        activeHolds: '0',
        asOf: '2026-09-24T10:00:00.000Z',
        history: { items: [adjustment], nextCursor: 'page-2' },
      })
      .mockResolvedValueOnce({
        membershipId: membershipA.membershipId,
        membershipStatus: 'ACTIVE',
        programName: 'Programme Alpha',
        programStatus: 'ACTIVE',
        unit: 'POINTS',
        balance: '-20',
        available: '0',
        debt: '20',
        activeHolds: '0',
        asOf: '2026-09-24T10:00:01.000Z',
        history: {
          items: [{ ...adjustment, ledgerEntryId: adjustment.ledgerEntryId.replace(/1$/u, '2') }],
          nextCursor: null,
        },
      });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await vi.waitFor(() => expect(containsText(renderer.root, 'Solde : -20 points')).toBe(true));
    expect(containsText(renderer.root, 'À combler par vos prochains passages : 20 points')).toBe(
      true,
    );
    await press(renderer.root, 'Voir l’historique');
    expect(containsText(renderer.root, 'Retour de l’activité')).toBe(true);
    expect(containsText(renderer.root, 'Source : activité achat')).toBe(true);
    await press(renderer.root, 'Afficher plus');
    expect(renderer.root.findAllByProps({ accessibilityRole: 'header' }).length).toBeGreaterThan(1);
    expect(harness.api.loyalty).toHaveBeenLastCalledWith(
      'access-token',
      membershipA.membershipId,
      'page-2',
    );
  });

  it('uses the loyalty response re-read after fulfillment instead of subtracting locally', async () => {
    harness.api.loyalty
      .mockResolvedValueOnce({
        membershipId: membershipA.membershipId,
        membershipStatus: 'ACTIVE',
        programName: 'Programme Alpha',
        programStatus: 'ACTIVE',
        unit: 'POINTS',
        balance: '100',
        available: '70',
        debt: '0',
        activeHolds: '30',
        asOf: '2026-09-24T10:00:00.000Z',
        history: { items: [], nextCursor: null },
      })
      .mockResolvedValueOnce({
        membershipId: membershipA.membershipId,
        membershipStatus: 'ACTIVE',
        programName: 'Programme Alpha',
        programStatus: 'ACTIVE',
        unit: 'POINTS',
        balance: '85',
        available: '85',
        debt: '0',
        activeHolds: '0',
        asOf: '2026-09-24T10:05:00.000Z',
        history: { items: [], nextCursor: null },
      });
    harness.api.redemptions.mockResolvedValue({
      items: [reservedResponse({ status: 'FULFILLED', redemptionState: 'FULFILLED' })],
      nextCursor: null,
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes réservations');
    await press(renderer.root, 'Retour à ma fidélité');
    expect(containsText(renderer.root, 'Solde : 85 points')).toBe(true);
    expect(containsText(renderer.root, 'Solde : 70 points')).toBe(false);
  });

  it('hides a stale position after fulfillment until the Loyalty refresh succeeds', async () => {
    harness.api.loyalty
      .mockResolvedValueOnce({
        ...loyaltyResponse(membershipA.membershipId, '100'),
        available: '70',
        activeHolds: '30',
      })
      .mockRejectedValueOnce(new Error('loyalty network unavailable'))
      .mockResolvedValueOnce(loyaltyResponse(membershipA.membershipId, '85'));
    harness.api.redemptions.mockResolvedValue({
      items: [reservedResponse({ status: 'FULFILLED', redemptionState: 'FULFILLED' })],
      nextCursor: null,
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);

    await press(renderer.root, 'Mes réservations');
    expect(containsText(renderer.root, 'Réservation remise')).toBe(true);
    expect(containsText(renderer.root, 'Réservation à jour. Solde à actualiser.')).toBe(true);
    await press(renderer.root, 'Retour à ma fidélité');
    expect(containsText(renderer.root, 'Solde : 100 points')).toBe(false);
    expect(containsText(renderer.root, 'Votre solde a peut-être changé. Actualisez-le.')).toBe(
      true,
    );

    await press(renderer.root, 'Actualiser');
    expect(containsText(renderer.root, 'Solde : 85 points')).toBe(true);
    expect(containsText(renderer.root, 'Solde : 70 points')).toBe(false);
    expect(contains(renderer, 'solde a peut-être changé')).toBe(false);
  });

  it('does not present pre-reservation availability after the Loyalty refresh fails', async () => {
    const item = {
      ...reward('Café avec hold', '30000000-0000-4000-8000-000000000001'),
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
    harness.api.loyalty
      .mockResolvedValueOnce(loyaltyResponse(membershipA.membershipId, '100'))
      .mockRejectedValueOnce(new Error('loyalty network unavailable'))
      .mockResolvedValueOnce({
        ...loyaltyResponse(membershipA.membershipId, '100'),
        available: '70',
        activeHolds: '30',
      });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Afficher les récompenses');
    await press(renderer.root, 'Réserver chez Centre');
    await press(renderer.root, 'Retour à ma fidélité');

    expect(containsText(renderer.root, 'Disponible : 100 points')).toBe(false);
    expect(contains(renderer, 'solde a peut-être changé')).toBe(true);
    await press(renderer.root, 'Actualiser');
    expect(containsText(renderer.root, 'Solde : 100 points')).toBe(true);
    expect(containsText(renderer.root, 'Disponible : 70 points')).toBe(true);
    expect(containsText(renderer.root, 'Réservé : 30 points')).toBe(true);
  });

  it('keeps Loyalty freshness scoped to the current Customer and Membership', async () => {
    const lateA = deferred<ReturnType<typeof loyaltyResponse>>();
    harness.api.loyalty
      .mockResolvedValueOnce(loyaltyResponse(membershipA.membershipId, '100'))
      .mockRejectedValueOnce(new Error('loyalty network unavailable'))
      .mockReturnValueOnce(lateA.promise)
      .mockResolvedValueOnce(loyaltyResponse(membershipB.membershipId, '222'));
    harness.api.redemptions.mockResolvedValue({
      items: [reservedResponse({ status: 'FULFILLED', redemptionState: 'FULFILLED' })],
      nextCursor: null,
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes réservations');
    await press(renderer.root, 'Retour à ma fidélité');
    expect(contains(renderer, 'solde a peut-être changé')).toBe(true);

    await startPress(renderer.root, 'Actualiser');
    await press(renderer.root, 'Retour à l’accueil');
    await select(renderer, membershipB);
    await vi.waitFor(() => expect(containsText(renderer.root, 'Solde : 222 points')).toBe(true));
    await act(async () => lateA.resolve(loyaltyResponse(membershipA.membershipId, '111')));

    expect(containsText(renderer.root, 'Solde : 222 points')).toBe(true);
    expect(containsText(renderer.root, 'Solde : 111 points')).toBe(false);
    expect(contains(renderer, 'solde a peut-être changé')).toBe(false);
  });

  it('ignores a late C06 response after switching from Membership A to B', async () => {
    const oldA = deferred<ReturnType<typeof loyaltyResponse>>();
    harness.api.loyalty
      .mockReturnValueOnce(oldA.promise)
      .mockResolvedValueOnce(loyaltyResponse(membershipB.membershipId, '222'));
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Retour à l’accueil');
    await select(renderer, membershipB);
    await vi.waitFor(() => expect(containsText(renderer.root, 'Solde : 222 points')).toBe(true));
    await act(async () => oldA.resolve(loyaltyResponse(membershipA.membershipId, '111')));
    expect(containsText(renderer.root, 'Solde : 222 points')).toBe(true);
    expect(containsText(renderer.root, 'Solde : 111 points')).toBe(false);
  });

  it('reuses one durable reservation intention after a lost response', async () => {
    // Le moteur du téléphone (Hermes) ne fournit pas `crypto.randomUUID`.
    vi.stubGlobal('crypto', {});
    onTestFinished(() => void vi.unstubAllGlobals());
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
    harness.api.reserve
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(reservedResponse());
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Afficher les récompenses');
    await press(renderer.root, 'Réserver chez Centre');
    expect(contains(renderer, 'Réservation confirmée')).toBe(false);
    expect(containsText(renderer.root, 'Réservation non confirmée ou refusée')).toBe(true);
    await press(renderer.root, 'Réserver chez Centre');
    expect(harness.api.reserve).toHaveBeenCalledTimes(2);
    const first = harness.api.reserve.mock.calls[0]!;
    const second = harness.api.reserve.mock.calls[1]!;
    expect(second[2].intentKey).toBe(first[2].intentKey);
    expect(second[3]).toBe(first[3]);
    expect(harness.api.redemptions).toHaveBeenCalledTimes(1);
  });

  it('shows a fulfilled grant as consumed and no longer offers reservation', async () => {
    harness.api.rewardGrants.mockResolvedValue({
      items: [
        {
          ...grant('Droit consommé', '20000000-0000-4000-8000-000000000008'),
          consumed: true,
        },
      ],
      nextCursor: null,
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes avantages');

    expect(contains(renderer, 'Droit déjà utilisé')).toBe(true);
    expect(
      renderer.root.findAllByProps({ title: 'Choisir un magasin pour ce droit' }),
    ).toHaveLength(0);
  });

  it('shows the fulfillment code and refreshes C09 to the server FULFILLED state', async () => {
    harness.api.redemptions
      .mockResolvedValueOnce({ items: [reservedResponse()], nextCursor: null })
      .mockResolvedValueOnce({
        items: [
          reservedResponse({
            status: 'EXPIRED',
            redemptionState: 'FULFILLED',
            fulfillmentNonce: null,
            fulfilledAt: '2099-09-20T10:05:00.000Z',
            revision: '2',
          }),
        ],
        nextCursor: null,
      });
    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes réservations');
    expect(containsText(renderer.root, 'Code de remise : 0123456789abcdefghijklmnopqrstuv')).toBe(
      true,
    );
    await press(renderer.root, 'Actualiser la réservation');
    expect(containsText(renderer.root, 'Réservation remise')).toBe(true);
    expect(containsText(renderer.root, 'Avantage remis')).toBe(true);
    expect(contains(renderer, 'Code de remise :')).toBe(false);
  });

  it('restores one uncertain intention after a full remount without creating a new identity', async () => {
    const item = {
      ...reward('Café persistant', '30000000-0000-4000-8000-000000000001'),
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
    let persisted: Record<string, unknown> | null = null;
    harness.redemptionIntents.save.mockImplementation(async (intent) => {
      persisted = intent;
    });
    harness.redemptionIntents.load.mockImplementation(async () => persisted);
    harness.redemptionIntents.clear.mockImplementation(async () => {
      persisted = null;
    });
    harness.api.rewards.mockResolvedValue({ items: [item], nextCursor: null });
    harness.api.reserve
      .mockRejectedValueOnce(new Error('response lost after commit'))
      .mockResolvedValueOnce(reservedResponse());

    const first = await mount();
    await loadMemberships(first);
    await select(first, membershipA);
    await press(first.root, 'Afficher les récompenses');
    await press(first.root, 'Réserver chez Centre');
    const firstRequest = harness.api.reserve.mock.calls[0]!;
    expect(persisted).toMatchObject({
      customerId: customerA.customer.id,
      membershipId: membershipA.membershipId,
      rewardVersionId: item.rewardVersionId,
      storeId: item.stores[0]!.storeId,
      grantId: null,
    });
    await act(async () => first.unmount());

    const second = await mount();
    await loadMemberships(second);
    await select(second, membershipA);
    expect(contains(second, 'Une réservation non confirmée peut être reprise')).toBe(true);
    await press(second.root, 'Reprendre la réservation');
    const replay = harness.api.reserve.mock.calls[1]!;
    expect(replay[2]).toEqual(firstRequest[2]);
    expect(replay[3]).toBe(firstRequest[3]);
    expect(persisted).toBeNull();
  });

  it('shows and submits the historical grant version, then exits explicitly to catalogue mode', async () => {
    const rewardId = '30000000-0000-4000-8000-000000000001';
    const historicalGrant = {
      ...grant('Café historique', '20000000-0000-4000-8000-000000000001'),
      rewardId,
      rewardVersionId: '30000000-0000-4000-8000-00000000000a',
      rewardVersion: 1,
      costUnits: '100',
      description: 'Description historique V1',
      conditions: { kind: 'TERMS' as const, summary: 'Conditions historiques V1' },
    };
    const current = {
      ...reward('Café courant', rewardId),
      rewardVersionId: '30000000-0000-4000-8000-00000000000b',
      version: 2,
      costUnits: '20',
      description: 'Description courante V2',
      conditions: { kind: 'TERMS' as const, summary: 'Conditions courantes V2' },
      stores: [
        {
          storeId: '40000000-0000-4000-8000-000000000001',
          storeName: 'Centre',
          mode: 'UNLIMITED' as const,
          remainingQuantity: null,
          reservedQuantity: '0',
          availableQuantity: null,
          exhausted: false,
        },
      ],
    };
    harness.api.rewardGrants.mockResolvedValue(page([historicalGrant]));
    harness.api.rewards.mockResolvedValue({ items: [current], nextCursor: null });
    harness.api.reserve.mockRejectedValueOnce(new Error('network lost')).mockResolvedValueOnce(
      reservedResponse({
        grantId: historicalGrant.grantId,
        rewardVersion: 1,
        rewardVersionId: historicalGrant.rewardVersionId,
        costUnits: '100',
        conditions: historicalGrant.conditions,
      }),
    );

    const renderer = await mount();
    await loadMemberships(renderer);
    await select(renderer, membershipA);
    await press(renderer.root, 'Mes avantages');
    await press(renderer.root, 'Choisir un magasin pour ce droit');
    await vi.waitFor(() =>
      expect(containsText(renderer.root, 'Version 1 · 100 points')).toBe(true),
    );
    expect(containsText(renderer.root, 'Description historique V1')).toBe(true);
    expect(containsText(renderer.root, 'Conditions historiques V1')).toBe(true);
    expect(containsText(renderer.root, 'Magasin choisi : Centre')).toBe(true);
    expect(containsText(renderer.root, 'Description courante V2')).toBe(false);

    await press(renderer.root, 'Réserver chez Centre');
    expect(harness.api.reserve.mock.calls[0]![2]).toMatchObject({
      rewardVersionId: historicalGrant.rewardVersionId,
      storeId: current.stores[0]!.storeId,
      grantId: historicalGrant.grantId,
    });
    expect(containsText(renderer.root, 'Conditions historiques V1')).toBe(true);
    expect(contains(renderer, 'Réservation non confirmée')).toBe(true);

    await press(renderer.root, 'Ne pas reprendre');
    await press(renderer.root, 'Revenir au catalogue sans droit');
    expect(containsText(renderer.root, 'Version 2')).toBe(true);
    expect(containsText(renderer.root, 'Description courante V2')).toBe(true);
    await press(renderer.root, 'Réserver chez Centre');
    expect(harness.api.reserve.mock.calls[1]![2]).toMatchObject({
      rewardVersionId: current.rewardVersionId,
      grantId: null,
    });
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

  it('renders a useful C02 empty state and opens C04 for a new Customer', async () => {
    harness.api.memberships.mockResolvedValue({ items: [], nextCursor: null });
    harness.api.merchants.mockResolvedValue({ items: [], nextCursor: null });
    const renderer = await mount();

    await vi.waitFor(() => expect(contains(renderer, 'Aucune fidélité pour le moment')).toBe(true));
    expect(button(renderer.root, 'Découvrir des enseignes')).toBeDefined();
    expect(button(renderer.root, 'Afficher mon QR')).toBeDefined();

    await press(renderer.root, 'Découvrir des enseignes');
    expect(contains(renderer, 'Découvrir une enseigne')).toBe(true);
    expect(button(renderer.root, 'Retour à l’accueil')).toBeDefined();
  });

  it('merges a second Membership page without duplicate cards', async () => {
    harness.api.memberships
      .mockResolvedValueOnce({ items: [membershipA], nextCursor: 'memberships-next' })
      .mockResolvedValueOnce({ items: [membershipA, membershipB], nextCursor: null });
    const renderer = await mount();
    await loadMemberships(renderer);

    await press(renderer.root, 'Afficher plus de fidélités');
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          typeof node.props.testID === 'string' &&
          node.props.testID.startsWith('membership-'),
      ),
    ).toHaveLength(2);
  });

  it('resolves the real merchant name for a Membership beyond the first directory page', async () => {
    harness.api.memberships.mockResolvedValue({ items: [membershipB], nextCursor: null });
    const firstDirectoryPage = Array.from({ length: 20 }, (_, index) => {
      const item = membership(`60000000-0000-4000-8000-${String(2_000 + index).padStart(12, '0')}`);
      return merchant(`Enseigne page 1 n°${index + 1}`, item);
    });
    harness.api.merchants
      .mockResolvedValueOnce({
        items: firstDirectoryPage,
        nextCursor: 'merchant-next',
      })
      .mockResolvedValueOnce({
        items: [merchant('Enseigne B', membershipB)],
        nextCursor: null,
      });

    const renderer = await mount();
    await vi.waitFor(() => expect(button(renderer.root, 'Ouvrir Enseigne B')).toBeDefined());
    expect(harness.api.merchants).toHaveBeenNthCalledWith(2, 'access-token', '', 'merchant-next');
  });

  it('reloads Home after navigation invalidates the initial Membership request', async () => {
    const initialMemberships = deferred<{
      items: ReturnType<typeof membership>[];
      nextCursor: null;
    }>();
    harness.api.memberships
      .mockReturnValueOnce(initialMemberships.promise)
      .mockResolvedValueOnce({ items: [membershipA], nextCursor: null });
    const renderer = await mount();
    await vi.waitFor(() => expect(harness.api.memberships).toHaveBeenCalledTimes(1));

    await press(renderer.root, 'Mon QR');
    await vi.waitFor(() => expect(contains(renderer, 'Mon QR sécurisé')).toBe(true));
    await act(async () => initialMemberships.resolve({ items: [membershipA], nextCursor: null }));
    await press(renderer.root, 'Retour à l’accueil');

    await vi.waitFor(() => expect(harness.api.memberships).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(button(renderer.root, 'Ouvrir Enseigne A')).toBeDefined());
  });

  it('keeps Home merchant names independent from a filtered Discovery search', async () => {
    harness.api.merchants
      .mockResolvedValueOnce({
        items: [merchant('Alpha', membershipA), merchant('Beta', membershipB)],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        items: [merchant('Alpha', membershipA), merchant('Beta', membershipB)],
        nextCursor: null,
      })
      .mockResolvedValueOnce({ items: [merchant('Beta', membershipB)], nextCursor: null });
    const renderer = await mount();
    await vi.waitFor(() => expect(button(renderer.root, 'Ouvrir Alpha')).toBeDefined());
    expect(button(renderer.root, 'Ouvrir Beta')).toBeDefined();

    await press(renderer.root, 'Découvrir des enseignes');
    const search = renderer.root.find((node) => String(node.type) === 'TextInput');
    await act(async () => search.props.onChangeText('Beta'));
    await press(renderer.root, 'Rechercher');
    await vi.waitFor(() => expect(containsText(renderer.root, 'Beta')).toBe(true));
    await press(renderer.root, 'Retour à l’accueil');

    expect(button(renderer.root, 'Ouvrir Alpha')).toBeDefined();
    expect(button(renderer.root, 'Ouvrir Beta')).toBeDefined();
  });

  it('recovers a committed join after a lost response and displays one Membership', async () => {
    const discoverable = {
      ...merchant('Maison Café', membershipA),
      membershipId: null,
      membershipStatus: null,
    };
    harness.api.memberships
      .mockResolvedValueOnce({ items: [], nextCursor: null })
      .mockResolvedValueOnce({ items: [membershipA], nextCursor: null });
    harness.api.merchants.mockResolvedValue({ items: [discoverable], nextCursor: null });
    harness.api.join.mockRejectedValueOnce(new Error('response lost after commit'));
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Aucune fidélité pour le moment')).toBe(true));

    await press(renderer.root, 'Découvrir des enseignes');
    await press(renderer.root, 'Rejoindre Maison Café');
    expect(contains(renderer, 'aucun consentement marketing')).toBe(true);
    await press(renderer.root, 'Confirmer mon adhésion');

    await vi.waitFor(() =>
      expect(contains(renderer, 'Votre fidélité Maison Café est active.')).toBe(true),
    );
    expect(harness.api.join).toHaveBeenCalledTimes(1);
    expect(
      renderer.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          node.props.testID === `membership-${membershipA.membershipId}`,
      ),
    ).toHaveLength(1);
  });

  it('recovers a committed join from beyond the former twentieth-page limit', async () => {
    const discoverable = {
      ...merchant('Maison Lointaine', membershipA),
      membershipId: null,
      membershipStatus: null,
    };
    let membershipRequest = 0;
    harness.api.memberships.mockImplementation(() => {
      membershipRequest += 1;
      if (membershipRequest === 1) return Promise.resolve({ items: [], nextCursor: null });
      const recoveryPage = membershipRequest - 1;
      if (recoveryPage <= 20) {
        const item = membership(
          `70000000-0000-4000-8000-${String(1_000 + recoveryPage).padStart(12, '0')}`,
        );
        return Promise.resolve({ items: [item], nextCursor: `recovery-${recoveryPage}` });
      }
      return Promise.resolve({ items: [membershipA], nextCursor: null });
    });
    harness.api.merchants.mockResolvedValue({ items: [discoverable], nextCursor: null });
    harness.api.join.mockRejectedValueOnce(new Error('response lost after commit'));
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Aucune fidélité pour le moment')).toBe(true));

    await press(renderer.root, 'Découvrir des enseignes');
    await press(renderer.root, 'Rejoindre Maison Lointaine');
    await press(renderer.root, 'Confirmer mon adhésion');

    await vi.waitFor(() =>
      expect(contains(renderer, 'Votre fidélité Maison Lointaine est active.')).toBe(true),
    );
    expect(harness.api.memberships).toHaveBeenCalledTimes(22);
    expect(button(renderer.root, 'Ouvrir Maison Lointaine')).toBeDefined();
  });

  it('shows QR expiry, never presents an expired token as valid, and renews online', async () => {
    harness.api.issueQrToken
      .mockResolvedValueOnce({
        token: ['expired-code', '-fixture-value'].join(''),
        expiresAt: '2020-09-20T10:01:00.000Z',
      })
      .mockResolvedValueOnce({
        token: ['0123456789', 'abcdefghijklmnopqrstuv'].join(''),
        expiresAt: '2099-09-20T10:01:00.000Z',
      });
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Mon QR');
    await vi.waitFor(() => expect(contains(renderer, 'Code expiré')).toBe(true));
    expect(contains(renderer, 'expiredtoken00000000000000000000')).toBe(false);

    await press(renderer.root, 'Renouveler le code');
    await vi.waitFor(() =>
      expect(contains(renderer, '0123456789abcdefghijklmnopqrstuv')).toBe(true),
    );
    expect(renderer.root.findByType(QRCode).props.value).toBe('0123456789abcdefghijklmnopqrstuv');
    expect(renderer.root.findByProps({ testID: 'customer-secure-qr' })).toBeDefined();
    expect(contains(renderer, 'Alternative accessible')).toBe(true);
    expect(harness.api.issueQrToken).toHaveBeenCalledTimes(2);
  });

  it('keeps the QR error recoverable when the network is unavailable', async () => {
    harness.api.issueQrToken.mockRejectedValueOnce(new Error('offline'));
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Mon QR');

    await vi.waitFor(() => expect(contains(renderer, 'Code indisponible')).toBe(true));
    expect(contains(renderer, 'Impossible de renouveler')).toBe(true);
    expect(button(renderer.root, 'Réessayer')).toBeDefined();
  });

  it('returns from an expired Customer session to C01 without retaining business state', async () => {
    const renderer = await mount();
    await loadMemberships(renderer);
    harness.sessions.accessToken.mockResolvedValue(null);

    await press(renderer.root, 'Mon QR');
    await vi.waitFor(() => expect(contains(renderer, 'Se connecter')).toBe(true));
    expect(contains(renderer, 'Votre session a expiré')).toBe(true);
    expect(contains(renderer, 'Enseigne A')).toBe(false);
  });

  it('persists an EMAIL withdrawal across a full remount and keeps the Membership active', async () => {
    const first = await mount();
    await loadMemberships(first);
    await press(first.root, 'Profil');
    await press(first.root, 'Gérer les préférences de Enseigne A');
    await vi.waitFor(() => expect(contains(first, 'Texte marketing serveur.')).toBe(true));
    await press(first.root, 'Désactiver les communications marketing par e-mail');
    expect(harness.api.recordConsent).toHaveBeenCalledWith(
      'access-token',
      membershipA.membershipId,
      'DENIED',
      'email-marketing-v1',
    );
    await vi.waitFor(() =>
      expect(containsText(first.root, 'E-mails de l’enseigne : Désactivé')).toBe(true),
    );
    await act(async () => first.unmount());

    harness.api.consents.mockResolvedValue({
      items: [
        {
          channel: 'EMAIL',
          decision: 'DENIED',
          policyVersion: 'email-marketing-v1',
          recordedAt: '2026-09-24T12:00:00.000Z',
        },
      ],
    });
    const reconnected = await mount();
    await loadMemberships(reconnected);
    await press(reconnected.root, 'Profil');
    await press(reconnected.root, 'Gérer les préférences de Enseigne A');
    await vi.waitFor(() =>
      expect(containsText(reconnected.root, 'E-mails de l’enseigne : Désactivé')).toBe(true),
    );
    await press(reconnected.root, 'Retour au profil');
    expect(containsText(reconnected.root, 'Adhésion : Active')).toBe(true);
  });

  it('keeps consent state scoped to each Membership and ignores a late response from A', async () => {
    const slowA = deferred<{ items: unknown[] }>();
    harness.api.consents.mockReturnValueOnce(slowA.promise).mockResolvedValueOnce({
      items: [
        {
          channel: 'EMAIL',
          decision: 'GRANTED',
          policyVersion: 'email-marketing-v1',
          recordedAt: '2026-09-24T12:00:00.000Z',
        },
      ],
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await startPress(renderer.root, 'Gérer les préférences de Enseigne A');
    await press(renderer.root, 'Retour au profil');
    await press(renderer.root, 'Gérer les préférences de Enseigne B');
    await flush();
    await vi.waitFor(() =>
      expect(containsText(renderer.root, 'E-mails de l’enseigne : Activé')).toBe(true),
    );
    await act(async () =>
      slowA.resolve({
        items: [
          {
            channel: 'EMAIL',
            decision: 'DENIED',
            policyVersion: 'email-marketing-v1',
            recordedAt: '2026-09-24T12:00:00.000Z',
          },
        ],
      }),
    );
    expect(containsText(renderer.root, 'E-mails de l’enseigne : Activé')).toBe(true);
    expect(containsText(renderer.root, 'E-mails de l’enseigne : Désactivé')).toBe(false);
  });

  it('reloads a changed policy and requires another explicit consent action', async () => {
    harness.api.recordConsent.mockRejectedValueOnce(
      new CustomerApiError('CONSENT_POLICY_VERSION_MISMATCH', 'changed'),
    );
    harness.api.consentPolicies
      .mockResolvedValueOnce({
        items: [{ channel: 'EMAIL', version: 'email-marketing-v1', text: 'Ancien texte.' }],
      })
      .mockResolvedValueOnce({
        items: [
          { channel: 'EMAIL', version: 'email-marketing-v2', text: 'Nouveau texte serveur.' },
        ],
      });
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Gérer les préférences de Enseigne A');
    await press(renderer.root, 'Activer les communications marketing par e-mail');
    await vi.waitFor(() => expect(contains(renderer, 'Nouveau texte serveur.')).toBe(true));
    expect(contains(renderer, 'Relisez-le puis confirmez explicitement')).toBe(true);
    expect(harness.api.recordConsent).toHaveBeenCalledTimes(1);
  });

  it('shows denied OS notification permission without changing EMAIL consent', async () => {
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Notifications');
    await flush();
    await vi.waitFor(() =>
      expect(contains(renderer, 'notifications sont refusées dans les réglages')).toBe(true),
    );
    expect(contains(renderer, 'indépendante de vos consentements marketing')).toBe(true);
    expect(harness.api.recordConsent).not.toHaveBeenCalled();
  });

  function publicPage(tenantId = 'abcdefab-1234-4234-8234-abcdefabcdef') {
    return {
      items: [
        {
          id: '20000000-0000-4000-8000-000000000001',
          tenantId,
          tenantName: 'Maison Publique',
          name: 'Magasin Centre',
          program: {
            id: '30000000-0000-4000-8000-000000000001',
            name: 'Programme public',
            version: 1,
            mode: 'POINTS',
          },
        },
      ],
      nextCursor: null,
      asOf: '2026-10-05T12:00:00.000Z',
    };
  }
  it('DISCOVER requires confirmation and rechecks publication even for an uppercase UUID', async () => {
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
      'fideleo://discover/ABCDEFAB-1234-4234-8234-ABCDEFABCDEF',
    );
    harness.api.publicDirectory.mockResolvedValue(publicPage());
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Confirmer mon adhésion')).toBe(true));
    expect(harness.api.join).not.toHaveBeenCalled();
    expect(harness.api.publicDirectory).toHaveBeenCalledWith(
      'abcdefab-1234-4234-8234-abcdefabcdef',
    );
    harness.api.publicDirectory.mockResolvedValue({
      items: [],
      nextCursor: null,
      asOf: '2026-10-05T12:01:00.000Z',
    });
    await press(renderer.root, 'Confirmer mon adhésion');
    expect(harness.api.join).not.toHaveBeenCalled();
    expect(contains(renderer, 'Confirmer mon adhésion')).toBe(false);
  });
  it('DISCOVER joins only after an explicit confirmation against a still-public merchant', async () => {
    const target = 'abcdefab-1234-4234-8234-abcdefabcdef';
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce('fideleo://discover/' + target);
    harness.api.publicDirectory.mockResolvedValue(publicPage());
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Confirmer mon adhésion')).toBe(true));
    expect(harness.api.join).not.toHaveBeenCalled();
    await press(renderer.root, 'Confirmer mon adhésion');
    expect(harness.api.publicDirectory).toHaveBeenCalledTimes(2);
    expect(harness.api.join).toHaveBeenCalledWith('access-token', target);
  });
  it.each(['ACTIVE', 'SUSPENDED'])(
    'DISCOVER does not invite an existing %s membership to join',
    async (status) => {
      vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
        'fideleo://discover/' + membershipA.tenantId.toUpperCase(),
      );
      harness.api.publicDirectory.mockResolvedValue(publicPage(membershipA.tenantId));
      harness.api.memberships.mockResolvedValue({
        items: [{ ...membershipA, status }],
        nextCursor: null,
      });
      const renderer = await mount();
      await vi.waitFor(() =>
        expect(
          contains(
            renderer,
            status === 'ACTIVE'
              ? 'Vous avez déjà rejoint'
              : 'adhésion à cette enseigne est suspendue',
          ),
        ).toBe(true),
      );
      expect(contains(renderer, 'Confirmer mon adhésion')).toBe(false);
      expect(harness.api.join).not.toHaveBeenCalled();
    },
  );
  it('DISCOVER survives the authentication callback before sign-in without joining automatically', async () => {
    let listener: ((event: { url: string }) => void) | undefined;
    vi.spyOn(Linking, 'addEventListener').mockImplementation((_type, callback) => {
      listener = callback;
      return { remove: vi.fn() } as unknown as ReturnType<typeof Linking.addEventListener>;
    });
    harness.sessions.restore.mockResolvedValue(null);
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
      'fideleo://discover/abcdefab-1234-4234-8234-abcdefabcdef',
    );
    harness.api.publicDirectory.mockResolvedValue(publicPage());
    const renderer = await mount();
    expect(harness.api.publicDirectory).not.toHaveBeenCalled();
    await act(async () => listener!({ url: 'fideleo://auth/callback?code=fixture&state=state' }));
    harness.sessions.completeAuthorization.mockResolvedValue(customerA);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await vi.waitFor(() => expect(contains(renderer, 'Confirmer mon adhésion')).toBe(true));
    expect(harness.api.join).not.toHaveBeenCalled();
  });
  it('an obsolete DISCOVER token failure cannot sign out the next Customer', async () => {
    let listener: ((event: { url: string }) => void) | undefined;
    vi.spyOn(Linking, 'addEventListener').mockImplementation((_type, callback) => {
      listener = callback;
      return { remove: vi.fn() } as unknown as ReturnType<typeof Linking.addEventListener>;
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    const old = deferred<string | null>();
    harness.sessions.accessToken.mockReturnValueOnce(old.promise);
    await act(async () =>
      listener!({ url: 'fideleo://discover/abcdefab-1234-4234-8234-abcdefabcdef' }),
    );
    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await act(async () => old.resolve(null));
    expect(contains(renderer, 'b@example.com')).toBe(true);
    expect(contains(renderer, 'Se connecter')).toBe(false);
    expect(harness.api.publicDirectory).not.toHaveBeenCalled();
  });
  it('an obsolete DISCOVER confirmation token cannot sign out the next Customer', async () => {
    harness.api.publicDirectory.mockResolvedValue(publicPage());
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
      'fideleo://discover/abcdefab-1234-4234-8234-abcdefabcdef',
    );
    const renderer = await mount();
    await vi.waitFor(() => expect(contains(renderer, 'Confirmer mon adhésion')).toBe(true));
    const old = deferred<string | null>();
    harness.sessions.accessToken.mockReturnValueOnce(old.promise);
    await startPress(renderer.root, 'Confirmer mon adhésion');
    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await act(async () => old.resolve(null));
    expect(contains(renderer, 'b@example.com')).toBe(true);
    expect(contains(renderer, 'Se connecter')).toBe(false);
    expect(harness.api.join).not.toHaveBeenCalled();
  });

  it('an obsolete public response cannot replace the next Customer screen', async () => {
    const old = deferred<ReturnType<typeof publicPage>>();
    harness.api.publicDirectory.mockReturnValueOnce(old.promise);
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
      'fideleo://discover/abcdefab-1234-4234-8234-abcdefabcdef',
    );
    const renderer = await mount();
    await vi.waitFor(() => expect(harness.api.publicDirectory).toHaveBeenCalled());
    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await act(async () => old.resolve(publicPage()));
    expect(contains(renderer, 'b@example.com')).toBe(true);
    expect(contains(renderer, 'Confirmer mon adhésion')).toBe(false);
    expect(harness.api.join).not.toHaveBeenCalled();
  });

  it('rejects a foreign Loyalty deep link through the Customer-scoped server read', async () => {
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
      'fideleo://loyalty/90000000-0000-4000-8000-000000000099',
    );
    harness.api.loyalty.mockRejectedValueOnce(new Error('not found'));
    const renderer = await mount();
    await flush();
    await vi.waitFor(() =>
      expect(contains(renderer, 'Contenu indisponible ou non autorisé.')).toBe(true),
    );
    expect(contains(renderer, 'Solde')).toBe(false);
    expect(harness.api.loyalty).toHaveBeenCalledWith(
      'access-token',
      '90000000-0000-4000-8000-000000000099',
    );
  });

  it('never executes an external or destructive deep link', async () => {
    vi.mocked(Linking.getInitialURL).mockResolvedValueOnce(
      'fideleo://open?url=https://evil.example',
    );
    const renderer = await mount();
    await flush();
    await vi.waitFor(() =>
      expect(contains(renderer, 'Ce contenu n’est plus disponible.')).toBe(true),
    );
    expect(harness.api.closeAccount).not.toHaveBeenCalled();
    expect(harness.api.eraseAccount).not.toHaveBeenCalled();
    expect(harness.api.loyalty).not.toHaveBeenCalled();
  });

  it('retrieves an authenticated export without opening its path externally', async () => {
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Demander mon export');
    await vi.waitFor(() => expect(contains(renderer, 'Export généré le')).toBe(true));
    expect(harness.api.requestExport).toHaveBeenCalledWith('access-token');
    expect(harness.api.downloadExport).toHaveBeenCalledWith(
      'access-token',
      '70000000-0000-4000-8000-000000000001',
    );
  });

  it('requires confirmation and clears the session only after server-confirmed closure', async () => {
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer la fermeture');
    expect(harness.api.closeAccount).not.toHaveBeenCalled();
    await press(renderer.root, 'Confirmer la fermeture du compte');
    await vi.waitFor(() => expect(contains(renderer, 'Se connecter')).toBe(true));
    expect(harness.api.closeAccount).toHaveBeenCalledTimes(1);
    expect(harness.sessions.logout).toHaveBeenCalledTimes(1);
  });

  it('keeps the Customer session after an offline lifecycle request and offline reconciliation', async () => {
    harness.api.closeAccount
      .mockRejectedValueOnce(new CustomerApiError('NETWORK_ERROR', 'request lost'))
      .mockResolvedValueOnce(undefined);
    harness.sessions.reconcileAfterUncertainLifecycle.mockResolvedValueOnce({
      status: 'UNKNOWN',
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer la fermeture');
    await press(renderer.root, 'Confirmer la fermeture du compte');

    await vi.waitFor(() =>
      expect(containsText(renderer.root, 'Impossible de vérifier l’état du compte')).toBe(true),
    );
    expect(contains(renderer, 'a@example.com')).toBe(true);
    expect(contains(renderer, 'Se connecter')).toBe(false);
    expect(harness.sessions.logout).not.toHaveBeenCalled();
    expect(button(renderer.root, 'Confirmer la fermeture du compte')).toBeDefined();

    await press(renderer.root, 'Confirmer la fermeture du compte');
    await vi.waitFor(() => expect(contains(renderer, 'Se connecter')).toBe(true));
    expect(harness.api.closeAccount).toHaveBeenCalledTimes(2);
    expect(harness.sessions.logout).toHaveBeenCalledTimes(1);
  });

  it('clears the Customer UI when reconciliation proves a lost closure response committed', async () => {
    harness.api.closeAccount.mockRejectedValueOnce(
      new CustomerApiError('NETWORK_ERROR', 'response lost after commit'),
    );
    harness.sessions.reconcileAfterUncertainLifecycle.mockResolvedValueOnce({
      status: 'INACTIVE',
    });
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer la fermeture');
    await press(renderer.root, 'Confirmer la fermeture du compte');

    await vi.waitFor(() => expect(contains(renderer, 'Se connecter')).toBe(true));
    expect(contains(renderer, 'a@example.com')).toBe(false);
    expect(harness.authorizations.clear).toHaveBeenCalled();
  });

  it('finalizes confirmed closure despite navigation starting another request', async () => {
    const closure = deferred<void>();
    harness.api.closeAccount.mockReturnValueOnce(closure.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer la fermeture');
    await startPress(renderer.root, 'Confirmer la fermeture du compte');
    await press(renderer.root, 'Notifications');
    await act(async () => closure.resolve());

    await vi.waitFor(() => expect(contains(renderer, 'Se connecter')).toBe(true));
    expect(harness.sessions.logout).toHaveBeenCalledTimes(1);
    expect(contains(renderer, 'a@example.com')).toBe(false);
  });

  it('does not let a completed Customer A lifecycle clear a newer Customer B session', async () => {
    const closureA = deferred<void>();
    harness.api.closeAccount.mockReturnValueOnce(closureA.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer la fermeture');
    await startPress(renderer.root, 'Confirmer la fermeture du compte');

    harness.sessions.completeAuthorization.mockResolvedValue(customerB);
    harness.authResult = { type: 'success' };
    await act(async () => renderer.update(React.createElement(App)));
    await vi.waitFor(() => expect(contains(renderer, 'b@example.com')).toBe(true));
    await act(async () => closureA.resolve());

    expect(contains(renderer, 'b@example.com')).toBe(true);
    expect(contains(renderer, 'Se connecter')).toBe(false);
    expect(harness.sessions.logout).not.toHaveBeenCalled();
  });

  it('allows only one destructive lifecycle operation at a time', async () => {
    const closure = deferred<void>();
    harness.api.closeAccount.mockReturnValueOnce(closure.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer la fermeture');
    await startPress(renderer.root, 'Confirmer la fermeture du compte');

    const erasure = button(renderer.root, 'Préparer l’effacement');
    expect(erasure.props.accessibilityState).toMatchObject({ disabled: true });
    expect(erasure.props.onPress).toBeUndefined();
    expect(harness.api.eraseAccount).not.toHaveBeenCalled();
    await act(async () => closure.resolve());
  });

  it('exposes accessible consent semantics on the critical mobile path', async () => {
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Gérer les préférences de Enseigne A');
    await vi.waitFor(() => expect(contains(renderer, 'Texte marketing serveur.')).toBe(true));
    const withdrawal = button(renderer.root, 'Désactiver les communications marketing par e-mail');
    expect(withdrawal.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Retire votre consentement marketing sans fermer votre fidélité',
      accessibilityState: { disabled: false, busy: false },
    });
  });

  it('blocks a double erasure confirmation while the first server request is pending', async () => {
    const pending = deferred<void>();
    harness.api.eraseAccount.mockReturnValue(pending.promise);
    const renderer = await mount();
    await loadMemberships(renderer);
    await press(renderer.root, 'Profil');
    await press(renderer.root, 'Préparer l’effacement');
    const confirm = button(renderer.root, 'Confirmer l’effacement irréversible');
    await act(async () => {
      void confirm.props.onPress();
      void confirm.props.onPress();
      await Promise.resolve();
    });
    expect(harness.api.eraseAccount).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve());
    await vi.waitFor(() => expect(contains(renderer, 'Se connecter')).toBe(true));
  });
});

function page(items: ReturnType<typeof grant>[], nextCursor: string | null = null) {
  return { items, nextCursor };
}
