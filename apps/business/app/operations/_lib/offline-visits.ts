/**
 * Passages gardés quand la caisse n'a plus de réseau (FID-94, ADR-023).
 *
 * Seul le code fixe d'une carte Wallet (FDC1) peut être gardé : le QR de l'application expire en
 * 60 secondes et ne serait plus valable au retour du réseau. Rien n'est crédité hors ligne : le
 * serveur décide de tout au moment de l'envoi, avec la même clé d'idempotence et l'heure du scan.
 */

export const offlineVisitsStorageKey = 'fideleo.operations.offline-visits.v1';
/** Au-delà, le passage n'est plus envoyé (la clé d'idempotence du serveur vit 7 jours). */
export const offlineVisitMaxAgeMs = 24 * 60 * 60 * 1000;
export const offlineVisitLimit = 100;
/** Un même client scanné deux fois de suite dans ce délai n'est gardé qu'une fois. */
export const offlineVisitDuplicateWindowMs = 10 * 60 * 1000;

const walletCardCode = /^FDC1-[A-Z2-7]{26}$/u;

export interface OfflineVisit {
  operationKey: string;
  tenantId: string;
  storeId: string;
  code: string;
  scannedAt: string;
  status: 'PENDING' | 'FAILED';
  failure?: string;
}

export type QueueOutcome =
  | { kind: 'QUEUED'; visits: OfflineVisit[] }
  | { kind: 'REFUSED'; reason: 'NOT_WALLET_CARD' | 'DUPLICATE' | 'FULL' };

export function walletCardCodeOf(token: string): string | null {
  const normalized = token.trim().toUpperCase();
  return walletCardCode.test(normalized) ? normalized : null;
}

export function queueOfflineVisit(
  visits: readonly OfflineVisit[],
  input: { tenantId: string; storeId: string; token: string; operationKey: string },
  now: number,
): QueueOutcome {
  const code = walletCardCodeOf(input.token);
  if (!code) return { kind: 'REFUSED', reason: 'NOT_WALLET_CARD' };
  const pending = visits.filter((visit) => visit.status === 'PENDING');
  if (pending.length >= offlineVisitLimit) return { kind: 'REFUSED', reason: 'FULL' };
  const duplicate = pending.some(
    (visit) =>
      visit.code === code &&
      visit.storeId === input.storeId &&
      now - Date.parse(visit.scannedAt) < offlineVisitDuplicateWindowMs,
  );
  if (duplicate) return { kind: 'REFUSED', reason: 'DUPLICATE' };
  return {
    kind: 'QUEUED',
    visits: [
      ...visits,
      {
        operationKey: input.operationKey,
        tenantId: input.tenantId,
        storeId: input.storeId,
        code,
        scannedAt: new Date(now).toISOString(),
        status: 'PENDING',
      },
    ],
  };
}

function isOfflineVisit(value: unknown): value is OfflineVisit {
  if (!value || typeof value !== 'object') return false;
  const visit = value as Record<string, unknown>;
  return (
    typeof visit.operationKey === 'string' &&
    typeof visit.tenantId === 'string' &&
    typeof visit.storeId === 'string' &&
    typeof visit.code === 'string' &&
    walletCardCode.test(visit.code) &&
    typeof visit.scannedAt === 'string' &&
    !Number.isNaN(Date.parse(visit.scannedAt)) &&
    (visit.status === 'PENDING' || visit.status === 'FAILED')
  );
}

export function readOfflineVisits(storage: Pick<Storage, 'getItem'>): OfflineVisit[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(offlineVisitsStorageKey) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isOfflineVisit) : [];
  } catch {
    return [];
  }
}

export function writeOfflineVisits(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  visits: readonly OfflineVisit[],
): void {
  if (visits.length === 0) storage.removeItem(offlineVisitsStorageKey);
  else storage.setItem(offlineVisitsStorageKey, JSON.stringify(visits));
}

export interface ReplayTransport {
  resolve(input: { tenantId: string; storeId: string; token: string }): Promise<{
    status: 'MEMBERSHIP_FOUND' | 'MEMBERSHIP_REQUIRED';
    membershipId?: string;
    membershipStatus?: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  }>;
  record(input: {
    tenantId: string;
    storeId: string;
    membershipId: string;
    operationKey: string;
    occurredAt: string;
  }): Promise<unknown>;
}

/** Erreur que le serveur a tranchée (4xx) : inutile de réessayer le même passage. */
export interface ReplayRejection {
  status: number;
  code: string;
}

export function failureMessage(rejection: ReplayRejection | 'EXPIRED' | 'NOT_ACTIVE'): string {
  if (rejection === 'EXPIRED') return 'Gardé plus de 24 heures : passage non envoyé.';
  if (rejection === 'NOT_ACTIVE') return 'Carte sans fidélité active : aucun gain.';
  if (rejection.code === 'QR_TOKEN_INVALID') return 'Carte inconnue ou révoquée pour ce commerce.';
  if (rejection.code === 'ACTIVITY_VISIT_TOO_SOON')
    return 'Déjà compté : un autre passage de ce client à moins de 10 minutes.';
  if (rejection.status === 401 || rejection.status === 403)
    return 'Accès retiré pour ce magasin : passage refusé.';
  return 'Passage refusé par le serveur.';
}

export interface ReplayResult {
  visits: OfflineVisit[];
  sent: number;
  /** Vrai si l'envoi s'est arrêté faute de réseau : les passages restants attendent. */
  interrupted: boolean;
}

/**
 * Envoie les passages en attente, dans l'ordre. Une erreur réseau arrête l'envoi et garde le
 * reste ; un refus du serveur marque le passage en échec, avec un message pour le caissier.
 */
export async function replayOfflineVisits(
  visits: readonly OfflineVisit[],
  transport: ReplayTransport,
  now: number,
  rejectionOf: (error: unknown) => ReplayRejection | null,
): Promise<ReplayResult> {
  const remaining: OfflineVisit[] = [];
  let sent = 0;
  let interrupted = false;
  for (const visit of visits) {
    if (interrupted || visit.status !== 'PENDING') {
      remaining.push(visit);
      continue;
    }
    if (now - Date.parse(visit.scannedAt) > offlineVisitMaxAgeMs) {
      remaining.push({ ...visit, status: 'FAILED', failure: failureMessage('EXPIRED') });
      continue;
    }
    const target = { tenantId: visit.tenantId, storeId: visit.storeId };
    try {
      const resolution = await transport.resolve({ ...target, token: visit.code });
      if (
        resolution.status !== 'MEMBERSHIP_FOUND' ||
        resolution.membershipStatus !== 'ACTIVE' ||
        !resolution.membershipId
      ) {
        remaining.push({ ...visit, status: 'FAILED', failure: failureMessage('NOT_ACTIVE') });
        continue;
      }
      await transport.record({
        ...target,
        membershipId: resolution.membershipId,
        operationKey: visit.operationKey,
        occurredAt: visit.scannedAt,
      });
      sent += 1;
    } catch (error) {
      const rejection = rejectionOf(error);
      if (rejection && rejection.status >= 400 && rejection.status < 500) {
        remaining.push({ ...visit, status: 'FAILED', failure: failureMessage(rejection) });
      } else {
        interrupted = true;
        remaining.push(visit);
      }
    }
  }
  return { visits: remaining, sent, interrupted };
}
