import {
  OperationApiError,
  OperationsConsole,
  type CameraSession,
  type OperationContext,
  type OperationsTransport,
} from '../app/operations/operations-console';

export const tenantA = '10000000-0000-4000-8000-000000000001';
export const tenantB = '10000000-0000-4000-8000-000000000002';
export const storeA = '20000000-0000-4000-8000-000000000001';
export const storeB = '20000000-0000-4000-8000-000000000002';
const membershipId = '30000000-0000-4000-8000-000000000001';
const futureQrExpiry = () => new Date(Date.now() + 5 * 60_000).toISOString();

declare global {
  interface Window {
    operationKeys?: string[];
    activityInputs?: Array<{
      tenantId: string;
      storeId: string;
      membershipId: string;
      operationKey: string;
      occurredAt: string;
    }>;
    resolvedToken?: string;
    operationAccess?: 'ACTIVE' | 'REVOKED' | 'OTHER_STORE';
    cameraStops?: number;
    cameraStartResolvers?: Array<() => void>;
    cameraSessionStops?: number[];
  }
}

function context(overrides: Partial<OperationContext> = {}): OperationContext {
  return {
    tenantId: tenantA,
    tenantName: 'Maison A',
    staffMembershipId: '40000000-0000-4000-8000-000000000001',
    role: 'CASHIER',
    stores: [
      { storeId: storeA, storeName: 'Centre', canResolveQr: true, canEarn: true, canFulfill: true },
    ],
    ...overrides,
  };
}

function transport(overrides: Partial<OperationsTransport> = {}): OperationsTransport {
  return {
    contexts: async () => ({ contexts: [context()] }),
    resolveQr: async () => ({
      resolutionId: '50000000-0000-4000-8000-000000000001',
      status: 'MEMBERSHIP_FOUND',
      membershipId,
      membershipStatus: 'ACTIVE',
      expiresAt: futureQrExpiry(),
    }),
    recordVisit: async () => ({
      activityId: '60000000-0000-4000-8000-000000000001',
      status: 'ACCEPTED',
      unit: 'VISITS',
      earnedQuantity: '1',
      balance: '12',
      occurredAt: '2026-09-24T12:00:00.000Z',
    }),
    fulfill: async () => ({
      redemptionId: '70000000-0000-4000-8000-000000000001',
      status: 'EXPIRED',
      redemptionState: 'FULFILLED',
    }),
    ...overrides,
  };
}

export function SelectionStory() {
  const contexts = [
    context(),
    context({
      tenantId: tenantB,
      tenantName: 'Maison B',
      staffMembershipId: '40000000-0000-4000-8000-000000000002',
      stores: [{ ...context().stores[0]!, storeId: storeB, storeName: 'Nord' }],
    }),
  ];
  return (
    <OperationsConsole
      transport={transport({ contexts: async () => ({ contexts }) })}
      revalidationMs={0}
    />
  );
}

export function CameraDeniedStory() {
  const denied = (): CameraSession => ({
    start: async () => {
      throw new DOMException('denied', 'NotAllowedError');
    },
    stop() {},
  });
  return (
    <OperationsConsole
      transport={transport({
        resolveQr: async (input) => {
          window.resolvedToken = input.token;
          return {
            resolutionId: '50000000-0000-4000-8000-000000000001',
            status: 'MEMBERSHIP_REQUIRED',
            expiresAt: futureQrExpiry(),
          };
        },
      })}
      cameraFactory={denied}
      revalidationMs={0}
    />
  );
}

export function CameraSuccessStory() {
  window.cameraStops = 0;
  const camera = (): CameraSession => ({
    async start(_video, onCode) {
      window.setTimeout(() => onCode('scanned-customer-token'), 0);
    },
    stop() {
      window.cameraStops = (window.cameraStops ?? 0) + 1;
    },
  });
  return <OperationsConsole transport={transport()} cameraFactory={camera} revalidationMs={0} />;
}

export function ActivityRetryStory() {
  let calls = 0;
  const activityNow = Date.parse('2026-09-24T14:15:16.123Z');
  window.operationKeys = [];
  window.activityInputs = [];
  return (
    <OperationsConsole
      transport={transport({
        resolveQr: async () => ({
          resolutionId: '50000000-0000-4000-8000-000000000001',
          status: 'MEMBERSHIP_FOUND',
          membershipId,
          membershipStatus: 'ACTIVE',
          expiresAt: new Date(activityNow + 5 * 60_000).toISOString(),
        }),
        recordVisit: async (input) => {
          window.operationKeys!.push(input.operationKey);
          window.activityInputs!.push({ ...input });
          calls += 1;
          if (calls === 1) throw new Error('response lost');
          return {
            activityId: '60000000-0000-4000-8000-000000000001',
            status: 'ACCEPTED',
            unit: 'VISITS',
            earnedQuantity: '1',
            balance: '12',
            occurredAt: '2026-09-24T12:00:00.000Z',
          };
        },
      })}
      revalidationMs={0}
      now={() => activityNow}
    />
  );
}

export function CameraDoubleStartStory() {
  window.cameraStartResolvers = [];
  window.cameraSessionStops = [];
  let sequence = 0;
  const camera = (): CameraSession => {
    const index = sequence++;
    window.cameraSessionStops![index] = 0;
    return {
      start: async () =>
        new Promise<void>((resolve) => {
          window.cameraStartResolvers!.push(resolve);
        }),
      stop() {
        window.cameraSessionStops![index] = (window.cameraSessionStops![index] ?? 0) + 1;
      },
    };
  };
  return <OperationsConsole transport={transport()} cameraFactory={camera} revalidationMs={0} />;
}

export function FulfillmentRetryStory() {
  let calls = 0;
  window.operationKeys = [];
  return (
    <OperationsConsole
      transport={transport({
        fulfill: async (input) => {
          window.operationKeys!.push(input.operationKey);
          calls += 1;
          if (calls === 1) throw new Error('response lost');
          return {
            redemptionId: '70000000-0000-4000-8000-000000000001',
            status: 'EXPIRED',
            redemptionState: 'FULFILLED',
          };
        },
      })}
      revalidationMs={0}
    />
  );
}

export function RevocationStory() {
  window.operationAccess ??= 'ACTIVE';
  return (
    <OperationsConsole
      transport={transport({
        contexts: async () => ({
          contexts:
            window.operationAccess === 'REVOKED'
              ? []
              : window.operationAccess === 'OTHER_STORE'
                ? [
                    context({
                      stores: [{ ...context().stores[0]!, storeId: storeB, storeName: 'Nord' }],
                    }),
                  ]
                : [context()],
        }),
      })}
      revalidationMs={20}
    />
  );
}

/** Caisse coupée par le propriétaire : l'API répond 401 dès le premier chargement (FID-98). */
export function CutOffStory() {
  return (
    <OperationsConsole
      transport={transport({
        contexts: async () => {
          throw new OperationApiError(401, 'SESSION_INVALID', 'hidden');
        },
      })}
      revalidationMs={0}
    />
  );
}

export function InvalidQrStory() {
  return (
    <OperationsConsole
      transport={transport({
        resolveQr: async () => {
          throw new OperationApiError(409, 'QR_TOKEN_INVALID', 'hidden');
        },
      })}
      revalidationMs={0}
    />
  );
}

declare global {
  interface Window {
    counterInputs?: Array<{ resolutionId: string; withdrawalCode: string; operationKey: string }>;
  }
}

/** Carte Wallet lue en caisse, puis retrait avec le code de retrait (FID-85). */
export function WalletCounterStory() {
  window.counterInputs = [];
  return (
    <OperationsConsole
      transport={transport({
        resolveQr: async () => ({
          resolutionId: '50000000-0000-4000-8000-000000000009',
          status: 'MEMBERSHIP_FOUND',
          membershipId,
          membershipStatus: 'ACTIVE',
          expiresAt: futureQrExpiry(),
          source: 'WALLET_CARD',
        }),
        redeemAtCounter: async (input) => {
          window.counterInputs!.push({
            resolutionId: input.resolutionId,
            withdrawalCode: input.withdrawalCode,
            operationKey: input.operationKey,
          });
          if (input.withdrawalCode !== '0427')
            throw new OperationApiError(409, 'REDEMPTION_COUNTER_CODE_INVALID', 'hidden');
          return {
            redemptionId: '70000000-0000-4000-8000-000000000009',
            rewardName: 'Café offert',
            redemptionState: 'FULFILLED',
          };
        },
      })}
      revalidationMs={0}
    />
  );
}

/** Le passage fait atteindre la récompense : elle est annoncée et remise sans rescanner (FID-99). */
export function RewardReachedStory() {
  window.activityInputs = [];
  return (
    <OperationsConsole
      transport={transport({
        resolveQr: async () => ({
          resolutionId: '50000000-0000-4000-8000-000000000009',
          status: 'MEMBERSHIP_FOUND',
          membershipId,
          membershipStatus: 'ACTIVE',
          expiresAt: futureQrExpiry(),
          source: 'WALLET_CARD',
        }),
        recordVisit: async (input) => {
          window.activityInputs!.push(input);
          return {
            activityId: '60000000-0000-4000-8000-000000000009',
            status: 'ACCEPTED',
            unit: 'VISITS',
            earnedQuantity: '1',
            balance: '10',
            occurredAt: input.occurredAt,
            rewardReady: { name: 'Café offert', costUnits: '10' },
          };
        },
        redeemAtCounter: async () => ({
          redemptionId: '70000000-0000-4000-8000-000000000009',
          rewardName: 'Café offert',
          redemptionState: 'FULFILLED',
        }),
      })}
      revalidationMs={0}
    />
  );
}

declare global {
  interface Window {
    networkDown?: boolean;
  }
}

/** Caisse qui perd le réseau puis le retrouve (FID-94). */
export function OfflineStory() {
  window.activityInputs = [];
  const down = () => {
    if (window.networkDown) throw new TypeError('Failed to fetch');
  };
  return (
    <OperationsConsole
      revalidationMs={0}
      cameraFactory={() => ({ start: async () => undefined, stop: () => undefined })}
      transport={transport({
        contexts: async () => {
          down();
          return { contexts: [context()] };
        },
        resolveQr: async (input) => {
          down();
          if (input.token.endsWith('B'.repeat(26)))
            throw new OperationApiError(400, 'QR_TOKEN_INVALID', 'Code invalide.');
          return {
            resolutionId: '50000000-0000-4000-8000-000000000009',
            status: 'MEMBERSHIP_FOUND',
            membershipId,
            membershipStatus: 'ACTIVE',
            expiresAt: futureQrExpiry(),
            source: 'WALLET_CARD',
          };
        },
        recordVisit: async (input) => {
          down();
          window.activityInputs?.push(input);
          return {
            activityId: '60000000-0000-4000-8000-000000000009',
            status: 'ACCEPTED',
            unit: 'VISITS',
            earnedQuantity: '1',
            balance: '3',
            occurredAt: input.occurredAt,
          };
        },
      })}
    />
  );
}
