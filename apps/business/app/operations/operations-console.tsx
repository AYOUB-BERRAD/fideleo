'use client';

import { colors, spacing, typography } from '@fideleo/design-tokens';
import {
  Button,
  EmptyState,
  Feedback,
  ForbiddenState,
  LoadingState,
  Surface,
  TextField,
} from '@fideleo/ui-web';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  queueOfflineVisit,
  readOfflineVisits,
  replayOfflineVisits,
  walletCardCodeOf,
  writeOfflineVisits,
  type OfflineVisit,
  type ReplayRejection,
} from './_lib/offline-visits';
import { fulfillmentRefusalMessage, visitRefusalMessage } from './_lib/operation-messages';
import { createQrReader } from './_lib/qr-reader';
import { createServerClock } from './_lib/server-clock';

export interface OperationStore {
  storeId: string;
  storeName: string;
  canResolveQr: boolean;
  canEarn: boolean;
  canFulfill: boolean;
}

export interface OperationContext {
  tenantId: string;
  tenantName: string;
  staffMembershipId: string;
  role: 'OWNER' | 'MANAGER' | 'CASHIER' | 'MARKETING' | 'ANALYST';
  stores: OperationStore[];
}

export interface QrResolution {
  resolutionId: string;
  status: 'MEMBERSHIP_FOUND' | 'MEMBERSHIP_REQUIRED';
  membershipId?: string;
  membershipStatus?: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  expiresAt: string;
  /** Carte Wallet lue en caisse (FID-85) plutôt que QR à usage unique de l'application. */
  source?: 'WALLET_CARD';
}

export interface ActivityResult {
  activityId: string;
  status: 'ACCEPTED';
  unit: 'POINTS' | 'VISITS';
  earnedQuantity: string;
  balance: string;
  occurredAt: string;
  /** Récompense atteinte après ce passage (FID-99). */
  rewardReady?: { name: string; costUnits: string };
}

export interface ActivityIntent {
  operationKey: string;
  occurredAt: string;
}

export interface FulfillmentResult {
  redemptionId: string;
  redemptionState?: string;
  status: string;
}

export interface CounterRedemptionResult {
  redemptionId: string;
  rewardName: string;
  redemptionState?: string;
}

export interface OperationsTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  resolveQr(input: { tenantId: string; storeId: string; token: string }): Promise<QrResolution>;
  recordVisit(input: {
    tenantId: string;
    storeId: string;
    membershipId: string;
    operationKey: string;
    occurredAt: string;
  }): Promise<ActivityResult>;
  fulfill(input: {
    tenantId: string;
    storeId: string;
    nonce: string;
    operationKey: string;
  }): Promise<FulfillmentResult>;
  /** Retrait avec la carte Wallet et le code de retrait du client (FID-85). */
  redeemAtCounter?(input: {
    tenantId: string;
    storeId: string;
    resolutionId: string;
    withdrawalCode: string;
    operationKey: string;
  }): Promise<CounterRedemptionResult>;
}

export interface CameraSession {
  start(video: HTMLVideoElement, onCode: (code: string) => void): Promise<void>;
  stop(): void;
}

export class OperationApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const serverClock = createServerClock();

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  serverClock.observe(response.headers.get('date'));
  const payload = (await response.json().catch(() => null)) as
    | (T & { code?: string; detail?: string })
    | null;
  if (!response.ok) {
    throw new OperationApiError(
      response.status,
      payload?.code ?? 'NETWORK_ERROR',
      payload?.detail ?? `Erreur HTTP ${response.status}.`,
    );
  }
  if (!payload) throw new Error('Réponse serveur vide.');
  return payload;
}

/** Commerces du compte connecté, même si ce navigateur est aussi activé comme caisse (FID-95). */
export const ownerContextsTransport: Pick<OperationsTransport, 'contexts'> = {
  contexts: () => request('/caisses/api/contexts'),
};

export const browserOperationsTransport: OperationsTransport = {
  contexts: () => request('/operations/api/contexts'),
  resolveQr: (input) =>
    request('/operations/api/qr', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  recordVisit: (input) =>
    request('/operations/api/activity', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  fulfill: (input) =>
    request('/operations/api/fulfillment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  redeemAtCounter: (input) =>
    request('/operations/api/counter-redemption', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};

/** Pas de réseau, ou serveur injoignable : rien n'a été décidé côté serveur (FID-94). */
export function isNetworkFailure(error: unknown): boolean {
  if (!(error instanceof OperationApiError)) return true;
  return error.status === 502 || error.status === 503 || error.status === 504;
}

/**
 * Une session à renouveler n'est pas un refus du passage : il reste en attente et part après la
 * reconnexion (FID-102). Une caisse coupée reçoit un autre code et reste refusée.
 */
export function replayRejection(error: unknown): ReplayRejection | null {
  return error instanceof OperationApiError &&
    !isNetworkFailure(error) &&
    error.code !== 'SESSION_EXPIRED'
    ? { status: error.status, code: error.code }
    : null;
}

function offlineTime(iso: string): string {
  return new Intl.DateTimeFormat('fr-MA', { hour: '2-digit', minute: '2-digit' }).format(
    new Date(iso),
  );
}

/** Message au caissier après un retrait refusé (FID-85). */
export function counterRedemptionMessage(code: string): string {
  switch (code) {
    case 'REDEMPTION_COUNTER_CODE_INVALID':
      return 'Code de retrait incorrect. Demandez au client de relire sa carte.';
    case 'REDEMPTION_COUNTER_CODE_LOCKED':
      return 'Trop de codes faux : retraits bloqués 15 minutes pour cette carte.';
    case 'REDEMPTION_COUNTER_NO_REWARD':
      return 'Aucune récompense disponible sur cette carte.';
    case 'REDEMPTION_COUNTER_READING_INVALID':
      return 'Lecture de carte expirée ou déjà utilisée. Scannez de nouveau la carte.';
    case 'REDEMPTION_INSUFFICIENT_STOCK':
      return 'Récompense en rupture dans ce magasin.';
    default:
      return 'Retrait incertain. Réessayez avec le même code.';
  }
}

export function createBrowserCameraSession(): CameraSession {
  let stream: MediaStream | null = null;
  let attachedVideo: HTMLVideoElement | null = null;
  let frame: number | null = null;
  let stopped = false;

  const stopStream = (target: MediaStream) => {
    for (const track of target.getTracks()) track.stop();
    if (attachedVideo?.srcObject === target) attachedVideo.srcObject = null;
    if (stream === target) stream = null;
  };

  return {
    async start(video, onCode) {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('CAMERA_UNSUPPORTED');
      stopped = false;
      const acquired = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      if (stopped) {
        stopStream(acquired);
        return;
      }
      stream = acquired;
      attachedVideo = video;
      video.srcObject = acquired;
      await video.play();
      if (stopped) {
        if (stream === acquired) stopStream(acquired);
        return;
      }
      const read = await createQrReader();
      if (stopped) return;
      const scan = async () => {
        if (stopped) return;
        try {
          const code = await read(video);
          if (stopped) return;
          if (code) {
            onCode(code);
            return;
          }
        } catch {
          // A transient frame decode error is not a permission or transport failure.
        }
        if (stopped) return;
        frame = requestAnimationFrame(() => void scan());
      };
      frame = requestAnimationFrame(() => void scan());
    },
    stop() {
      stopped = true;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      if (stream) stopStream(stream);
      attachedVideo = null;
    },
  };
}

function CameraCapture({
  label,
  onCode,
  sessionFactory = createBrowserCameraSession,
}: {
  label: string;
  onCode: (code: string) => void;
  sessionFactory?: () => CameraSession;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<CameraSession | null>(null);
  const [cameraState, setCameraState] = useState<'IDLE' | 'STARTING' | 'ACTIVE' | 'ERROR'>('IDLE');
  const [cameraMessage, setCameraMessage] = useState('');

  const stop = useCallback(() => {
    session.current?.stop();
    session.current = null;
    setCameraState('IDLE');
  }, []);

  useEffect(() => stop, [stop]);

  const start = async () => {
    if (!video.current) return;
    session.current?.stop();
    const next = sessionFactory();
    session.current = next;
    setCameraMessage('');
    // Visible dès le démarrage : Safari ne lit pas les images d'une vidéo masquée.
    setCameraState('STARTING');
    try {
      await next.start(video.current, (code) => {
        if (session.current !== next) return;
        next.stop();
        session.current = null;
        setCameraState('IDLE');
        onCode(code);
      });
      if (session.current !== next) {
        next.stop();
        return;
      }
      setCameraState('ACTIVE');
    } catch (error) {
      next.stop();
      if (session.current !== next) return;
      session.current = null;
      setCameraState('ERROR');
      setCameraMessage(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Accès caméra refusé. Collez le code sécurisé ci-dessous.'
          : 'Caméra indisponible. Collez le code sécurisé ci-dessous.',
      );
    }
  };

  return (
    <div style={{ display: 'grid', gap: spacing.sm }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
        <Button type="button" variant="secondary" onClick={() => void start()}>
          {label}
        </Button>
        {cameraState === 'ACTIVE' ? (
          <Button type="button" variant="secondary" onClick={stop}>
            Arrêter la caméra
          </Button>
        ) : null}
      </div>
      <video
        ref={video}
        aria-label="Aperçu caméra local"
        muted
        playsInline
        hidden={cameraState !== 'ACTIVE' && cameraState !== 'STARTING'}
        style={{ inlineSize: '100%', maxInlineSize: 480 }}
      />
      {cameraMessage ? <Feedback tone="warning">{cameraMessage}</Feedback> : null}
    </div>
  );
}

const preferenceKey = 'fideleo.business.operation-context.v1';

function operationId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function createActivityIntent(now: () => number): ActivityIntent {
  return { operationKey: operationId(), occurredAt: new Date(now()).toISOString() };
}

function roleLabel(role: OperationContext['role']): string {
  return {
    OWNER: 'Propriétaire',
    MANAGER: 'Manager',
    CASHIER: 'Caisse',
    MARKETING: 'Marketing',
    ANALYST: 'Analyse',
  }[role];
}

export function OperationsConsole({
  transport = browserOperationsTransport,
  cameraFactory = createBrowserCameraSession,
  revalidationMs = 30_000,
  now = serverClock.now,
  emptyState,
}: {
  transport?: OperationsTransport;
  /** Écran du compte sans commerce ; une caisse activée garde le message par défaut (FID-99). */
  emptyState?: ReactNode;
  cameraFactory?: () => CameraSession;
  revalidationMs?: number;
  now?: () => number;
}) {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [selection, setSelection] = useState<{ tenantId: string; storeId: string } | null>(null);
  const [contextMessage, setContextMessage] = useState('');
  const [qrCode, setQrCode] = useState('');
  const [qrResolution, setQrResolution] = useState<QrResolution | null>(null);
  const [qrPending, setQrPending] = useState(false);
  const [qrMessage, setQrMessage] = useState('');
  const [activityPending, setActivityPending] = useState(false);
  const [activityMessage, setActivityMessage] = useState('');
  const [activityResult, setActivityResult] = useState<ActivityResult | null>(null);
  /** Passage déjà enregistré pour la lecture en cours : elle ne sert plus qu'au retrait (FID-99). */
  const [visitRecorded, setVisitRecorded] = useState(false);
  /** Fiche du client dont le passage vient d'être enregistré, pour l'annuler (FID-104). */
  const [correctionHref, setCorrectionHref] = useState<string | null>(null);
  const [nonce, setNonce] = useState('');
  const [fulfillmentPending, setFulfillmentPending] = useState(false);
  const [fulfillmentMessage, setFulfillmentMessage] = useState('');
  const [fulfillmentDone, setFulfillmentDone] = useState(false);
  const requestGeneration = useRef(0);
  const activityIntent = useRef<ActivityIntent | null>(null);
  const fulfillmentKey = useRef(operationId());
  const [withdrawalCode, setWithdrawalCode] = useState('');
  const [counterPending, setCounterPending] = useState(false);
  const [counterMessage, setCounterMessage] = useState('');
  const [counterDone, setCounterDone] = useState(false);
  const counterKey = useRef(operationId());
  const counterInFlight = useRef(false);
  const activityInFlight = useRef(false);
  const fulfillmentInFlight = useRef(false);
  const contextInvalidated = useRef(false);
  const [offline, setOffline] = useState(false);
  const contextsLoaded = useRef(false);
  const [offlineCandidate, setOfflineCandidate] = useState<string | null>(null);
  const [offlineMessage, setOfflineMessage] = useState('');
  const [offlineVisits, setOfflineVisits] = useState<OfflineVisit[]>([]);
  const offlineVisitsRef = useRef<OfflineVisit[]>([]);
  const replayInFlight = useRef(false);

  const storeOfflineVisits = useCallback((next: OfflineVisit[]) => {
    offlineVisitsRef.current = next;
    setOfflineVisits(next);
    writeOfflineVisits(localStorage, next);
  }, []);

  const sendOfflineVisits = useCallback(async () => {
    if (replayInFlight.current) return;
    const snapshot = offlineVisitsRef.current;
    if (!snapshot.some((visit) => visit.status === 'PENDING')) return;
    replayInFlight.current = true;
    try {
      const result = await replayOfflineVisits(
        snapshot,
        { resolve: transport.resolveQr, record: transport.recordVisit },
        now(),
        replayRejection,
      );
      // Les passages gardés pendant l'envoi sont ajoutés après ceux déjà traités.
      const known = new Set(snapshot.map((visit) => visit.operationKey));
      const added = offlineVisitsRef.current.filter((visit) => !known.has(visit.operationKey));
      storeOfflineVisits([...result.visits, ...added]);
      setOffline(result.interrupted);
      const failed = result.visits.filter((visit) => visit.status === 'FAILED').length;
      if (result.sent > 0 || failed > 0)
        setOfflineMessage(
          `${result.sent} passage${result.sent > 1 ? 's' : ''} hors ligne envoyé${result.sent > 1 ? 's' : ''}` +
            (failed > 0 ? ` · ${failed} refusé${failed > 1 ? 's' : ''}, voir la liste.` : '.'),
        );
    } finally {
      replayInFlight.current = false;
    }
  }, [now, storeOfflineVisits, transport]);

  useEffect(() => {
    const stored = readOfflineVisits(localStorage);
    offlineVisitsRef.current = stored;
    setOfflineVisits(stored);
    const back = () => {
      // Réseau revenu : sans passage en attente, rien d'autre n'effacerait « hors ligne ».
      if (!offlineVisitsRef.current.some((visit) => visit.status === 'PENDING')) setOffline(false);
      void sendOfflineVisits();
    };
    const lost = () => setOffline(true);
    window.addEventListener('online', back);
    window.addEventListener('offline', lost);
    return () => {
      window.removeEventListener('online', back);
      window.removeEventListener('offline', lost);
    };
  }, [sendOfflineVisits]);

  const selectedContext = contexts?.find((item) => item.tenantId === selection?.tenantId);
  const selectedStore = selectedContext?.stores.find((item) => item.storeId === selection?.storeId);

  const choose = useCallback((next: { tenantId: string; storeId: string } | null) => {
    contextInvalidated.current = false;
    setSelection(next);
    setContextMessage('');
    setQrResolution(null);
    setQrMessage('');
    setActivityMessage('');
    setActivityResult(null);
    activityIntent.current = null;
    setFulfillmentMessage('');
    if (next) localStorage.setItem(preferenceKey, JSON.stringify(next));
    else localStorage.removeItem(preferenceKey);
  }, []);

  const loadContexts = useCallback(async () => {
    const generation = requestGeneration.current + 1;
    requestGeneration.current = generation;
    try {
      const response = await transport.contexts();
      if (requestGeneration.current !== generation) return;
      contextsLoaded.current = true;
      setContexts(response.contexts);
      setOffline(false);
      void sendOfflineVisits();
      if (!contextInvalidated.current) setContextMessage('');
      setSelection((current) => {
        let candidate = current;
        if (!candidate) {
          try {
            candidate = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null') as typeof current;
          } catch {
            localStorage.removeItem(preferenceKey);
          }
        }
        const valid = response.contexts
          .find((context) => context.tenantId === candidate?.tenantId)
          ?.stores.some((store) => store.storeId === candidate?.storeId);
        if (valid) {
          contextInvalidated.current = false;
          return candidate;
        }
        if (candidate) {
          contextInvalidated.current = true;
          localStorage.removeItem(preferenceKey);
          setQrResolution(null);
          setContextMessage('Votre accès à ce magasin a été retiré.');
          return null;
        }
        if (contextInvalidated.current) return null;
        if (response.contexts.length === 1 && response.contexts[0]!.stores.length === 1) {
          const only = {
            tenantId: response.contexts[0]!.tenantId,
            storeId: response.contexts[0]!.stores[0]!.storeId,
          };
          localStorage.setItem(preferenceKey, JSON.stringify(only));
          return only;
        }
        return null;
      });
    } catch (error) {
      if (requestGeneration.current !== generation) return;
      if (isNetworkFailure(error) && contextsLoaded.current) {
        // Hors ligne : on garde le magasin choisi pour garder des passages ; le serveur
        // revalidera l'accès au moment de l'envoi (ADR-023).
        setOffline(true);
        return;
      }
      const revoked = error instanceof OperationApiError && error.status === 401;
      setContextMessage(
        revoked
          ? 'Cette caisse a été coupée ou la session a expiré. Demandez un nouveau code au propriétaire, ou reconnectez-vous.'
          : 'Impossible de vérifier vos accès. Les opérations sont suspendues.',
      );
      // Sans cela, un premier chargement refusé resterait sur « Vérification… » (FID-98).
      if (revoked || !contextsLoaded.current) setContexts([]);
      setSelection(null);
    }
  }, [sendOfflineVisits, transport]);

  useEffect(() => {
    void loadContexts();
    const interval =
      revalidationMs > 0 ? window.setInterval(() => void loadContexts(), revalidationMs) : null;
    const visible = () => {
      if (document.visibilityState === 'visible') void loadContexts();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      requestGeneration.current += 1;
      if (interval !== null) window.clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [loadContexts, revalidationMs]);

  useEffect(() => {
    if (!qrResolution) return;
    const delay = Math.max(0, Date.parse(qrResolution.expiresAt) - now());
    const timeout = window.setTimeout(() => {
      setQrResolution(null);
      setQrMessage('La lecture a expiré. Scannez de nouveau la carte du client.');
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [now, qrResolution]);

  const resolveCode = async (code: string) => {
    if (!selection || !selectedStore?.canResolveQr || qrPending) return;
    setQrCode(code);
    setQrPending(true);
    setQrMessage('');
    setQrResolution(null);
    setVisitRecorded(false);
    setOfflineCandidate(null);
    // Nouveau client : ne jamais laisser à l'écran le résultat du client précédent.
    setActivityResult(null);
    setActivityMessage('');
    setCounterMessage('');
    setWithdrawalCode('');
    activityIntent.current = null;
    try {
      const result = await transport.resolveQr({ ...selection, token: code });
      setQrResolution(result);
      setQrMessage(
        result.status === 'MEMBERSHIP_REQUIRED'
          ? 'Le client doit rejoindre cette enseigne depuis son application.'
          : result.membershipStatus === 'ACTIVE'
            ? 'Client identifié. Fidélité active.'
            : 'Client identifié, mais la fidélité ne permet pas un gain.',
      );
      setQrCode('');
      activityIntent.current = createActivityIntent(now);
    } catch (error) {
      if (isNetworkFailure(error)) {
        setOffline(true);
        const walletCode = walletCardCodeOf(code);
        if (walletCode && selectedStore.canEarn) {
          setOfflineCandidate(walletCode);
          setQrMessage('Pas de réseau. Gardez ce passage : il sera envoyé au retour du réseau.');
        } else {
          setQrMessage(
            'Pas de réseau. Hors ligne, seule la carte Wallet du client permet de garder un passage.',
          );
        }
        return;
      }
      setQrMessage(
        error instanceof OperationApiError && error.code === 'QR_TOKEN_INVALID'
          ? 'Ce code n’est plus valide. Demandez au client de le renouveler.'
          : 'Lecture impossible. Vérifiez le réseau puis réessayez.',
      );
      if (error instanceof OperationApiError && [401, 403].includes(error.status))
        void loadContexts();
    } finally {
      setQrPending(false);
    }
  };

  const keepOfflineVisit = () => {
    if (!selection || !offlineCandidate || !selectedStore?.canEarn) return;
    const scanned = offlineCandidate;
    const outcome = queueOfflineVisit(
      offlineVisitsRef.current,
      { ...selection, token: scanned, operationKey: operationId() },
      now(),
    );
    setOfflineCandidate(null);
    setQrCode('');
    if (outcome.kind === 'QUEUED') {
      storeOfflineVisits(outcome.visits);
      setQrMessage('');
      setOfflineMessage(
        'Passage gardé. Aucun tampon n’est encore crédité : il le sera au retour du réseau.',
      );
      return;
    }
    setQrMessage(
      outcome.reason === 'DUPLICATE'
        ? 'Ce client a déjà un passage gardé il y a moins de 10 minutes.'
        : outcome.reason === 'FULL'
          ? 'Trop de passages en attente (100). Attendez le retour du réseau.'
          : 'Hors ligne, seule la carte Wallet du client permet de garder un passage.',
    );
  };

  const clearFailedOfflineVisits = () =>
    storeOfflineVisits(offlineVisitsRef.current.filter((visit) => visit.status !== 'FAILED'));

  const recordVisit = async () => {
    if (
      activityInFlight.current ||
      visitRecorded ||
      !selection ||
      !selectedStore?.canEarn ||
      qrResolution?.status !== 'MEMBERSHIP_FOUND' ||
      qrResolution.membershipStatus !== 'ACTIVE' ||
      !qrResolution.membershipId
    )
      return;
    activityInFlight.current = true;
    setActivityPending(true);
    setActivityMessage('');
    const intent = activityIntent.current ?? createActivityIntent(now);
    activityIntent.current = intent;
    try {
      const result = await transport.recordVisit({
        ...selection,
        membershipId: qrResolution.membershipId,
        ...intent,
      });
      setActivityResult(result);
      setCorrectionHref(
        selectedContext && ['OWNER', 'MANAGER'].includes(selectedContext.role)
          ? `/customers?tenantId=${selection.tenantId}&membershipId=${qrResolution.membershipId}`
          : null,
      );
      setActivityMessage('Passage enregistré. La carte du client est mise à jour.');
      setQrMessage('');
      // Récompense atteinte : la lecture reste ouverte pour la remettre sans rescanner la carte.
      if (result.rewardReady && qrResolution.source === 'WALLET_CARD') setVisitRecorded(true);
      else setQrResolution(null);
      activityIntent.current = createActivityIntent(now);
    } catch (error) {
      const refusal =
        error instanceof OperationApiError ? visitRefusalMessage(error.status, error.code) : null;
      setActivityMessage(refusal ?? 'Résultat incertain. Réessayez avec la même opération.');
      // Refus certain : la prochaine tentative est une nouvelle opération.
      if (refusal) activityIntent.current = null;
      if (error instanceof OperationApiError && [401, 403].includes(error.status))
        void loadContexts();
    } finally {
      activityInFlight.current = false;
      setActivityPending(false);
    }
  };

  const fulfill = async (code = nonce) => {
    if (fulfillmentInFlight.current || !selection || !selectedStore?.canFulfill || !code) return;
    fulfillmentInFlight.current = true;
    setFulfillmentPending(true);
    setFulfillmentMessage('');
    setFulfillmentDone(false);
    try {
      const result = await transport.fulfill({
        ...selection,
        nonce: code,
        operationKey: fulfillmentKey.current,
      });
      const done = result.redemptionState === 'FULFILLED';
      setFulfillmentDone(done);
      setFulfillmentMessage(
        done
          ? 'Récompense remise.'
          : 'Récompense non remise : ce code n’est plus valable. Demandez un nouveau code au client.',
      );
      setNonce('');
      fulfillmentKey.current = operationId();
    } catch (error) {
      const refusal =
        error instanceof OperationApiError
          ? fulfillmentRefusalMessage(error.status, error.code)
          : null;
      setFulfillmentMessage(refusal ?? 'Validation incertaine. Réessayez avec le même code.');
      if (refusal) fulfillmentKey.current = operationId();
      if (error instanceof OperationApiError && [401, 403].includes(error.status))
        void loadContexts();
    } finally {
      fulfillmentInFlight.current = false;
      setFulfillmentPending(false);
    }
  };

  const redeemAtCounter = async () => {
    if (
      counterInFlight.current ||
      !transport.redeemAtCounter ||
      !selection ||
      !selectedStore?.canFulfill ||
      qrResolution?.source !== 'WALLET_CARD' ||
      !/^[0-9]{4}$/u.test(withdrawalCode)
    )
      return;
    counterInFlight.current = true;
    setCounterPending(true);
    setCounterMessage('');
    setCounterDone(false);
    try {
      const result = await transport.redeemAtCounter({
        ...selection,
        resolutionId: qrResolution.resolutionId,
        withdrawalCode,
        operationKey: counterKey.current,
      });
      setCounterDone(true);
      setActivityResult(null);
      setActivityMessage('');
      setCounterMessage(`${result.rewardName} : récompense remise, carte mise à jour.`);
      setWithdrawalCode('');
      setQrResolution(null);
      counterKey.current = operationId();
    } catch (error) {
      const code = error instanceof OperationApiError ? error.code : 'NETWORK_ERROR';
      setCounterMessage(counterRedemptionMessage(code));
      // Un refus certain ouvre une nouvelle opération ; un résultat incertain garde la même clé.
      if (error instanceof OperationApiError && error.status >= 400 && error.status < 500)
        counterKey.current = operationId();
      if (error instanceof OperationApiError && [401, 403].includes(error.status))
        void loadContexts();
    } finally {
      counterInFlight.current = false;
      setCounterPending(false);
    }
  };

  const tenantOptions = useMemo(() => contexts ?? [], [contexts]);
  if (!contexts) return <LoadingState title="Vérification de vos accès magasin" />;
  if (contexts.length === 0 && !contextMessage && emptyState) return emptyState;
  if (contexts.length === 0)
    return (
      <ForbiddenState
        title="Caisse indisponible"
        description={contextMessage || 'Aucun magasin ouvert ne vous est attribué.'}
        action={<Button onClick={() => void loadContexts()}>Revérifier mes accès</Button>}
      />
    );

  return (
    <div style={{ color: colors.textPrimary, display: 'grid', gap: spacing.lg }}>
      <Surface elevated>
        <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
          Votre magasin
        </h2>
        <p>Choisissez l’enseigne et le magasin où vous travaillez.</p>
        {contextMessage ? <Feedback tone="warning">{contextMessage}</Feedback> : null}
        <div style={{ display: 'grid', gap: spacing.md }}>
          <label>
            Enseigne
            <select
              aria-label="Enseigne"
              value={selection?.tenantId ?? ''}
              onChange={(event) => {
                const context = tenantOptions.find((item) => item.tenantId === event.target.value);
                choose(
                  context
                    ? { tenantId: context.tenantId, storeId: context.stores[0]?.storeId ?? '' }
                    : null,
                );
              }}
            >
              <option value="">Choisir une enseigne</option>
              {tenantOptions.map((context) => (
                <option key={context.tenantId} value={context.tenantId}>
                  {context.tenantName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Magasin
            <select
              aria-label="Magasin"
              disabled={!selectedContext}
              value={selection?.storeId ?? ''}
              onChange={(event) =>
                choose(
                  selectedContext
                    ? { tenantId: selectedContext.tenantId, storeId: event.target.value }
                    : null,
                )
              }
            >
              <option value="">Choisir un magasin</option>
              {(selectedContext?.stores ?? []).map((store) => (
                <option key={store.storeId} value={store.storeId}>
                  {store.storeName}
                </option>
              ))}
            </select>
          </label>
        </div>
        {selectedContext && selectedStore ? (
          <p role="status">
            Enseigne : {selectedContext.tenantName} · Magasin : {selectedStore.storeName} · Rôle :{' '}
            {roleLabel(selectedContext.role)}
          </p>
        ) : null}
      </Surface>

      {!selectedStore ? (
        <EmptyState
          title="Choisissez votre magasin"
          description="Votre accès est vérifié avant chaque passage."
        />
      ) : (
        <>
          {offline || offlineVisits.length > 0 || offlineMessage ? (
            <OfflinePanel
              offline={offline}
              visits={offlineVisits}
              message={offlineMessage}
              onSend={() => void sendOfflineVisits()}
              onClearFailed={clearFailedOfflineVisits}
            />
          ) : null}
          {selectedStore.canResolveQr ? (
            <Surface>
              <p className="page-header__eyebrow">Identification</p>
              <h2>Identifier un client</h2>
              <CameraCapture
                label="Scanner le QR client"
                onCode={(code) => void resolveCode(code)}
                sessionFactory={cameraFactory}
              />
              <TextField
                label="Code sécurisé du client"
                autoComplete="off"
                value={qrCode}
                onChange={(event) => setQrCode(event.target.value)}
              />
              <Button
                loading={qrPending}
                disabled={!qrCode}
                onClick={() => void resolveCode(qrCode)}
              >
                Identifier le client
              </Button>
              {qrMessage ? (
                <Feedback
                  tone={qrResolution?.status === 'MEMBERSHIP_FOUND' ? 'success' : 'warning'}
                >
                  {qrMessage}
                </Feedback>
              ) : null}
              {offlineCandidate ? (
                <div style={{ marginBlockStart: spacing.md }}>
                  <Button onClick={keepOfflineVisit}>Garder le passage hors ligne</Button>
                </div>
              ) : null}
              {qrResolution?.status === 'MEMBERSHIP_FOUND' &&
              qrResolution.membershipStatus === 'ACTIVE' &&
              selectedStore.canEarn &&
              !visitRecorded ? (
                <div style={{ marginBlockStart: spacing.md }}>
                  <h3>Enregistrer un passage</h3>
                  <p>Un seul appui par passage : le tampon ou les points sont ajoutés aussitôt.</p>
                  <Button loading={activityPending} onClick={() => void recordVisit()}>
                    Enregistrer une visite
                  </Button>
                </div>
              ) : null}
              {qrResolution?.status === 'MEMBERSHIP_FOUND' &&
              qrResolution.source === 'WALLET_CARD' &&
              qrResolution.membershipStatus === 'ACTIVE' &&
              selectedStore.canFulfill &&
              transport.redeemAtCounter ? (
                <div style={{ marginBlockStart: spacing.md }}>
                  <h3>Retirer la récompense de la carte</h3>
                  <p>
                    Demandez au client le code de retrait à 4 chiffres affiché sur sa carte Wallet.
                  </p>
                  <TextField
                    label="Code de retrait"
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength={4}
                    value={withdrawalCode}
                    onChange={(event) =>
                      setWithdrawalCode(event.target.value.replace(/[^0-9]/gu, '').slice(0, 4))
                    }
                  />
                  <Button
                    loading={counterPending}
                    disabled={withdrawalCode.length !== 4}
                    onClick={() => void redeemAtCounter()}
                  >
                    Remettre la récompense
                  </Button>
                </div>
              ) : null}
              {counterMessage ? (
                <Feedback tone={counterDone ? 'success' : 'warning'}>{counterMessage}</Feedback>
              ) : null}
              {activityMessage ? (
                <Feedback tone={activityResult ? 'success' : 'warning'}>{activityMessage}</Feedback>
              ) : null}
              {activityResult ? (
                <p role="status">
                  Ajouté : {activityResult.earnedQuantity}{' '}
                  {activityResult.unit === 'POINTS' ? 'points' : 'passage(s)'} · Total :{' '}
                  {activityResult.balance}
                </p>
              ) : null}
              {activityResult && correctionHref ? (
                <p>
                  Erreur de saisie ? <a href={correctionHref}>Annuler depuis la fiche du client</a>
                </p>
              ) : null}
              {activityResult?.rewardReady ? (
                <Feedback tone="success" heading="Récompense prête">
                  {activityResult.rewardReady.name}.{' '}
                  {visitRecorded && selectedStore.canFulfill
                    ? 'Pour la remettre maintenant, saisissez le code à 4 chiffres affiché au dos de la carte du client.'
                    : 'Prévenez le client : il peut la demander dès maintenant.'}
                </Feedback>
              ) : null}
            </Surface>
          ) : null}

          {selectedStore.canFulfill ? (
            <Surface>
              <p className="page-header__eyebrow">Remise</p>
              <h2>Remettre une récompense</h2>
              <CameraCapture
                label="Scanner le code de remise"
                onCode={(code) => {
                  setNonce(code);
                  void fulfill(code);
                }}
                sessionFactory={cameraFactory}
              />
              <TextField
                label="Code de remise"
                autoComplete="off"
                value={nonce}
                onChange={(event) => setNonce(event.target.value)}
              />
              <Button loading={fulfillmentPending} disabled={!nonce} onClick={() => void fulfill()}>
                Valider la remise
              </Button>
              {fulfillmentMessage ? (
                <Feedback tone={fulfillmentDone ? 'success' : 'warning'}>
                  {fulfillmentMessage}
                </Feedback>
              ) : null}
            </Surface>
          ) : null}

          {!selectedStore.canResolveQr && !selectedStore.canEarn && !selectedStore.canFulfill ? (
            <ForbiddenState
              title="Aucune action autorisée"
              description="Votre rôle permet de consulter ce magasin, mais pas d’enregistrer un passage ni de remettre une récompense."
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function OfflinePanel({
  offline,
  visits,
  message,
  onSend,
  onClearFailed,
}: {
  offline: boolean;
  visits: OfflineVisit[];
  message: string;
  onSend: () => void;
  onClearFailed: () => void;
}) {
  const pending = visits.filter((visit) => visit.status === 'PENDING');
  const failed = visits.filter((visit) => visit.status === 'FAILED');
  return (
    <Surface>
      <p className="page-header__eyebrow">Hors ligne</p>
      <h2>Passages hors ligne</h2>
      {offline ? (
        <Feedback tone="warning">
          Pas de réseau. Les passages avec la carte Wallet sont gardés et envoyés au retour du
          réseau. Les récompenses restent indisponibles.
        </Feedback>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      <p>
        {pending.length === 0
          ? 'Aucun passage en attente d’envoi.'
          : `${pending.length} passage${pending.length > 1 ? 's' : ''} en attente d’envoi.`}
      </p>
      {pending.length > 0 ? <Button onClick={onSend}>Envoyer maintenant</Button> : null}
      {failed.length > 0 ? (
        <>
          <h3>Passages refusés</h3>
          <ul>
            {failed.map((visit) => (
              <li key={visit.operationKey}>
                Carte …{visit.code.slice(-4)} à {offlineTime(visit.scannedAt)} : {visit.failure}
              </li>
            ))}
          </ul>
          <Button variant="secondary" onClick={onClearFailed}>
            Effacer les passages refusés
          </Button>
        </>
      ) : null}
    </Surface>
  );
}
