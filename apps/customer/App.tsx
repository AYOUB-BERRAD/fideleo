import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { colors, spacing, typography } from '@fideleo/design-tokens';
import {
  Button as DesignButton,
  Card,
  EmptyState,
  ErrorState,
  Feedback,
  LoadingState,
  TextField,
} from '@fideleo/ui-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Crypto from 'expo-crypto';
import {
  BackHandler,
  Button,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import {
  GeneratedCustomerApi,
  CustomerApiError,
  type ConsentPolicyList,
  type CurrentConsentList,
  type CustomerDataExport,
  type CustomerExportGrant,
  type CustomerMerchantList,
  type CustomerLoyalty,
  type CustomerChallenges,
  type CustomerStreaks,
  type CustomerQrToken,
  type CustomerRewardGrantList,
  type CustomerRewardList,
  type CustomerRedemptionList,
  type CustomerSession,
  type MembershipList,
} from './src/api';
import { parseFideleoDeepLink, type FideleoDeepLink } from './src/deep-links';
import {
  customerDirection,
  formatCustomerDate,
  normalizeCustomerLocale,
  translate,
} from './src/i18n';
import {
  readNotificationPermission,
  requestNotificationPermission,
  type CustomerNotificationPermission,
} from './src/notification-permissions';
import {
  historySourceLabel,
  loyaltyUnitLabel,
  mergeLoyaltyHistory,
  type CustomerLoyaltyHistoryEntry,
} from './src/customer-loyalty-view';
import {
  mergeMembershipPage,
  mergeMerchantPage,
  parentScreen,
  qrTokenIsUsable,
  type CustomerScreen,
} from './src/customer-home-view';
import { readCustomerAuthConfig, type CustomerAuthConfig } from './src/config';
import { createCustomerRedirectUri, validateAuthorizationCallback } from './src/oauth';
import { serverNow } from './src/server-clock';
import { CustomerSessionManager } from './src/session-manager';
import {
  CustomerRequestContext,
  type CustomerRequestKind,
  type CustomerSessionToken,
  type CustomerRequestToken,
} from './src/customer-request-context';
import { mergeRewardGrantPage, rewardGrantValidityLabel } from './src/reward-grants-view';
import {
  customerChallengeViewModels,
  customerStreakViewModels,
  customerTierViewModel,
  historicalStreakReviews,
  historicalStreakReviewCountLabel,
} from './src/customer-engagement-view';
import {
  ExpoSecureCustomerAuthorizationStorage,
  ExpoSecureCustomerRedemptionIntentStorage,
  ExpoSecureCustomerSessionStorage,
  type PendingRedemptionIntent,
} from './src/session-storage';

WebBrowser.maybeCompleteAuthSession();

type CustomerContent =
  | { kind: 'reward'; item: CustomerRewardList['items'][number] }
  | { kind: 'benefit'; item: CustomerRewardGrantList['items'][number] }
  | { kind: 'redemption'; item: CustomerRedemptionList['items'][number] };

type LoyaltyFreshness = {
  customerId: string;
  membershipId: string;
  status: 'CURRENT' | 'REFRESH_REQUIRED';
};

type PendingDeepLink = {
  customerId: string | null;
  destination: FideleoDeepLink;
};

/** Au plus 500 enseignes lues pour retrouver les noms : l'accueil ne parcourt pas tout l'annuaire. */
const MERCHANT_PAGES_MAXIMUM = 10;

function conditionsLabel(conditions: CustomerRewardList['items'][number]['conditions']): string {
  return conditions.kind === 'ALWAYS' ? 'toujours' : conditions.summary;
}

/** Écran sans liste : défile sur un petit téléphone et laisse le clavier ouvert au premier appui. */
function Screen({
  accessibilityLabel,
  centered = false,
  children,
  direction,
}: {
  accessibilityLabel?: string;
  centered?: boolean;
  children: ReactNode;
  direction?: 'ltr' | 'rtl';
}) {
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ backgroundColor: colors.background, direction, flex: 1 }}
    >
      <ScrollView
        accessibilityLabel={accessibilityLabel}
        contentContainerStyle={{
          flexGrow: 1,
          gap: spacing.md,
          justifyContent: centered ? 'center' : 'flex-start',
          padding: spacing.xl,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const redemptionStateLabels: Record<string, string> = {
  RESERVED: 'réservée, à retirer en magasin',
  FULFILLED: 'remise',
  CANCELLED: 'annulée',
  EXPIRED: 'expirée',
};

function redemptionStateLabel(item: CustomerRedemptionList['items'][number]): string {
  const state = redemptionState(item);
  return redemptionStateLabels[state] ?? state;
}

function redemptionState(item: CustomerRedemptionList['items'][number]) {
  return item.redemptionState ?? item.status;
}

function ConfiguredCustomerApp({ config }: { config: CustomerAuthConfig }) {
  const locale = useMemo(
    () => normalizeCustomerLocale(Intl.DateTimeFormat().resolvedOptions().locale),
    [],
  );
  const direction = customerDirection(locale);
  const [session, setSession] = useState<CustomerSession | null>(null);
  const [restoration, setRestoration] = useState<'PENDING' | 'DONE' | 'FAILED'>('PENDING');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('Chargement de la session…');
  const [membershipPage, setMembershipPage] = useState<MembershipList | null>(null);
  const memberships = membershipPage?.items ?? [];
  const [membershipMerchants, setMembershipMerchants] = useState<CustomerMerchantList['items']>([]);
  const [discoveryResults, setDiscoveryResults] = useState<CustomerMerchantList | null>(null);
  const [merchantQuery, setMerchantQuery] = useState('');
  const [publicDiscoveryTenant, setPublicDiscoveryTenant] = useState<string | null>(null);
  const [selectedMerchant, setSelectedMerchant] = useState<
    CustomerMerchantList['items'][number] | null
  >(null);
  const [qrToken, setQrToken] = useState<CustomerQrToken | null>(null);
  const [clock, setClock] = useState(serverNow);
  const [screen, setScreen] = useState<CustomerScreen>('home');
  const [selectedMembership, setSelectedMembership] = useState('');
  const [catalogue, setCatalogue] = useState<CustomerRewardList | null>(null);
  const [benefits, setBenefits] = useState<CustomerRewardGrantList | null>(null);
  const [redemptions, setRedemptions] = useState<CustomerRedemptionList | null>(null);
  const [loyalty, setLoyalty] = useState<CustomerLoyalty | null>(null);
  const [challenges, setChallenges] = useState<CustomerChallenges | null>(null);
  const [streaks, setStreaks] = useState<CustomerStreaks | null>(null);
  const [loyaltyFreshness, setLoyaltyFreshness] = useState<LoyaltyFreshness | null>(null);
  const [consentPolicies, setConsentPolicies] = useState<ConsentPolicyList | null>(null);
  const [currentConsents, setCurrentConsents] = useState<CurrentConsentList | null>(null);
  const [profileMembershipId, setProfileMembershipId] = useState('');
  const [exportGrant, setExportGrant] = useState<CustomerExportGrant | null>(null);
  const [customerExport, setCustomerExport] = useState<CustomerDataExport | null>(null);
  const [lifecycleConfirmation, setLifecycleConfirmation] = useState<'CLOSURE' | 'ERASURE' | null>(
    null,
  );
  const [lifecyclePending, setLifecyclePending] = useState<'CLOSURE' | 'ERASURE' | null>(null);
  const [notificationPermission, setNotificationPermission] =
    useState<CustomerNotificationPermission>('UNDETERMINED');
  const [pendingDeepLink, setPendingDeepLink] = useState<PendingDeepLink | null>(null);
  const [deepLinkMessage, setDeepLinkMessage] = useState('');
  const [contentMode, setContentMode] = useState<'catalogue' | 'benefits' | 'redemptions' | null>(
    null,
  );
  const [selectedGrant, setSelectedGrant] = useState<
    CustomerRewardGrantList['items'][number] | null
  >(null);
  const [pendingIntent, setPendingIntent] = useState<PendingRedemptionIntent | null>(null);
  const [loading, setLoading] = useState<CustomerRequestKind | null>(null);
  const handledResult = useRef<AuthSession.AuthSessionResult | null>(null);
  const loadedCustomer = useRef<string | null>(null);
  const activeCustomerId = useRef<string | null>(null);
  const dataRightsInFlight = useRef<string | null>(null);
  const lifecycleInFlight = useRef<{
    kind: 'CLOSURE' | 'ERASURE';
    session: CustomerSessionToken;
  } | null>(null);
  const identityRequest = useRef(0);
  const customerContext = useRef(new CustomerRequestContext());
  const redirectUri = useMemo(() => createCustomerRedirectUri(AuthSession.makeRedirectUri), []);
  const api = useMemo(() => new GeneratedCustomerApi(config.apiBaseUrl), [config.apiBaseUrl]);
  const sessions = useMemo(
    () => new CustomerSessionManager(api, new ExpoSecureCustomerSessionStorage()),
    [api],
  );
  const authorizations = useMemo(() => new ExpoSecureCustomerAuthorizationStorage(), []);
  const redemptionIntentStorage = useMemo(
    () => new ExpoSecureCustomerRedemptionIntentStorage(),
    [],
  );
  const [request, result, promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: config.clientId,
      redirectUri,
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
      codeChallengeMethod: AuthSession.CodeChallengeMethod.S256,
      extraParams: { provider: 'authkit' },
    },
    { authorizationEndpoint: `${config.issuer}/user_management/authorize` },
  );

  const resetBusinessState = useCallback(() => {
    setMembershipPage(null);
    setMembershipMerchants([]);
    setDiscoveryResults(null);
    setMerchantQuery('');
    setSelectedMerchant(null);
    setPublicDiscoveryTenant(null);
    setQrToken(null);
    setScreen('home');
    loadedCustomer.current = null;
    setSelectedMembership('');
    setCatalogue(null);
    setBenefits(null);
    setRedemptions(null);
    setLoyalty(null);
    setChallenges(null);
    setStreaks(null);
    setLoyaltyFreshness(null);
    setConsentPolicies(null);
    setCurrentConsents(null);
    setProfileMembershipId('');
    setExportGrant(null);
    setCustomerExport(null);
    setLifecycleConfirmation(null);
    setLifecyclePending(null);
    lifecycleInFlight.current = null;
    setNotificationPermission('UNDETERMINED');
    setDeepLinkMessage('');
    setPendingIntent(null);
    setContentMode(null);
    setSelectedGrant(null);
    setLoading(null);
  }, []);

  const replaceSession = useCallback(
    (nextSession: CustomerSession | null, nextMessage: string) => {
      const nextCustomerId = nextSession?.customer.id ?? null;
      if (activeCustomerId.current && activeCustomerId.current !== nextCustomerId) {
        setPendingDeepLink(null);
      }
      activeCustomerId.current = nextCustomerId;
      setRestoration('DONE');
      identityRequest.current += 1;
      customerContext.current.changeCustomer(nextCustomerId);
      resetBusinessState();
      setSession(nextSession);
      setMessage(nextMessage);
    },
    [resetBusinessState],
  );

  const restoreSession = useCallback(() => {
    const requestId = identityRequest.current + 1;
    identityRequest.current = requestId;
    setRestoration('PENDING');
    setMessage('Chargement de la session…');
    void sessions.restore().then(
      (restored) => {
        if (identityRequest.current !== requestId) return;
        replaceSession(
          restored,
          restored ? 'Vous êtes connecté.' : 'Connectez-vous pour retrouver vos cartes.',
        );
      },
      () => {
        // Sans réponse du serveur, la session reste sur l'appareil : on propose de réessayer.
        if (identityRequest.current !== requestId) return;
        setRestoration('FAILED');
        setMessage('Pas de réponse du serveur. Vous restez connecté sur ce téléphone.');
      },
    );
    return () => {
      if (identityRequest.current === requestId) identityRequest.current += 1;
    };
  }, [replaceSession, sessions]);

  useEffect(() => restoreSession(), [restoreSession]);

  // Le bouton retour d'Android remonte d'un écran ; il ne quitte l'application que depuis l'accueil.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      const parent = session ? parentScreen(screen) : null;
      if (!parent) return false;
      setScreen(parent);
      return true;
    });
    return () => subscription.remove();
  }, [screen, session]);

  useEffect(() => {
    let active = true;
    const accept = (url: string) => {
      if (!active) return;
      // AuthSession owns this exact callback, including state/PKCE validation.
      // It must not overwrite a discovery intention received before sign-in.
      try {
        const incoming = new URL(url);
        const callback = new URL(redirectUri);
        if (
          incoming.protocol === callback.protocol &&
          incoming.host === callback.host &&
          incoming.pathname === callback.pathname &&
          !incoming.username &&
          !incoming.password
        )
          return;
      } catch {
        /* Invalid links are handled by the strict business-link parser. */
      }
      setPendingDeepLink({
        customerId: activeCustomerId.current,
        destination: parseFideleoDeepLink(url),
      });
    };
    void Linking.getInitialURL().then((url) => {
      if (url) accept(url);
    });
    const subscription = Linking.addEventListener('url', ({ url }) => accept(url));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [redirectUri]);

  useEffect(() => {
    if (!result || handledResult.current === result) return;
    handledResult.current = result;
    const requestId = identityRequest.current + 1;
    identityRequest.current = requestId;
    void (async () => {
      try {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          await authorizations.clear();
          if (identityRequest.current === requestId) setMessage('Connexion annulée.');
          return;
        }
        const pending = await authorizations.load();
        if (!pending) throw new Error('The authorization transaction is missing.');
        const callback = validateAuthorizationCallback(pending, result);
        await authorizations.clear();
        const authenticated = await sessions.completeAuthorization(
          callback.code,
          callback.codeVerifier,
        );
        if (!authenticated || identityRequest.current !== requestId) return;
        replaceSession(authenticated, 'Session active.');
      } catch {
        await authorizations.clear().catch(() => undefined);
        if (identityRequest.current !== requestId) return;
        replaceSession(null, 'Connexion refusée. Recommencez.');
      }
    })();
  }, [authorizations, replaceSession, result, sessions]);

  const signIn = async () => {
    if (!request?.codeVerifier || !request.state) {
      setMessage('La connexion n’est pas prête. Réessayez dans un instant.');
      return;
    }
    try {
      await authorizations.save({
        codeVerifier: request.codeVerifier,
        createdAt: new Date().toISOString(),
        state: request.state,
      });
      await promptAsync();
    } catch {
      await authorizations.clear().catch(() => undefined);
      setMessage('Impossible d’ouvrir la page de connexion.');
    }
  };

  const signOut = async () => {
    replaceSession(null, 'Session fermée sur cet appareil.');
    const authorizationCleanup = authorizations.clear().catch(() => undefined);
    try {
      await sessions.logout();
    } catch {
      // Local credentials are cleared by the session manager even if the network is unavailable.
    }
    await authorizationCleanup;
  };

  const recover = async () => {
    try {
      await api.recover({ email });
      setMessage('Si ce compte existe, vous recevrez un e-mail pour le récupérer.');
    } catch {
      setMessage('La récupération est momentanément indisponible.');
    }
  };

  const startRequest = useCallback((kind: CustomerRequestKind): CustomerRequestToken => {
    const context = customerContext.current.start(kind);
    setLoading(kind);
    return context;
  }, []);

  const markLoyaltyFreshness = (
    requestToken: CustomerRequestToken,
    status: LoyaltyFreshness['status'],
  ): boolean => {
    if (!requestToken.customerId || !customerContext.current.isCurrent(requestToken)) return false;
    setLoyaltyFreshness({
      customerId: requestToken.customerId,
      membershipId: requestToken.membershipId,
      status,
    });
    return true;
  };

  const loadMerchantNames = useCallback(
    async (accessToken: string, page: MembershipList, requestToken: CustomerRequestToken) => {
      const required = new Set(page.items.map((membership) => membership.tenantId));
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      for (let read = 0; read < MERCHANT_PAGES_MAXIMUM && required.size > 0; read += 1) {
        const directoryPage = await api.merchants(accessToken, '', cursor);
        if (!customerContext.current.isCurrent(requestToken)) return;
        const found = directoryPage.items.filter((merchant) => required.delete(merchant.tenantId));
        if (found.length > 0) {
          setMembershipMerchants((current) => [
            ...current.filter(
              (known) => !found.some((merchant) => merchant.tenantId === known.tenantId),
            ),
            ...found,
          ]);
        }
        if (!directoryPage.nextCursor || seenCursors.has(directoryPage.nextCursor)) return;
        seenCursors.add(directoryPage.nextCursor);
        cursor = directoryPage.nextCursor;
      }
    },
    [api],
  );

  const loadMemberships = useCallback(
    async (cursor?: string) => {
      const requestToken = startRequest('memberships');
      try {
        const accessToken = await sessions.accessToken();
        if (!accessToken) {
          replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
          return;
        }
        if (!customerContext.current.isCurrent(requestToken)) return;
        const page = await api.memberships(accessToken, cursor);
        if (!customerContext.current.isCurrent(requestToken)) return;
        setMembershipPage((current) => mergeMembershipPage(current, page, Boolean(cursor)));
        if (!cursor) loadedCustomer.current = requestToken.customerId;
        setMessage(
          page.items.length === 0 && !cursor
            ? "Vous n'avez encore aucune fidélité."
            : 'Vos fidélités sont à jour.',
        );
        // Le nom des enseignes vient ensuite : son échec ne doit pas cacher les cartes du client.
        try {
          await loadMerchantNames(accessToken, page, requestToken);
        } catch {
          /* Les enseignes gardent un nom provisoire jusqu'à la prochaine actualisation. */
        }
      } catch {
        if (!customerContext.current.isCurrent(requestToken)) return;
        setMessage('Impossible de charger vos fidélités. Réessayez.');
      } finally {
        if (customerContext.current.isCurrent(requestToken)) setLoading(null);
      }
    },
    [api, loadMerchantNames, replaceSession, sessions, startRequest],
  );

  useEffect(() => {
    if (!session || screen !== 'home' || loadedCustomer.current === session.customer.id) return;
    void loadMemberships();
  }, [loadMemberships, screen, session]);

  useEffect(() => {
    if (screen !== 'qr' || !qrToken) return;
    setClock(serverNow());
    const interval = setInterval(() => setClock(serverNow()), 1_000);
    return () => clearInterval(interval);
  }, [qrToken, screen]);

  const loadMerchants = async (cursor?: string) => {
    const requestToken = startRequest('merchants');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const page = await api.merchants(accessToken, merchantQuery, cursor);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setDiscoveryResults((current) => mergeMerchantPage(current, page, Boolean(cursor)));
      setMessage(
        page.items.length === 0 && !cursor ? 'Aucune enseigne trouvée.' : 'Enseignes à jour.',
      );
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('La découverte est indisponible. Réessayez.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const issueQrToken = async () => {
    const requestToken = startRequest('qr');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const issued = await api.issueQrToken(accessToken);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setQrToken(issued);
      setClock(serverNow());
      setMessage('Votre code sécurisé est prêt.');
    } catch {
      if (!customerContext.current.isCurrent(requestToken)) return;
      setQrToken(null);
      setMessage('Impossible de renouveler le code sécurisé. Réessayez en ligne.');
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const openQr = () => {
    setScreen('qr');
    if (!qrTokenIsUsable(qrToken, serverNow())) void issueQrToken();
  };

  const openProfile = () => {
    setScreen('profile');
    setCurrentConsents(null);
    setProfileMembershipId('');
    setLifecycleConfirmation(null);
  };

  const openMembershipConsents = async (membershipId: string) => {
    customerContext.current.selectMembership(membershipId);
    setSelectedMembership(membershipId);
    setProfileMembershipId(membershipId);
    setCurrentConsents(null);
    setScreen('profile-consents');
    const requestToken = startRequest('consents');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const [policies, consents] = await Promise.all([
        api.consentPolicies(accessToken),
        api.consents(accessToken, membershipId),
      ]);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setConsentPolicies(policies);
      setCurrentConsents(consents);
      setMessage('Préférences de cette enseigne à jour.');
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('Préférences indisponibles ou accès refusé. Réessayez.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const recordEmailConsent = async (decision: 'GRANTED' | 'DENIED') => {
    if (!profileMembershipId) return;
    const policy = consentPolicies?.items.find((item) => item.channel === 'EMAIL');
    if (!policy) {
      setMessage('Le texte de consentement doit être rechargé avant votre choix.');
      return;
    }
    const requestToken = startRequest('consents');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const recorded = await api.recordConsent(
        accessToken,
        profileMembershipId,
        decision,
        policy.version,
      );
      if (!customerContext.current.isCurrent(requestToken)) return;
      setCurrentConsents({
        items: [
          ...(currentConsents?.items.filter((item) => item.channel !== recorded.channel) ?? []),
          recorded,
        ],
      });
      setMessage(
        decision === 'DENIED'
          ? 'E-mails de l’enseigne désactivés.'
          : 'E-mails de l’enseigne activés.',
      );
    } catch (error) {
      if (!customerContext.current.isCurrent(requestToken)) return;
      if (error instanceof CustomerApiError && error.code === 'CONSENT_POLICY_VERSION_MISMATCH') {
        try {
          const accessToken = await sessions.accessToken();
          if (!accessToken || !customerContext.current.isCurrent(requestToken)) return;
          const [policies, consents] = await Promise.all([
            api.consentPolicies(accessToken),
            api.consents(accessToken, profileMembershipId),
          ]);
          if (!customerContext.current.isCurrent(requestToken)) return;
          setConsentPolicies(policies);
          setCurrentConsents(consents);
          setMessage('Le texte a changé. Relisez-le puis confirmez explicitement votre choix.');
        } catch {
          if (customerContext.current.isCurrent(requestToken)) {
            setMessage('Le nouveau texte est indisponible. Réessayez.');
          }
        }
      } else {
        setMessage('Votre choix n’a pas été modifié. Vérifiez le réseau puis réessayez.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const requestDataExport = async () => {
    const operation = `${session?.customer.id ?? 'none'}:EXPORT`;
    if (dataRightsInFlight.current === operation) return;
    dataRightsInFlight.current = operation;
    const requestToken = startRequest('data-rights');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const grant = await api.requestExport(accessToken);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setExportGrant(grant);
      const exported = await api.downloadExport(accessToken, grant.exportId);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setCustomerExport(exported);
      setMessage('Votre export est prêt.');
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('L’export est indisponible ou a expiré. Réessayez.');
      }
    } finally {
      if (dataRightsInFlight.current === operation) dataRightsInFlight.current = null;
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const reconcileLifecycleFailure = async (sessionToken: CustomerSessionToken) => {
    const reconciliation = await sessions.reconcileAfterUncertainLifecycle();
    if (!customerContext.current.isSameSession(sessionToken)) return;
    if (reconciliation.status === 'INACTIVE') {
      replaceSession(null, 'Le compte ou la session n’est plus actif.');
      await authorizations.clear().catch(() => undefined);
      return;
    }
    if (reconciliation.status === 'ACTIVE') setSession(reconciliation.session);
    setMessage(
      reconciliation.status === 'ACTIVE'
        ? 'Résultat incertain. La session reste active ; vous pouvez réessayer.'
        : 'Résultat incertain. Impossible de vérifier l’état du compte pour le moment. Reconnectez le réseau puis réessayez.',
    );
  };

  const submitLifecycle = async (kind: 'CLOSURE' | 'ERASURE') => {
    if (!session || lifecycleInFlight.current) return;
    const operation = {
      kind,
      session: customerContext.current.snapshotSession(),
    };
    lifecycleInFlight.current = operation;
    setLifecyclePending(kind);
    try {
      const accessToken = await sessions.accessToken();
      if (!customerContext.current.isSameSession(operation.session)) return;
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (kind === 'CLOSURE') await api.closeAccount(accessToken);
      else await api.eraseAccount(accessToken);
      if (!customerContext.current.isSameSession(operation.session)) return;
      replaceSession(null, kind === 'CLOSURE' ? 'Compte fermé.' : 'Données personnelles effacées.');
      await sessions.logout().catch(() => undefined);
      await authorizations.clear().catch(() => undefined);
    } catch {
      if (customerContext.current.isSameSession(operation.session)) {
        await reconcileLifecycleFailure(operation.session);
      }
    } finally {
      if (lifecycleInFlight.current === operation) {
        lifecycleInFlight.current = null;
        setLifecyclePending(null);
      }
    }
  };

  const openNotifications = async () => {
    setScreen('notifications');
    const requestToken = startRequest('profile');
    try {
      const permission = await readNotificationPermission();
      if (!customerContext.current.isCurrent(requestToken)) return;
      setNotificationPermission(permission);
      setMessage('Permission de cet appareil vérifiée.');
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('Impossible de lire la permission de cet appareil.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const askNotificationPermission = async () => {
    const requestToken = startRequest('profile');
    try {
      const permission = await requestNotificationPermission();
      if (!customerContext.current.isCurrent(requestToken)) return;
      setNotificationPermission(permission);
      setMessage(
        permission === 'DENIED'
          ? 'Permission refusée. Vous pouvez la modifier dans les réglages du système.'
          : 'Permission de notification mise à jour.',
      );
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('La demande de permission a échoué. Réessayez.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const recoverMemberships = async (
    accessToken: string,
    tenantId: string,
    requestToken: CustomerRequestToken,
  ) => {
    const pages: MembershipList['items'] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    while (customerContext.current.isCurrent(requestToken)) {
      const page = await api.memberships(accessToken, cursor);
      if (!customerContext.current.isCurrent(requestToken)) return null;
      pages.push(
        ...page.items.filter(
          (item) => !pages.some((known) => known.membershipId === item.membershipId),
        ),
      );
      if (pages.some((item) => item.tenantId === tenantId) || !page.nextCursor) {
        return { items: pages, nextCursor: page.nextCursor };
      }
      if (seenCursors.has(page.nextCursor)) {
        throw new Error('Membership cursor repeated.');
      }
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
    return null;
  };

  const joinSelectedMerchant = async () => {
    if (!selectedMerchant) return;
    const merchant = selectedMerchant;
    const requestToken = startRequest('mutation');
    try {
      const accessToken = await sessions.accessToken();
      if (!customerContext.current.isCurrent(requestToken)) return;
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      if (publicDiscoveryTenant === merchant.tenantId) {
        const visible = await api.publicDirectory(merchant.tenantId);
        if (!customerContext.current.isCurrent(requestToken)) return;
        if (!visible.items.length) {
          setSelectedMerchant(null);
          setPublicDiscoveryTenant(null);
          setScreen('home');
          setDeepLinkMessage('Cette enseigne n’est plus publiée dans l’annuaire.');
          return;
        }
      }
      try {
        await api.join(accessToken, merchant.tenantId);
      } catch {
        // A lost response can follow a committed join. Read the authoritative Memberships before
        // deciding whether the operation failed; PostgreSQL uniqueness also makes a retry safe.
      }
      const refreshed = await recoverMemberships(accessToken, merchant.tenantId, requestToken);
      if (!refreshed || !customerContext.current.isCurrent(requestToken)) return;
      const joined = refreshed.items.find((item) => item.tenantId === merchant.tenantId);
      if (!joined) throw new Error('membership unavailable');
      setMembershipPage(refreshed);
      setDiscoveryResults((current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) =>
                item.tenantId === merchant.tenantId
                  ? { ...item, membershipId: joined.membershipId, membershipStatus: joined.status }
                  : item,
              ),
            }
          : current,
      );
      setMembershipMerchants((current) => [
        ...current.filter((known) => known.tenantId !== merchant.tenantId),
        { ...merchant, membershipId: joined.membershipId, membershipStatus: joined.status },
      ]);
      loadedCustomer.current = requestToken.customerId;
      setScreen('home');
      setSelectedMerchant(null);
      setMessage(`Votre fidélité ${merchant.name} est active.`);
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage(
          "Le résultat de l'adhésion reste incertain. Réessayez : aucune double adhésion ne sera créée.",
        );
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const loadCatalogue = async (preserveGrant = false) => {
    if (!selectedMembership) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('catalogue');
    if (!preserveGrant) setSelectedGrant(null);
    setContentMode('catalogue');
    setScreen('rewards');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const page = await api.rewards(accessToken, membershipId);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setCatalogue(page);
      setMessage(page.items.length === 0 ? 'Aucune récompense publiée.' : 'Catalogue à jour.');
    } catch {
      if (!customerContext.current.isCurrent(requestToken)) return;
      setMessage('Catalogue indisponible ou accès refusé. Réessayez.');
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const loadBenefits = async (cursor?: string) => {
    if (!selectedMembership) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('benefits');
    setContentMode('benefits');
    setScreen('rewards');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const page = await api.rewardGrants(accessToken, membershipId, cursor);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setBenefits((current) => mergeRewardGrantPage(current, page, Boolean(cursor)));
      setMessage(page.items.length === 0 && !cursor ? 'Aucun droit attribué.' : 'Droits à jour.');
    } catch {
      if (!customerContext.current.isCurrent(requestToken)) return;
      setMessage('Vos droits sont indisponibles ou l’accès est refusé. Réessayez.');
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const loadRedemptions = async (cursor?: string) => {
    if (!selectedMembership) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('redemptions');
    setContentMode('redemptions');
    setScreen('rewards');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const page = await api.redemptions(accessToken, membershipId, cursor);
      if (!customerContext.current.isCurrent(requestToken)) return;
      const recovered = pendingIntent
        ? page.items.find((item) => item.intentKey === pendingIntent.intentKey)
        : undefined;
      if (recovered && session) {
        await redemptionIntentStorage.clear(session.customer.id, membershipId);
        if (!customerContext.current.isCurrent(requestToken)) return;
        setPendingIntent(null);
      }
      setRedemptions((current) =>
        cursor && current
          ? {
              items: [
                ...current.items,
                ...page.items.filter(
                  (item) =>
                    !current.items.some((known) => known.redemptionId === item.redemptionId),
                ),
              ],
              nextCursor: page.nextCursor,
            }
          : page,
      );
      markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
      let loyaltyWasRefreshed = false;
      try {
        const authoritativeLoyalty = await api.loyalty(accessToken, membershipId);
        if (!customerContext.current.isCurrent(requestToken)) return;
        setLoyalty(authoritativeLoyalty);
        markLoyaltyFreshness(requestToken, 'CURRENT');
        loyaltyWasRefreshed = true;
      } catch {
        if (!customerContext.current.isCurrent(requestToken)) return;
      }
      if (!loyaltyWasRefreshed) {
        setMessage('Réservation à jour. Solde à actualiser.');
      } else {
        setMessage(
          recovered
            ? `Réservation ${redemptionStateLabel(recovered)}.`
            : page.items.length === 0 && !cursor
              ? 'Aucune réservation.'
              : 'Réservations à jour.',
        );
      }
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('Réservations indisponibles. Réessayez.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const loadLoyalty = async (membershipId: string, cursor?: string, announce = true) => {
    const requestToken = startRequest('loyalty');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const page = await api.loyalty(accessToken, membershipId, cursor);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setLoyalty((current) => mergeLoyaltyHistory(current, page, Boolean(cursor)));
      markLoyaltyFreshness(requestToken, 'CURRENT');
      if (announce) setMessage('Votre solde est à jour.');
    } catch {
      if (!customerContext.current.isCurrent(requestToken)) return;
      markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
      setMessage('Votre fidélité est indisponible. Réessayez.');
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const loadEngagement = async () => {
    if (!selectedMembership) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('engagement');
    setChallenges(null);
    setStreaks(null);
    setScreen('engagement');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      const [loyaltyView, challengeView, streakView] = await Promise.all([
        api.loyalty(accessToken, membershipId),
        api.challenges(accessToken, membershipId),
        api.streaks(accessToken, membershipId),
      ]);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setLoyalty(loyaltyView);
      setChallenges(challengeView);
      setStreaks(streakView);
      markLoyaltyFreshness(requestToken, 'CURRENT');
      setMessage(translate(locale, 'engagementUpdated'));
    } catch {
      if (!customerContext.current.isCurrent(requestToken)) return;
      setChallenges(null);
      setStreaks(null);
      markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
      setMessage(translate(locale, 'engagementUnavailableMessage'));
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const reserve = async (rewardVersionId: string, storeId: string, grantId: string | null) => {
    if (!selectedMembership || !session) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('mutation');
    let reservationWasSubmitted = false;
    try {
      const sameContent =
        pendingIntent?.customerId === session.customer.id &&
        pendingIntent.membershipId === membershipId &&
        pendingIntent.rewardVersionId === rewardVersionId &&
        pendingIntent.storeId === storeId &&
        pendingIntent.grantId === grantId;
      if (pendingIntent && !sameContent) {
        setMessage(
          'Une autre réservation n’est pas confirmée. Reprenez-la ou abandonnez-la d’abord.',
        );
        return;
      }
      const intention: PendingRedemptionIntent = pendingIntent ?? {
        customerId: session.customer.id,
        membershipId,
        rewardVersionId,
        storeId,
        grantId,
        intentKey: Crypto.randomUUID(),
        idempotencyKey: Crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      };
      if (!pendingIntent) {
        await redemptionIntentStorage.save(intention);
        if (!customerContext.current.isCurrent(requestToken)) return;
        setPendingIntent(intention);
      }
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      reservationWasSubmitted = true;
      const reserved = await api.reserve(
        accessToken,
        membershipId,
        { rewardVersionId, storeId, grantId, intentKey: intention.intentKey },
        intention.idempotencyKey,
      );
      await redemptionIntentStorage.clear(session.customer.id, membershipId);
      if (!customerContext.current.isCurrent(requestToken)) return;
      markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
      setPendingIntent(null);
      setMessage(
        redemptionState(reserved) === 'RESERVED' && Date.parse(reserved.expiresAt) > serverNow()
          ? `Réservation confirmée jusqu’au ${formatCustomerDate(reserved.expiresAt, locale)}.`
          : `Réservation ${redemptionStateLabel(reserved)}.`,
      );
      await loadRedemptions();
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        if (reservationWasSubmitted) {
          markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
        }
        setMessage(
          'Réservation non confirmée ou refusée. Vous pouvez la reprendre sans risque de doublon.',
        );
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const abandonPendingIntent = async () => {
    if (!session || !selectedMembership || !pendingIntent) return;
    const requestToken = startRequest('mutation');
    try {
      await redemptionIntentStorage.clear(session.customer.id, selectedMembership);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setPendingIntent(null);
      setMessage(
        'Reprise abandonnée. Si la réservation avait abouti, elle figure dans « Mes réservations ».',
      );
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const cancelRedemption = async (redemptionId: string) => {
    if (!selectedMembership) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('mutation');
    let cancellationWasSubmitted = false;
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) {
        replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
        return;
      }
      if (!customerContext.current.isCurrent(requestToken)) return;
      cancellationWasSubmitted = true;
      await api.cancelRedemption(accessToken, membershipId, redemptionId, `cancel-${redemptionId}`);
      if (!customerContext.current.isCurrent(requestToken)) return;
      markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
      setMessage('Réservation annulée.');
      await loadRedemptions();
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        if (cancellationWasSubmitted) {
          markLoyaltyFreshness(requestToken, 'REFRESH_REQUIRED');
        }
        setMessage('Annulation refusée ou réservation déjà terminée.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const selectMembership = async (membershipId: string) => {
    customerContext.current.selectMembership(membershipId);
    setSelectedMembership(membershipId);
    setCatalogue(null);
    setBenefits(null);
    setRedemptions(null);
    setLoyalty(null);
    setChallenges(null);
    setStreaks(null);
    setLoyaltyFreshness(null);
    setContentMode(null);
    setSelectedGrant(null);
    setLoading(null);
    setScreen('loyalty');
    setMessage('Adhésion sélectionnée.');
    if (!session) return;
    const requestToken = startRequest('mutation');
    let restored: PendingRedemptionIntent | null = null;
    try {
      restored = await redemptionIntentStorage.load(session.customer.id, membershipId);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setPendingIntent(restored);
      if (restored) {
        setMessage('Une réservation non confirmée peut être reprise.');
      }
    } catch {
      // Stockage sécurisé illisible : la fidélité reste consultable.
    } finally {
      if (customerContext.current.isCurrent(requestToken)) {
        setLoading(null);
        void loadLoyalty(membershipId, undefined, !restored);
      }
    }
  };

  useEffect(() => {
    if (!session || !pendingDeepLink) return;
    if (pendingDeepLink.customerId && pendingDeepLink.customerId !== session.customer.id) {
      setPendingDeepLink(null);
      return;
    }
    const destination = pendingDeepLink.destination;
    setPendingDeepLink(null);
    if (destination.kind === 'INVALID') {
      setDeepLinkMessage(translate(locale, 'unavailableContent'));
      setScreen('home');
      return;
    }
    if (destination.kind === 'HOME') {
      setDeepLinkMessage('');
      setScreen('home');
      return;
    }
    if (destination.kind === 'PROFILE') {
      setDeepLinkMessage('');
      openProfile();
      return;
    }
    if (destination.kind === 'NOTIFICATIONS') {
      setDeepLinkMessage('');
      void openNotifications();
      return;
    }
    if (destination.kind === 'DISCOVER') {
      customerContext.current.selectMembership('');
      setSelectedMembership('');
      setSelectedMerchant(null);
      setPublicDiscoveryTenant(null);
      const requestToken = startRequest('deeplink');
      void (async () => {
        try {
          const accessToken = await sessions.accessToken();
          if (!customerContext.current.isCurrent(requestToken)) return;
          if (!accessToken) {
            replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
            return;
          }
          if (!customerContext.current.isCurrent(requestToken)) return;
          const published = await api.publicDirectory(destination.tenantId);
          if (!customerContext.current.isCurrent(requestToken)) return;
          const first = published.items[0];
          if (!first) throw new Error('Publication unavailable');
          const own = await recoverMemberships(accessToken, destination.tenantId, requestToken);
          if (!own || !customerContext.current.isCurrent(requestToken)) return;
          const membership = own.items.find((m) => m.tenantId === destination.tenantId);
          if (membership?.status === 'ACTIVE' || membership?.status === 'SUSPENDED') {
            setScreen('home');
            setDeepLinkMessage(
              membership.status === 'ACTIVE'
                ? 'Vous avez déjà rejoint cette enseigne.'
                : 'Votre adhésion à cette enseigne est suspendue.',
            );
            return;
          }
          setSelectedMerchant({
            tenantId: first.tenantId,
            name: first.tenantName,
            programId: first.program.id,
            programName: first.program.name,
            unit: first.program.mode,
            stores: published.items.map((store) => ({ storeId: store.id, name: store.name })),
            membershipId: membership?.membershipId ?? null,
            membershipStatus: membership?.status ?? null,
          });
          setPublicDiscoveryTenant(destination.tenantId);
          setDeepLinkMessage('');
          setMessage('Vérifiez l’enseigne avant de confirmer.');
          setScreen('join');
        } catch {
          if (customerContext.current.isCurrent(requestToken)) {
            setScreen('home');
            setDeepLinkMessage('Cette enseigne n’est plus publiée ou est indisponible.');
          }
        } finally {
          if (customerContext.current.isCurrent(requestToken)) setLoading(null);
        }
      })();
      return;
    }
    customerContext.current.selectMembership(destination.membershipId);
    setSelectedMembership(destination.membershipId);
    setLoyalty(null);
    setLoyaltyFreshness(null);
    const requestToken = startRequest('deeplink');
    void (async () => {
      try {
        const accessToken = await sessions.accessToken();
        if (!accessToken) {
          replaceSession(null, 'Votre session a expiré. Reconnectez-vous.');
          return;
        }
        if (!customerContext.current.isCurrent(requestToken)) return;
        const authoritative = await api.loyalty(accessToken, destination.membershipId);
        if (!customerContext.current.isCurrent(requestToken)) return;
        setLoyalty(authoritative);
        setDeepLinkMessage('');
        markLoyaltyFreshness(requestToken, 'CURRENT');
        setScreen('loyalty');
        setMessage('Votre fidélité est à jour.');
      } catch {
        if (!customerContext.current.isCurrent(requestToken)) return;
        customerContext.current.selectMembership('');
        setSelectedMembership('');
        setLoyalty(null);
        setLoyaltyFreshness(null);
        setScreen('home');
        setDeepLinkMessage(translate(locale, 'forbiddenContent'));
      } finally {
        if (customerContext.current.isCurrent(requestToken)) setLoading(null);
      }
    })();
  }, [pendingDeepLink, session]);

  const content = useMemo<CustomerContent[]>(() => {
    if (contentMode === 'catalogue') {
      return (catalogue?.items ?? []).map((item) => ({ kind: 'reward' as const, item }));
    }
    if (contentMode === 'benefits') {
      return (benefits?.items ?? []).map((item) => ({ kind: 'benefit' as const, item }));
    }
    if (contentMode === 'redemptions') {
      return (redemptions?.items ?? []).map((item) => ({ kind: 'redemption' as const, item }));
    }
    return [];
  }, [benefits, catalogue, contentMode, redemptions]);

  const merchantForTenant = (tenantId: string) =>
    membershipMerchants.find((merchant) => merchant.tenantId === tenantId);

  if (session && screen === 'home') {
    return (
      <View style={{ backgroundColor: colors.background, flex: 1 }}>
        <FlatList<MembershipList['items'][number]>
          testID="customer-home-memberships"
          accessibilityLabel="Mes fidélités"
          contentContainerStyle={{ gap: spacing.md, padding: spacing.xl }}
          data={memberships}
          keyExtractor={(membership) => membership.membershipId}
          ListHeaderComponent={
            <View style={{ gap: spacing.md }}>
              <Text
                accessibilityRole="header"
                style={{ color: colors.textPrimary, fontSize: typography.size.heading }}
              >
                Bonjour
              </Text>
              <Text style={{ color: colors.textSecondary }}>{session.customer.verifiedEmail}</Text>
              {deepLinkMessage ? <Feedback tone="warning">{deepLinkMessage}</Feedback> : null}
              <Feedback tone="information">{message}</Feedback>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <DesignButton label="Mon QR" onPress={openQr} />
                <DesignButton
                  label="Découvrir des enseignes"
                  variant="secondary"
                  onPress={() => {
                    setScreen('discover');
                    if (!discoveryResults) void loadMerchants();
                  }}
                />
                <DesignButton label="Profil" variant="secondary" onPress={openProfile} />
                <DesignButton
                  label="Notifications"
                  variant="secondary"
                  onPress={() => void openNotifications()}
                />
              </View>
              <Text
                accessibilityRole="header"
                style={{ color: colors.textPrimary, fontSize: typography.size.headingSmall }}
              >
                Mes fidélités
              </Text>
            </View>
          }
          ListEmptyComponent={
            loading === 'memberships' ? (
              <LoadingState title="Chargement de vos fidélités" />
            ) : message.startsWith('Impossible') ? (
              <ErrorState
                title="Vos fidélités sont indisponibles"
                description="Vérifiez votre connexion puis réessayez."
                action={<DesignButton label="Réessayer" onPress={() => void loadMemberships()} />}
              />
            ) : (
              <EmptyState
                title="Aucune fidélité pour le moment"
                description="Découvrez une enseigne et rejoignez son programme quand vous le souhaitez."
                action={
                  <View style={{ gap: spacing.sm }}>
                    <DesignButton
                      label="Découvrir des enseignes"
                      onPress={() => {
                        setScreen('discover');
                        if (!discoveryResults) void loadMerchants();
                      }}
                    />
                    <DesignButton label="Afficher mon QR" variant="secondary" onPress={openQr} />
                  </View>
                }
              />
            )
          }
          renderItem={({ item: membership, index }) => {
            const merchant = merchantForTenant(membership.tenantId);
            const merchantName = merchant?.name ?? `Enseigne ${index + 1}`;
            return (
              <Card elevated>
                <View style={{ gap: spacing.sm }}>
                  <Text
                    accessibilityRole="header"
                    style={{ color: colors.textPrimary, fontSize: typography.size.headingSmall }}
                  >
                    {merchantName}
                  </Text>
                  <Text style={{ color: colors.textSecondary }}>
                    {membership.status === 'ACTIVE'
                      ? (merchant?.programName ?? 'Programme de fidélité actif')
                      : membership.status === 'SUSPENDED'
                        ? 'Fidélité suspendue'
                        : 'Fidélité fermée'}
                  </Text>
                  <DesignButton
                    testID={`membership-${membership.membershipId}`}
                    label={`Ouvrir ${merchantName}`}
                    onPress={() => void selectMembership(membership.membershipId)}
                  />
                </View>
              </Card>
            );
          }}
          ListFooterComponent={
            <View style={{ gap: spacing.sm, paddingTop: spacing.md }}>
              {membershipPage?.nextCursor ? (
                <DesignButton
                  label="Afficher plus de fidélités"
                  loading={loading === 'memberships'}
                  onPress={() => void loadMemberships(membershipPage.nextCursor ?? undefined)}
                />
              ) : null}
              <DesignButton
                label="Actualiser mes fidélités"
                variant="secondary"
                loading={loading === 'memberships'}
                onPress={() => void loadMemberships()}
              />
              <DesignButton
                label="Se déconnecter"
                variant="secondary"
                onPress={() => void signOut()}
              />
            </View>
          }
        />
      </View>
    );
  }

  if (session && screen === 'profile') {
    return (
      <View style={{ backgroundColor: colors.background, flex: 1, direction }}>
        <FlatList<MembershipList['items'][number]>
          accessibilityLabel={translate(locale, 'profileTitle')}
          contentContainerStyle={{ gap: spacing.md, padding: spacing.xl }}
          data={memberships}
          keyExtractor={(membership) => membership.membershipId}
          ListHeaderComponent={
            <View style={{ gap: spacing.md }}>
              <Text accessibilityRole="header" style={{ fontSize: typography.size.heading }}>
                {translate(locale, 'profileTitle')}
              </Text>
              <Card elevated>
                <View style={{ gap: spacing.sm }}>
                  <Text accessibilityRole="header">Mon compte</Text>
                  <Text>{session.customer.verifiedEmail}</Text>
                  <Text>Adresse e-mail vérifiée</Text>
                  <Text>
                    État du compte : {session.customer.status === 'ACTIVE' ? 'Actif' : 'Fermé'}
                  </Text>
                  <Text>
                    Session active
                    {session.authenticatedAt
                      ? ` depuis ${formatCustomerDate(session.authenticatedAt, locale)}`
                      : ''}
                  </Text>
                </View>
              </Card>
              <DesignButton
                label={translate(locale, 'notificationsTitle')}
                variant="secondary"
                onPress={() => void openNotifications()}
              />
              <Text accessibilityRole="header" style={{ fontSize: typography.size.headingSmall }}>
                Préférences par enseigne
              </Text>
              <Text>
                Chaque choix marketing est indépendant de votre adhésion et des permissions de cet
                appareil.
              </Text>
            </View>
          }
          ListEmptyComponent={
            loading === 'memberships' ? (
              <LoadingState title="Chargement des enseignes" />
            ) : (
              <EmptyState
                title="Aucune enseigne"
                description="Rejoignez une enseigne avant de gérer ses préférences marketing."
              />
            )
          }
          renderItem={({ item: membership, index }) => {
            const merchantName =
              merchantForTenant(membership.tenantId)?.name ?? `Enseigne ${index + 1}`;
            return (
              <Card>
                <View style={{ gap: spacing.sm }}>
                  <Text accessibilityRole="header">{merchantName}</Text>
                  <Text>
                    Adhésion :{' '}
                    {membership.status === 'ACTIVE'
                      ? 'Active'
                      : membership.status === 'SUSPENDED'
                        ? 'Suspendue'
                        : 'Fermée'}
                  </Text>
                  <DesignButton
                    label={`Gérer les préférences de ${merchantName}`}
                    accessibilityHint="Charge les consentements de cette enseigne uniquement"
                    onPress={() => void openMembershipConsents(membership.membershipId)}
                  />
                </View>
              </Card>
            );
          }}
          ListFooterComponent={
            <View style={{ gap: spacing.md, paddingTop: spacing.md }}>
              {membershipPage?.nextCursor ? (
                <DesignButton
                  label="Afficher plus d’enseignes"
                  loading={loading === 'memberships'}
                  onPress={() => void loadMemberships(membershipPage.nextCursor ?? undefined)}
                />
              ) : null}
              <Card elevated>
                <View style={{ gap: spacing.sm }}>
                  <Text accessibilityRole="header">Mes données</Text>
                  <Text>Une copie de vos données, préparée pour vous seul.</Text>
                  <DesignButton
                    label="Demander mon export"
                    loading={loading === 'data-rights'}
                    onPress={() => void requestDataExport()}
                  />
                  {exportGrant ? (
                    <Text>
                      Export valable jusqu’au {formatCustomerDate(exportGrant.expiresAt, locale)}
                    </Text>
                  ) : null}
                  {customerExport ? (
                    <Feedback tone="success">
                      Export généré le {formatCustomerDate(customerExport.exportedAt, locale)} ·{' '}
                      {customerExport.memberships.length} adhésion(s).
                    </Feedback>
                  ) : null}
                </View>
              </Card>
              <Card>
                <View style={{ gap: spacing.sm }}>
                  <Text accessibilityRole="header">Fermer mon compte</Text>
                  <Text>L’historique des passages est conservé pour les enseignes.</Text>
                  {lifecycleConfirmation === 'CLOSURE' ? (
                    <>
                      <Feedback tone="warning">
                        Confirmez la fermeture : vous ne pourrez plus utiliser vos cartes de
                        fidélité.
                      </Feedback>
                      <DesignButton
                        label="Confirmer la fermeture du compte"
                        accessibilityHint="Ferme votre compte et vous déconnecte de ce téléphone"
                        variant="danger"
                        disabled={lifecyclePending !== null && lifecyclePending !== 'CLOSURE'}
                        loading={lifecyclePending === 'CLOSURE'}
                        onPress={() => void submitLifecycle('CLOSURE')}
                      />
                    </>
                  ) : (
                    <DesignButton
                      label="Préparer la fermeture"
                      variant="secondary"
                      disabled={lifecyclePending !== null}
                      onPress={() => setLifecycleConfirmation('CLOSURE')}
                    />
                  )}
                </View>
              </Card>
              <Card>
                <View style={{ gap: spacing.sm }}>
                  <Text accessibilityRole="header">Effacer mes données personnelles</Text>
                  <Text>Cet effacement est irréversible.</Text>
                  {lifecycleConfirmation === 'ERASURE' ? (
                    <>
                      <Feedback tone="error">
                        Vos données personnelles seront effacées pour toujours. Vos cartes ne
                        pourront pas être récupérées.
                      </Feedback>
                      <DesignButton
                        label="Confirmer l’effacement irréversible"
                        accessibilityHint="Efface vos données personnelles"
                        variant="danger"
                        disabled={lifecyclePending !== null && lifecyclePending !== 'ERASURE'}
                        loading={lifecyclePending === 'ERASURE'}
                        onPress={() => void submitLifecycle('ERASURE')}
                      />
                    </>
                  ) : (
                    <DesignButton
                      label="Préparer l’effacement"
                      variant="danger"
                      disabled={lifecyclePending !== null}
                      onPress={() => setLifecycleConfirmation('ERASURE')}
                    />
                  )}
                </View>
              </Card>
              <Feedback tone={message.includes('incertain') ? 'warning' : 'information'}>
                {message}
              </Feedback>
              <DesignButton
                label="Retour à l’accueil"
                variant="secondary"
                onPress={() => setScreen('home')}
              />
              <DesignButton
                label="Se déconnecter"
                variant="secondary"
                onPress={() => void signOut()}
              />
            </View>
          }
        />
      </View>
    );
  }

  if (session && screen === 'profile-consents') {
    const membership = memberships.find((item) => item.membershipId === profileMembershipId);
    const merchantName = membership
      ? (merchantForTenant(membership.tenantId)?.name ?? 'Cette enseigne')
      : 'Cette enseigne';
    const policy = consentPolicies?.items.find((item) => item.channel === 'EMAIL');
    const consent = currentConsents?.items.find((item) => item.channel === 'EMAIL');
    return (
      <Screen accessibilityLabel={`Préférences marketing ${merchantName}`} direction={direction}>
        <Text accessibilityRole="header" style={{ fontSize: typography.size.heading }}>
          {merchantName}
        </Text>
        {loading === 'consents' && !currentConsents ? (
          <LoadingState title="Chargement des préférences" />
        ) : policy && currentConsents ? (
          <Card elevated>
            <View style={{ gap: spacing.md }}>
              <Text accessibilityRole="header">{translate(locale, 'marketingEmail')}</Text>
              <Text>{policy.text}</Text>
              <Text accessibilityRole="text">
                E-mails de l’enseigne :{' '}
                {consent?.decision === 'GRANTED'
                  ? translate(locale, 'enabled')
                  : translate(locale, 'disabled')}
              </Text>
              {consent ? (
                <Text>
                  Décision enregistrée le {formatCustomerDate(consent.recordedAt, locale)}
                </Text>
              ) : (
                <Text>Aucune autorisation marketing enregistrée.</Text>
              )}
              <DesignButton
                label="Activer les e-mails marketing"
                accessibilityLabel="Activer les communications marketing par e-mail"
                accessibilityHint="Enregistre votre choix auprès de cette enseigne"
                disabled={consent?.decision === 'GRANTED'}
                loading={loading === 'consents'}
                onPress={() => void recordEmailConsent('GRANTED')}
              />
              <DesignButton
                label="Désactiver les e-mails marketing"
                accessibilityLabel="Désactiver les communications marketing par e-mail"
                accessibilityHint="Retire votre consentement marketing sans fermer votre fidélité"
                variant="secondary"
                disabled={consent?.decision === 'DENIED'}
                loading={loading === 'consents'}
                onPress={() => void recordEmailConsent('DENIED')}
              />
            </View>
          </Card>
        ) : (
          <ErrorState
            title="Préférences indisponibles"
            description={message}
            action={
              <DesignButton
                label={translate(locale, 'refresh')}
                onPress={() => void openMembershipConsents(profileMembershipId)}
              />
            }
          />
        )}
        <Feedback tone={message.includes('changé') ? 'warning' : 'information'}>{message}</Feedback>
        <DesignButton label="Retour au profil" variant="secondary" onPress={openProfile} />
      </Screen>
    );
  }

  if (session && screen === 'notifications') {
    const permissionMessage =
      notificationPermission === 'GRANTED'
        ? translate(locale, 'permissionGranted')
        : notificationPermission === 'DENIED'
          ? translate(locale, 'permissionDenied')
          : translate(locale, 'permissionUndetermined');
    return (
      <Screen direction={direction}>
        <Text accessibilityRole="header" style={{ fontSize: typography.size.heading }}>
          {translate(locale, 'notificationsTitle')}
        </Text>
        <Feedback tone={notificationPermission === 'DENIED' ? 'warning' : 'information'}>
          {permissionMessage}
        </Feedback>
        <Text>
          Cette permission locale est indépendante de vos consentements marketing par enseigne.
        </Text>
        {notificationPermission === 'UNDETERMINED' ? (
          <DesignButton
            label="Autoriser les notifications"
            accessibilityHint="Ouvre la demande de permission du système"
            loading={loading === 'profile'}
            onPress={() => void askNotificationPermission()}
          />
        ) : notificationPermission === 'DENIED' ? (
          <Text>Réactivez cette permission dans les réglages du système si vous le souhaitez.</Text>
        ) : null}
        <EmptyState
          title={translate(locale, 'noNotifications')}
          description="Aucune campagne ni notification marketing n’est activée dans cette version."
        />
        <DesignButton label="Retour au profil" variant="secondary" onPress={openProfile} />
      </Screen>
    );
  }

  if (session && screen === 'loyalty') {
    const membership = memberships.find((item) => item.membershipId === selectedMembership);
    const merchant = membership ? merchantForTenant(membership.tenantId) : undefined;
    const currentLoyaltyFreshness =
      loyaltyFreshness?.customerId === session.customer.id &&
      loyaltyFreshness.membershipId === selectedMembership
        ? loyaltyFreshness.status
        : null;
    const loyaltyRefreshRequired = currentLoyaltyFreshness === 'REFRESH_REQUIRED';
    return (
      <View style={{ backgroundColor: colors.background, flex: 1 }}>
        <FlatList<never>
          accessibilityLabel="Ma fidélité enseigne"
          contentContainerStyle={{ gap: spacing.md, padding: spacing.xl }}
          data={[]}
          renderItem={() => null}
          ListHeaderComponent={
            <View style={{ gap: spacing.md }}>
              <Text
                accessibilityRole="header"
                style={{ color: colors.textPrimary, fontSize: typography.size.heading }}
              >
                {merchant?.name ?? 'Ma fidélité'}
              </Text>
              {loading === 'loyalty' && !loyalty ? (
                <LoadingState title="Chargement de votre fidélité" />
              ) : loyalty ? (
                <>
                  <Text style={{ color: colors.textSecondary }}>
                    {loyalty.programName} · {loyaltyUnitLabel(loyalty.unit)}
                  </Text>
                  {loyalty.membershipStatus !== 'ACTIVE' || loyalty.programStatus !== 'ACTIVE' ? (
                    <Feedback tone="warning">
                      Cette fidélité n’est pas active. Son historique reste consultable.
                    </Feedback>
                  ) : null}
                  {loyaltyRefreshRequired ? (
                    <Card elevated>
                      <View style={{ gap: spacing.sm }}>
                        <Feedback tone="warning">
                          Votre solde a peut-être changé. Actualisez-le.
                        </Feedback>
                        <DesignButton
                          label="Actualiser"
                          loading={loading === 'loyalty'}
                          onPress={() => void loadLoyalty(selectedMembership)}
                        />
                      </View>
                    </Card>
                  ) : (
                    <Card elevated>
                      <View style={{ gap: spacing.sm }}>
                        <Text>
                          Solde : {loyalty.balance} {loyaltyUnitLabel(loyalty.unit)}
                        </Text>
                        <Text>
                          Disponible : {loyalty.available} {loyaltyUnitLabel(loyalty.unit)}
                        </Text>
                        <Text>
                          Réservé : {loyalty.activeHolds} {loyaltyUnitLabel(loyalty.unit)}
                        </Text>
                        {loyalty.debt !== '0' ? (
                          <Feedback tone="warning">
                            À combler par vos prochains passages : {loyalty.debt}{' '}
                            {loyaltyUnitLabel(loyalty.unit)}. Disponible : 0.
                          </Feedback>
                        ) : null}
                      </View>
                    </Card>
                  )}
                  {pendingIntent ? (
                    <Card>
                      <View style={{ gap: spacing.sm }}>
                        <Feedback tone="warning">
                          Une réservation non confirmée peut être reprise.
                        </Feedback>
                        <DesignButton
                          label="Reprendre la réservation"
                          disabled={loading !== null}
                          onPress={() =>
                            void reserve(
                              pendingIntent.rewardVersionId,
                              pendingIntent.storeId,
                              pendingIntent.grantId,
                            )
                          }
                        />
                        <DesignButton
                          label="Ne pas reprendre"
                          variant="secondary"
                          disabled={loading !== null}
                          onPress={() => void abandonPendingIntent()}
                        />
                      </View>
                    </Card>
                  ) : null}
                  <DesignButton
                    label="Voir l’historique"
                    disabled={loyaltyRefreshRequired}
                    onPress={() => setScreen('history')}
                  />
                  <DesignButton
                    label={translate(locale, 'viewEngagement')}
                    variant="secondary"
                    onPress={() => void loadEngagement()}
                  />
                  <DesignButton
                    label="Afficher les récompenses"
                    disabled={
                      loyalty.membershipStatus !== 'ACTIVE' || loyalty.programStatus !== 'ACTIVE'
                    }
                    onPress={() => void loadCatalogue(false)}
                  />
                  <DesignButton
                    label="Mes avantages"
                    variant="secondary"
                    onPress={() => void loadBenefits()}
                  />
                  <DesignButton
                    label="Mes réservations"
                    variant="secondary"
                    onPress={() => void loadRedemptions()}
                  />
                </>
              ) : (
                <ErrorState
                  title="Fidélité indisponible"
                  description={message}
                  action={
                    <DesignButton
                      label="Réessayer"
                      onPress={() => void loadLoyalty(selectedMembership)}
                    />
                  }
                />
              )}
            </View>
          }
          ListFooterComponent={
            <View style={{ gap: spacing.sm, paddingTop: spacing.md }}>
              {loyalty && !loyaltyRefreshRequired ? (
                <DesignButton
                  label="Actualiser"
                  variant="secondary"
                  loading={loading === 'loyalty'}
                  onPress={() => void loadLoyalty(selectedMembership)}
                />
              ) : null}
              <DesignButton
                label="Retour à l’accueil"
                variant="secondary"
                onPress={() => setScreen('home')}
              />
            </View>
          }
        />
      </View>
    );
  }

  if (session && screen === 'engagement') {
    const membership = memberships.find((item) => item.membershipId === selectedMembership);
    const merchant = membership ? merchantForTenant(membership.tenantId) : undefined;
    const tierModel =
      loyalty && challenges && streaks ? customerTierViewModel(loyalty.tier, locale) : null;
    const challengeModels = challenges ? customerChallengeViewModels(challenges, locale) : [];
    const streakModels = streaks ? customerStreakViewModels(streaks, locale) : [];
    const historicalReviews = streaks ? historicalStreakReviews(streaks, locale) : [];
    const historicalReviewCountLabel = streaks
      ? historicalStreakReviewCountLabel(streaks, locale)
      : null;
    const unavailable = loading !== 'engagement' && (!challenges || !streaks);
    return (
      <View style={{ backgroundColor: colors.background, direction, flex: 1 }}>
        <FlatList<never>
          accessibilityLabel={`${translate(locale, 'engagementScreenLabel')} ${
            merchant?.name ?? ''
          }`.trim()}
          contentContainerStyle={{ gap: spacing.md, padding: spacing.xl }}
          data={[]}
          renderItem={() => null}
          ListHeaderComponent={
            <View style={{ gap: spacing.md }}>
              <Text
                accessibilityRole="header"
                style={{ color: colors.textPrimary, fontSize: typography.size.heading }}
              >
                {translate(locale, 'engagementTitle')} · {merchant?.name ?? ''}
              </Text>
              <Text style={{ color: colors.textSecondary }}>
                {translate(locale, 'engagementScope')}
              </Text>
              {tierModel ? (
                <Card elevated>
                  <View
                    accessible
                    accessibilityLabel={translate(locale, 'tierHeading')}
                    style={{ gap: spacing.sm }}
                  >
                    <Text accessibilityRole="header">{translate(locale, 'tierHeading')}</Text>
                    <Text>{tierModel.title}</Text>
                    <Text>{tierModel.qualifyingLabel}</Text>
                    <Text>{tierModel.windowLabel}</Text>
                    <Text>{tierModel.nextLabel}</Text>
                    {tierModel.benefits.length > 0 ? (
                      tierModel.benefits.map((benefit) => <Text key={benefit}>{benefit}</Text>)
                    ) : (
                      <Text>{translate(locale, 'noTierBenefit')}</Text>
                    )}
                    <Text accessibilityRole="header">{translate(locale, 'tierHistory')}</Text>
                    {tierModel.history.length > 0 ? (
                      tierModel.history.map((entry) => <Text key={entry}>{entry}</Text>)
                    ) : (
                      <Text>{translate(locale, 'noTierAssignment')}</Text>
                    )}
                    <Feedback tone="information">
                      {translate(locale, 'downgradeExplanation')}
                    </Feedback>
                  </View>
                </Card>
              ) : null}
              {loading === 'engagement' ? (
                <LoadingState
                  title={translate(locale, 'loadingEngagement')}
                  direction={direction}
                />
              ) : unavailable ? (
                <ErrorState
                  title={translate(locale, 'engagementUnavailableTitle')}
                  description={message}
                  direction={direction}
                  action={
                    <DesignButton
                      label={translate(locale, 'refresh')}
                      onPress={() => void loadEngagement()}
                    />
                  }
                />
              ) : (
                <>
                  <Text accessibilityRole="header">{translate(locale, 'challengesHeading')}</Text>
                  {challengeModels.length === 0 ? (
                    <EmptyState
                      title={translate(locale, 'noChallengesTitle')}
                      description={translate(locale, 'noChallengesDescription')}
                      direction={direction}
                    />
                  ) : (
                    challengeModels.map((challenge) => (
                      <Card key={challenge.id}>
                        <View
                          accessible
                          accessibilityLabel={`${translate(locale, 'challengesHeading')} ${challenge.title}`}
                          style={{ gap: spacing.xs }}
                        >
                          <Text accessibilityRole="header">{challenge.title}</Text>
                          <Text>{challenge.condition}</Text>
                          <Text>{challenge.period}</Text>
                          <Text>{challenge.status}</Text>
                          <Text>{challenge.reward}</Text>
                          {challenge.warning ? (
                            <Feedback tone="warning">{challenge.warning}</Feedback>
                          ) : null}
                        </View>
                      </Card>
                    ))
                  )}
                  <Text accessibilityRole="header">{translate(locale, 'streaksHeading')}</Text>
                  {streakModels.length === 0 ? (
                    <EmptyState
                      title={translate(locale, 'noStreaksTitle')}
                      description={translate(locale, 'noStreaksDescription')}
                      direction={direction}
                    />
                  ) : (
                    streakModels.map((streak) => (
                      <Card key={streak.id}>
                        <View
                          accessible
                          accessibilityLabel={`${translate(locale, 'streaksHeading')} ${streak.title}`}
                          style={{ gap: spacing.xs }}
                        >
                          <Text accessibilityRole="header">{streak.title}</Text>
                          <Text>{streak.period}</Text>
                          <Text>{streak.current}</Text>
                          <Text>{streak.series}</Text>
                          <Text>{streak.deadline}</Text>
                          {streak.history.map((entry) => (
                            <Text key={entry}>{entry}</Text>
                          ))}
                          {streak.reviews.map((review) => (
                            <Feedback key={review} tone="warning">
                              {review}
                            </Feedback>
                          ))}
                          {streak.reviewCountLabel ? <Text>{streak.reviewCountLabel}</Text> : null}
                        </View>
                      </Card>
                    ))
                  )}
                  {historicalReviews.map((review) => (
                    <Feedback key={review} tone="warning">
                      {review}
                    </Feedback>
                  ))}
                  {historicalReviewCountLabel ? <Text>{historicalReviewCountLabel}</Text> : null}
                  {historicalReviews.length > 0 ? (
                    <Text>{translate(locale, 'pendingReviewExplanation')}</Text>
                  ) : null}
                </>
              )}
            </View>
          }
          ListFooterComponent={
            <View style={{ gap: spacing.sm, paddingTop: spacing.md }}>
              {challenges && streaks ? (
                <DesignButton
                  label={translate(locale, 'refreshFromServer')}
                  variant="secondary"
                  onPress={() => void loadEngagement()}
                />
              ) : null}
              <DesignButton
                label={translate(locale, 'backToLoyalty')}
                variant="secondary"
                onPress={() => setScreen('loyalty')}
              />
            </View>
          }
        />
      </View>
    );
  }

  if (session && screen === 'history') {
    const unit = loyalty ? loyaltyUnitLabel(loyalty.unit) : 'unités';
    return (
      <View style={{ backgroundColor: colors.background, flex: 1 }}>
        <FlatList<CustomerLoyaltyHistoryEntry>
          testID="customer-loyalty-history"
          accessibilityLabel="Historique fidélité"
          contentContainerStyle={{ gap: spacing.md, padding: spacing.xl }}
          data={loyalty?.history.items ?? []}
          keyExtractor={(entry) => entry.ledgerEntryId}
          ListHeaderComponent={
            <View style={{ gap: spacing.md }}>
              <Text accessibilityRole="header" style={{ fontSize: typography.size.heading }}>
                Historique
              </Text>
              <Text>Du plus récent au plus ancien.</Text>
            </View>
          }
          ListEmptyComponent={
            loading === 'loyalty' ? (
              <LoadingState title="Chargement de l’historique" />
            ) : message.startsWith('Votre fidélité est indisponible') ? (
              <ErrorState title="Historique indisponible" description={message} />
            ) : (
              <EmptyState title="Aucun mouvement" description="Votre historique apparaîtra ici." />
            )
          }
          renderItem={({ item }) => (
            <Card>
              <View style={{ gap: spacing.sm }}>
                <Text accessibilityRole="header">{historySourceLabel(item)}</Text>
                <Text>
                  {item.quantity} {unit}
                </Text>
                <Text>{formatCustomerDate(item.occurredAt, locale)}</Text>
                {item.source.kind === 'ADJUSTMENT' ? (
                  <Text>
                    Source : activité {item.source.activityKind === 'PURCHASE' ? 'achat' : 'visite'}{' '}
                    du {formatCustomerDate(item.source.activityOccurredAt, locale)} · quantité
                    initiale {item.source.originalQuantity}.
                  </Text>
                ) : null}
              </View>
            </Card>
          )}
          ListFooterComponent={
            <View style={{ gap: spacing.sm, paddingTop: spacing.md }}>
              {loyalty?.history.nextCursor ? (
                <DesignButton
                  label="Afficher plus"
                  loading={loading === 'loyalty'}
                  onPress={() =>
                    void loadLoyalty(selectedMembership, loyalty.history.nextCursor ?? undefined)
                  }
                />
              ) : null}
              <DesignButton
                label="Retour à ma fidélité"
                variant="secondary"
                onPress={() => setScreen('loyalty')}
              />
            </View>
          }
        />
      </View>
    );
  }

  if (session && screen === 'qr') {
    const usable = qrTokenIsUsable(qrToken, clock);
    return (
      <Screen centered>
        <Text
          accessibilityRole="header"
          style={{ color: colors.textPrimary, fontSize: typography.size.heading }}
        >
          Mon QR sécurisé
        </Text>
        {loading === 'qr' ? (
          <LoadingState title="Création du code sécurisé" />
        ) : usable && qrToken ? (
          <Card elevated>
            <View style={{ gap: spacing.md }}>
              <Text>Présentez ce code au personnel du magasin.</Text>
              <View
                accessible
                accessibilityLabel="QR sécurisé à présenter au personnel du magasin"
                style={{ alignItems: 'center', padding: spacing.md }}
                testID="customer-secure-qr"
              >
                <QRCode value={qrToken.token} size={208} />
              </View>
              <Text accessibilityLabel={`Code sécurisé ${qrToken.token}`} selectable>
                {qrToken.token}
              </Text>
              <Text>Valable jusqu’au {new Date(qrToken.expiresAt).toLocaleTimeString()}.</Text>
              <Text>Alternative accessible : le code peut être sélectionné et copié.</Text>
            </View>
          </Card>
        ) : qrToken ? (
          <ErrorState
            title="Code expiré"
            description="Ce code n’est plus présenté comme utilisable. Renouvelez-le en ligne."
            action={<DesignButton label="Renouveler le code" onPress={() => void issueQrToken()} />}
          />
        ) : (
          <ErrorState
            title="Code indisponible"
            description={message}
            action={<DesignButton label="Réessayer" onPress={() => void issueQrToken()} />}
          />
        )}
        {usable ? (
          <DesignButton
            label="Renouveler le code"
            variant="secondary"
            onPress={() => void issueQrToken()}
          />
        ) : null}
        <DesignButton
          label="Retour à l’accueil"
          variant="secondary"
          onPress={() => setScreen('home')}
        />
      </Screen>
    );
  }

  if (session && screen === 'discover') {
    return (
      <View style={{ backgroundColor: colors.background, flex: 1 }}>
        <FlatList<CustomerMerchantList['items'][number]>
          testID="customer-merchant-directory"
          accessibilityLabel="Découvrir une enseigne"
          contentContainerStyle={{ gap: spacing.md, padding: spacing.xl }}
          data={discoveryResults?.items ?? []}
          keyExtractor={(merchant) => merchant.tenantId}
          ListHeaderComponent={
            <View style={{ gap: spacing.md }}>
              <Text
                accessibilityRole="header"
                style={{ color: colors.textPrimary, fontSize: typography.size.heading }}
              >
                Découvrir une enseigne
              </Text>
              <TextField
                label="Rechercher par nom"
                value={merchantQuery}
                onChangeText={setMerchantQuery}
                returnKeyType="search"
                onSubmitEditing={() => {
                  setDiscoveryResults(null);
                  void loadMerchants();
                }}
              />
              <DesignButton
                label="Rechercher"
                loading={loading === 'merchants'}
                onPress={() => {
                  setDiscoveryResults(null);
                  void loadMerchants();
                }}
              />
            </View>
          }
          ListEmptyComponent={
            loading === 'merchants' ? (
              <LoadingState title="Recherche des enseignes" />
            ) : message.startsWith('La découverte') ? (
              <ErrorState
                title="Recherche indisponible"
                description="Vérifiez votre connexion puis réessayez."
                action={<DesignButton label="Réessayer" onPress={() => void loadMerchants()} />}
              />
            ) : (
              <EmptyState title="Aucune enseigne trouvée" description="Modifiez votre recherche." />
            )
          }
          renderItem={({ item: merchant }) => (
            <Card elevated>
              <View style={{ gap: spacing.sm }}>
                <Text accessibilityRole="header" style={{ fontSize: typography.size.headingSmall }}>
                  {merchant.name}
                </Text>
                <Text>
                  {merchant.programName} · {merchant.unit === 'POINTS' ? 'Points' : 'Visites'}
                </Text>
                <Text>
                  {merchant.stores.length === 0
                    ? 'Aucun magasin actif affiché'
                    : merchant.stores.map((store) => store.name).join(' · ')}
                </Text>
                <DesignButton
                  label={
                    merchant.membershipStatus === 'ACTIVE'
                      ? 'Déjà membre'
                      : merchant.membershipStatus === 'SUSPENDED'
                        ? 'Adhésion suspendue'
                        : merchant.membershipStatus === 'CLOSED'
                          ? `Réactiver ${merchant.name}`
                          : `Rejoindre ${merchant.name}`
                  }
                  disabled={
                    merchant.membershipStatus === 'ACTIVE' ||
                    merchant.membershipStatus === 'SUSPENDED'
                  }
                  onPress={() => {
                    setPublicDiscoveryTenant(null);
                    setSelectedMerchant(merchant);
                    setScreen('join');
                  }}
                />
              </View>
            </Card>
          )}
          ListFooterComponent={
            <View style={{ gap: spacing.sm, paddingTop: spacing.md }}>
              {discoveryResults?.nextCursor ? (
                <DesignButton
                  label="Afficher plus d’enseignes"
                  loading={loading === 'merchants'}
                  onPress={() => void loadMerchants(discoveryResults.nextCursor ?? undefined)}
                />
              ) : null}
              <DesignButton
                label="Retour à l’accueil"
                variant="secondary"
                onPress={() => setScreen('home')}
              />
            </View>
          }
        />
      </View>
    );
  }

  if (session && screen === 'join' && selectedMerchant) {
    return (
      <Screen>
        <Text
          accessibilityRole="header"
          style={{ color: colors.textPrimary, fontSize: typography.size.heading }}
        >
          Rejoindre {selectedMerchant.name}
        </Text>
        <Card elevated>
          <View style={{ gap: spacing.sm }}>
            <Text>{selectedMerchant.programName}</Text>
            <Text>
              Unité du programme : {selectedMerchant.unit === 'POINTS' ? 'points' : 'visites'}.
            </Text>
            <Text>
              Magasins actifs :{' '}
              {selectedMerchant.stores.length > 0
                ? selectedMerchant.stores.map((store) => store.name).join(' · ')
                : 'aucun magasin affiché'}
            </Text>
            <Text>
              L’adhésion n’accorde aucun consentement marketing. Ces choix restent séparés dans vos
              préférences.
            </Text>
          </View>
        </Card>
        {message.includes('incertain') ? <Feedback tone="warning">{message}</Feedback> : null}
        <DesignButton
          label={
            selectedMerchant.membershipStatus === 'CLOSED'
              ? 'Réactiver ma fidélité'
              : 'Confirmer mon adhésion'
          }
          loading={loading === 'mutation'}
          onPress={() => void joinSelectedMerchant()}
        />
        <DesignButton
          label="Retour à la découverte"
          variant="secondary"
          onPress={() => setScreen('discover')}
        />
      </Screen>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {session ? (
        <FlatList<CustomerContent>
          testID="customer-content-list"
          accessibilityLabel="Récompenses et réservations"
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 12, padding: 24 }}
          data={content}
          initialNumToRender={6}
          keyExtractor={(entry) =>
            entry.kind === 'reward'
              ? `reward:${entry.item.rewardId}`
              : entry.kind === 'benefit'
                ? `benefit:${entry.item.grantId}`
                : `redemption:${entry.item.redemptionId}`
          }
          ListHeaderComponent={
            <View style={{ gap: 12 }}>
              <Text accessibilityRole="header">Fideleo</Text>
              <Text>{session.customer.verifiedEmail}</Text>
              <Button title="Retour à ma fidélité" onPress={() => setScreen('loyalty')} />
              {memberships.map((membership, index) => {
                const merchantName =
                  merchantForTenant(membership.tenantId)?.name ?? `Enseigne ${index + 1}`;
                return (
                  <DesignButton
                    key={membership.membershipId}
                    testID={`membership-${membership.membershipId}`}
                    label={`Ouvrir ${merchantName}`}
                    disabled={membership.status !== 'ACTIVE'}
                    onPress={() => void selectMembership(membership.membershipId)}
                  />
                );
              })}
              {selectedMembership ? (
                <>
                  <Button
                    title={loading === 'catalogue' ? 'Chargement…' : 'Afficher les récompenses'}
                    disabled={loading !== null}
                    onPress={() => void loadCatalogue(false)}
                  />
                  <Button
                    title={loading === 'benefits' ? 'Chargement…' : 'Mes avantages'}
                    disabled={loading !== null}
                    onPress={() => void loadBenefits()}
                  />
                  <Button
                    title={loading === 'redemptions' ? 'Chargement…' : 'Mes réservations'}
                    disabled={loading !== null}
                    onPress={() => void loadRedemptions()}
                  />
                  {pendingIntent ? (
                    <>
                      <Text>Une réservation n’est pas confirmée.</Text>
                      <Button
                        title="Reprendre la réservation"
                        disabled={loading !== null}
                        onPress={() =>
                          void reserve(
                            pendingIntent.rewardVersionId,
                            pendingIntent.storeId,
                            pendingIntent.grantId,
                          )
                        }
                      />
                      <Button
                        title="Ne pas reprendre"
                        disabled={loading !== null}
                        onPress={() => void abandonPendingIntent()}
                      />
                    </>
                  ) : null}
                  {selectedGrant ? (
                    <>
                      <Text>Droit sélectionné : {selectedGrant.name}</Text>
                      <Text>
                        Version {selectedGrant.rewardVersion} · {selectedGrant.costUnits}{' '}
                        {loyaltyUnitLabel(selectedGrant.unit)}
                      </Text>
                      <Text>{selectedGrant.description}</Text>
                      <Text>
                        Conditions historiques :{' '}
                        {selectedGrant.conditions.kind === 'ALWAYS'
                          ? 'toujours'
                          : selectedGrant.conditions.summary}
                      </Text>
                      <Button
                        title="Revenir au catalogue sans droit"
                        disabled={loading !== null}
                        onPress={() => setSelectedGrant(null)}
                      />
                    </>
                  ) : null}
                </>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            contentMode && loading === null ? (
              <Text>
                {contentMode === 'benefits' ? 'Aucun droit à afficher.' : 'Catalogue vide.'}
              </Text>
            ) : null
          }
          renderItem={({ item: entry }) =>
            entry.kind === 'reward' ? (
              <View style={{ gap: spacing.sm }}>
                <Text accessibilityRole="header">{entry.item.name}</Text>
                <Text>
                  {selectedGrant?.rewardId === entry.item.rewardId
                    ? selectedGrant.description
                    : entry.item.description}
                </Text>
                <Text>
                  {selectedGrant?.rewardId === entry.item.rewardId
                    ? selectedGrant.costUnits
                    : entry.item.costUnits}{' '}
                  {selectedGrant?.rewardId === entry.item.rewardId
                    ? loyaltyUnitLabel(selectedGrant.unit)
                    : loyaltyUnitLabel(entry.item.unit)}
                </Text>
                <Text>
                  Version{' '}
                  {selectedGrant?.rewardId === entry.item.rewardId
                    ? selectedGrant.rewardVersion
                    : entry.item.version}
                </Text>
                <Text>
                  Conditions :{' '}
                  {conditionsLabel(
                    selectedGrant?.rewardId === entry.item.rewardId
                      ? selectedGrant.conditions
                      : entry.item.conditions,
                  )}
                </Text>
                {entry.item.insufficientUnits && selectedGrant?.rewardId !== entry.item.rewardId ? (
                  <Text>Unités insuffisantes</Text>
                ) : null}
                {entry.item.stores.length === 0 ? <Text>Aucun magasin configuré</Text> : null}
                {entry.item.stores.map((stock) => (
                  <View key={stock.storeId}>
                    <Text>
                      {stock.storeName} :{' '}
                      {stock.exhausted
                        ? 'épuisé'
                        : stock.mode === 'UNLIMITED'
                          ? 'illimité'
                          : `${stock.availableQuantity} disponible(s)`}
                    </Text>
                    <Text>Magasin choisi : {stock.storeName}</Text>
                    <Button
                      title={`Réserver chez ${stock.storeName}`}
                      disabled={
                        stock.exhausted ||
                        loading !== null ||
                        (selectedGrant?.rewardId !== entry.item.rewardId &&
                          entry.item.insufficientUnits)
                      }
                      onPress={() =>
                        void reserve(
                          selectedGrant?.rewardId === entry.item.rewardId
                            ? selectedGrant.rewardVersionId
                            : entry.item.rewardVersionId,
                          stock.storeId,
                          selectedGrant?.rewardId === entry.item.rewardId
                            ? selectedGrant.grantId
                            : null,
                        )
                      }
                    />
                  </View>
                ))}
              </View>
            ) : entry.kind === 'benefit' ? (
              <View style={{ gap: spacing.sm }}>
                <Text accessibilityRole="header">{entry.item.name}</Text>
                <Text>{entry.item.description}</Text>
                <Text>
                  Version {entry.item.rewardVersion} · {entry.item.costUnits}{' '}
                  {loyaltyUnitLabel(entry.item.unit)}
                </Text>
                <Text>
                  Conditions :{' '}
                  {entry.item.conditions.kind === 'ALWAYS'
                    ? 'toujours'
                    : entry.item.conditions.summary}
                </Text>
                <Text>Attribué le {formatCustomerDate(entry.item.grantedAt, locale)}</Text>
                <Text>
                  {entry.item.expiresAt
                    ? `Échéance ${formatCustomerDate(entry.item.expiresAt, locale)}`
                    : 'Sans échéance'}
                </Text>
                <Text>{rewardGrantValidityLabel(entry.item.validity)}</Text>
                {entry.item.consumed ? <Text>Droit déjà utilisé</Text> : null}
                <Text>Sous réserve du stock en magasin.</Text>
                {entry.item.validity === 'VALID' && entry.item.consumed !== true ? (
                  <Button
                    title="Choisir un magasin pour ce droit"
                    disabled={loading !== null}
                    onPress={() => {
                      setSelectedGrant({
                        ...entry.item,
                      });
                      void loadCatalogue(true);
                    }}
                  />
                ) : null}
              </View>
            ) : (
              <View style={{ gap: spacing.sm }}>
                <Text accessibilityRole="header">{entry.item.rewardName}</Text>
                <Text>
                  {entry.item.storeName} · {entry.item.costUnits}{' '}
                  {loyaltyUnitLabel(entry.item.unit)}
                </Text>
                <Text>Réservation {redemptionStateLabel(entry.item)}</Text>
                <Text>Échéance : {formatCustomerDate(entry.item.expiresAt, locale)}</Text>
                {redemptionState(entry.item) === 'RESERVED' && entry.item.fulfillmentNonce ? (
                  <Text selectable>Code de remise : {entry.item.fulfillmentNonce}</Text>
                ) : null}
                {redemptionState(entry.item) === 'FULFILLED' ? (
                  <Text>
                    Avantage remis
                    {entry.item.fulfilledAt
                      ? ` le ${formatCustomerDate(entry.item.fulfilledAt, locale)}`
                      : ''}
                    .
                  </Text>
                ) : null}
                {redemptionState(entry.item) === 'RESERVED' ? (
                  <Button
                    title="Annuler la réservation"
                    disabled={loading !== null}
                    onPress={() => void cancelRedemption(entry.item.redemptionId)}
                  />
                ) : null}
                <Button
                  title="Actualiser la réservation"
                  disabled={loading !== null}
                  onPress={() => void loadRedemptions()}
                />
              </View>
            )
          }
          ListFooterComponent={
            <View style={{ gap: 12 }}>
              {benefits?.nextCursor ? (
                <Button
                  title={loading === 'benefits' ? 'Chargement…' : 'Afficher plus de droits'}
                  disabled={loading !== null}
                  onPress={() => void loadBenefits(benefits.nextCursor ?? undefined)}
                />
              ) : null}
              {contentMode === 'redemptions' && redemptions?.nextCursor ? (
                <Button
                  title="Afficher plus de réservations"
                  disabled={loading !== null}
                  onPress={() => void loadRedemptions(redemptions.nextCursor ?? undefined)}
                />
              ) : null}
              <Button title="Se déconnecter" onPress={() => void signOut()} />
              <Text>{message}</Text>
            </View>
          }
        />
      ) : (
        <Screen centered>
          <Text
            accessibilityRole="header"
            style={{ color: colors.textPrimary, fontSize: typography.size.display }}
          >
            Bienvenue chez Fideleo
          </Text>
          <Text style={{ color: colors.textSecondary }}>
            Retrouvez toutes vos fidélités sans mélanger les enseignes.
          </Text>
          {restoration === 'PENDING' ? (
            <LoadingState title="Ouverture de Fideleo" />
          ) : restoration === 'FAILED' ? (
            <>
              <DesignButton label="Réessayer" onPress={() => void restoreSession()} />
              <DesignButton
                label="Utiliser un autre compte"
                variant="secondary"
                onPress={() => void signOut()}
              />
            </>
          ) : (
            <>
              <DesignButton
                label="Se connecter"
                disabled={!request}
                onPress={() => void signIn()}
              />
              <TextField
                label="Adresse email de récupération"
                autoCapitalize="none"
                keyboardType="email-address"
                onChangeText={setEmail}
                placeholder="email@example.com"
                value={email}
              />
              <DesignButton
                label="Récupérer mon compte"
                variant="secondary"
                disabled={!email}
                onPress={() => void recover()}
              />
            </>
          )}
          <Feedback
            tone={
              message.includes('refusée') || message.includes('Impossible')
                ? 'error'
                : 'information'
            }
          >
            {message}
          </Feedback>
        </Screen>
      )}
    </View>
  );
}

export default function App() {
  // Les bords (encoche, barre d'état, barre de gestes) ne recouvrent jamais le contenu.
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ backgroundColor: colors.background, flex: 1 }}>
        <CustomerApp />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function CustomerApp() {
  try {
    const config = readCustomerAuthConfig({
      EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
      EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER: process.env.EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER,
      EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID: process.env.EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID,
    });
    return <ConfiguredCustomerApp config={config} />;
  } catch {
    return (
      <View style={{ flex: 1, justifyContent: 'center', padding: spacing.xl }}>
        <ErrorState
          title="Application indisponible"
          description="Cette version de l’application n’est pas configurée."
        />
      </View>
    );
  }
}
