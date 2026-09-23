import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, FlatList, Text, TextInput, View } from 'react-native';
import {
  GeneratedCustomerApi,
  type CustomerRewardGrantList,
  type CustomerRewardList,
  type CustomerRedemptionList,
  type CustomerSession,
  type MembershipList,
} from './src/api';
import { readCustomerAuthConfig, type CustomerAuthConfig } from './src/config';
import { createCustomerRedirectUri, validateAuthorizationCallback } from './src/oauth';
import { CustomerSessionManager } from './src/session-manager';
import {
  CustomerRequestContext,
  type CustomerRequestKind,
  type CustomerRequestToken,
} from './src/customer-request-context';
import { mergeRewardGrantPage, rewardGrantValidityLabel } from './src/reward-grants-view';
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

function conditionsLabel(conditions: CustomerRewardList['items'][number]['conditions']): string {
  return conditions.kind === 'ALWAYS' ? 'toujours' : conditions.summary;
}

function redemptionState(item: CustomerRedemptionList['items'][number]) {
  return item.redemptionState ?? item.status;
}

function ConfiguredCustomerApp({ config }: { config: CustomerAuthConfig }) {
  const [session, setSession] = useState<CustomerSession | null>(null);
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('Chargement de la session…');
  const [memberships, setMemberships] = useState<MembershipList['items']>([]);
  const [selectedMembership, setSelectedMembership] = useState('');
  const [catalogue, setCatalogue] = useState<CustomerRewardList | null>(null);
  const [benefits, setBenefits] = useState<CustomerRewardGrantList | null>(null);
  const [redemptions, setRedemptions] = useState<CustomerRedemptionList | null>(null);
  const [contentMode, setContentMode] = useState<'catalogue' | 'benefits' | 'redemptions' | null>(
    null,
  );
  const [selectedGrant, setSelectedGrant] = useState<
    CustomerRewardGrantList['items'][number] | null
  >(null);
  const [pendingIntent, setPendingIntent] = useState<PendingRedemptionIntent | null>(null);
  const [loading, setLoading] = useState<CustomerRequestKind | null>(null);
  const handledResult = useRef<AuthSession.AuthSessionResult | null>(null);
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
    setMemberships([]);
    setSelectedMembership('');
    setCatalogue(null);
    setBenefits(null);
    setRedemptions(null);
    setPendingIntent(null);
    setContentMode(null);
    setSelectedGrant(null);
    setLoading(null);
  }, []);

  const replaceSession = useCallback(
    (nextSession: CustomerSession | null, nextMessage: string) => {
      identityRequest.current += 1;
      customerContext.current.changeCustomer(nextSession?.customer.id ?? null);
      resetBusinessState();
      setSession(nextSession);
      setMessage(nextMessage);
    },
    [resetBusinessState],
  );

  useEffect(() => {
    const requestId = identityRequest.current + 1;
    identityRequest.current = requestId;
    void sessions.restore().then((restored) => {
      if (identityRequest.current !== requestId) return;
      replaceSession(restored, restored ? 'Session active.' : 'Connectez-vous avec AuthKit.');
    });
    return () => {
      if (identityRequest.current === requestId) identityRequest.current += 1;
    };
  }, [replaceSession, sessions]);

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
        replaceSession(null, 'Connexion refusée. Recommencez depuis AuthKit.');
      }
    })();
  }, [authorizations, replaceSession, result, sessions]);

  const signIn = async () => {
    if (!request?.codeVerifier || !request.state) {
      setMessage('La demande AuthKit sécurisée est indisponible.');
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
      setMessage('Impossible d’ouvrir AuthKit.');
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
      setMessage('Si ce compte existe, WorkOS enverra les instructions de récupération.');
    } catch {
      setMessage('La récupération est momentanément indisponible.');
    }
  };

  const startRequest = (kind: CustomerRequestKind): CustomerRequestToken => {
    const context = customerContext.current.start(kind);
    setLoading(kind);
    return context;
  };

  const loadMemberships = async () => {
    const requestToken = startRequest('memberships');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) throw new Error('session unavailable');
      if (!customerContext.current.isCurrent(requestToken)) return;
      const page = await api.memberships(accessToken);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setMemberships(page.items);
      setMessage(page.items.length === 0 ? 'Aucune adhésion active.' : 'Choisissez une adhésion.');
    } catch {
      if (!customerContext.current.isCurrent(requestToken)) return;
      setMessage('Impossible de charger vos adhésions. Réessayez.');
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
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) throw new Error('session unavailable');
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
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken) throw new Error('session unavailable');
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
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken || !customerContext.current.isCurrent(requestToken)) return;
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
      setMessage(
        recovered
          ? `Intention retrouvée avec l’état serveur ${recovered.status}.`
          : page.items.length === 0 && !cursor
            ? 'Aucune réservation.'
            : 'Réservations à jour.',
      );
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('Réservations indisponibles. Réessayez.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const reserve = async (rewardVersionId: string, storeId: string, grantId: string | null) => {
    if (!selectedMembership || !session) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('mutation');
    try {
      const sameContent =
        pendingIntent?.customerId === session.customer.id &&
        pendingIntent.membershipId === membershipId &&
        pendingIntent.rewardVersionId === rewardVersionId &&
        pendingIntent.storeId === storeId &&
        pendingIntent.grantId === grantId;
      if (pendingIntent && !sameContent) {
        setMessage(
          'Une autre réservation reste incertaine. Reprenez-la ou abandonnez-la explicitement.',
        );
        return;
      }
      const intention: PendingRedemptionIntent = pendingIntent ?? {
        customerId: session.customer.id,
        membershipId,
        rewardVersionId,
        storeId,
        grantId,
        intentKey: globalThis.crypto.randomUUID(),
        idempotencyKey: globalThis.crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      };
      if (!pendingIntent) {
        await redemptionIntentStorage.save(intention);
        if (!customerContext.current.isCurrent(requestToken)) return;
        setPendingIntent(intention);
      }
      const accessToken = await sessions.accessToken();
      if (!accessToken || !customerContext.current.isCurrent(requestToken)) return;
      const reserved = await api.reserve(
        accessToken,
        membershipId,
        { rewardVersionId, storeId, grantId, intentKey: intention.intentKey },
        intention.idempotencyKey,
      );
      await redemptionIntentStorage.clear(session.customer.id, membershipId);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setPendingIntent(null);
      setMessage(
        redemptionState(reserved) === 'RESERVED' && Date.parse(reserved.expiresAt) > Date.now()
          ? `Réservation confirmée jusqu’au ${new Date(reserved.expiresAt).toLocaleString()}.`
          : `Réservation retrouvée avec l’état serveur ${redemptionState(reserved)}.`,
      );
      await loadRedemptions();
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
        setMessage('Réservation incertaine ou refusée. La même intention sera rejouée.');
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
      setMessage('Intention incertaine abandonnée. Une nouvelle réservation peut être créée.');
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

  const cancelRedemption = async (redemptionId: string) => {
    if (!selectedMembership) return;
    const membershipId = selectedMembership;
    const requestToken = startRequest('mutation');
    try {
      const accessToken = await sessions.accessToken();
      if (!accessToken || !customerContext.current.isCurrent(requestToken)) return;
      await api.cancelRedemption(accessToken, membershipId, redemptionId, `cancel-${redemptionId}`);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setMessage('Réservation annulée.');
      await loadRedemptions();
    } catch {
      if (customerContext.current.isCurrent(requestToken)) {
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
    setContentMode(null);
    setSelectedGrant(null);
    setLoading(null);
    setMessage('Adhésion sélectionnée.');
    if (!session) return;
    const requestToken = startRequest('mutation');
    try {
      const restored = await redemptionIntentStorage.load(session.customer.id, membershipId);
      if (!customerContext.current.isCurrent(requestToken)) return;
      setPendingIntent(restored);
      if (restored) {
        setMessage('Une réservation incertaine peut être reprise avec son intention d’origine.');
      }
    } finally {
      if (customerContext.current.isCurrent(requestToken)) setLoading(null);
    }
  };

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

  return (
    <View style={{ flex: 1 }}>
      {session ? (
        <FlatList<CustomerContent>
          testID="customer-content-list"
          accessibilityLabel="Catalogue et droits du Customer"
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
              <Button
                title={loading === 'memberships' ? 'Chargement…' : 'Charger mes adhésions'}
                disabled={loading !== null}
                onPress={() => void loadMemberships()}
              />
              {memberships.map((membership) => (
                <Button
                  key={membership.membershipId}
                  title={`Catalogue ${membership.tenantId}`}
                  onPress={() => selectMembership(membership.membershipId)}
                />
              ))}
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
                      <Text>Une réservation incertaine est enregistrée sur cet appareil.</Text>
                      <Button
                        title="Reprendre la réservation incertaine"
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
                        title="Abandonner l’intention incertaine"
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
                        {selectedGrant.unit}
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
              <View accessible accessibilityLabel={`Récompense ${entry.item.name}`}>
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
                    ? selectedGrant.unit
                    : entry.item.unit}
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
              <View accessible accessibilityLabel={`Droit ${entry.item.name}`}>
                <Text accessibilityRole="header">{entry.item.name}</Text>
                <Text>{entry.item.description}</Text>
                <Text>
                  Version {entry.item.rewardVersion} · {entry.item.costUnits} {entry.item.unit}
                </Text>
                <Text>
                  Conditions :{' '}
                  {entry.item.conditions.kind === 'ALWAYS'
                    ? 'toujours'
                    : entry.item.conditions.summary}
                </Text>
                <Text>Attribué le {new Date(entry.item.grantedAt).toLocaleString()}</Text>
                <Text>
                  {entry.item.expiresAt
                    ? `Échéance ${new Date(entry.item.expiresAt).toLocaleString()}`
                    : 'Sans échéance'}
                </Text>
                <Text>{rewardGrantValidityLabel(entry.item.validity)}</Text>
                {entry.item.consumed ? <Text>Droit déjà utilisé</Text> : null}
                <Text>La validité ne garantit ni le stock ni une future réservation.</Text>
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
              <View accessible accessibilityLabel={`Réservation ${entry.item.rewardName}`}>
                <Text accessibilityRole="header">{entry.item.rewardName}</Text>
                <Text>
                  {entry.item.storeName} · {entry.item.costUnits} {entry.item.unit}
                </Text>
                <Text>État serveur : {redemptionState(entry.item)}</Text>
                <Text>Échéance : {new Date(entry.item.expiresAt).toLocaleString()}</Text>
                {redemptionState(entry.item) === 'RESERVED' && entry.item.fulfillmentNonce ? (
                  <Text selectable>Code de remise : {entry.item.fulfillmentNonce}</Text>
                ) : null}
                {redemptionState(entry.item) === 'FULFILLED' ? (
                  <Text>
                    Avantage remis
                    {entry.item.fulfilledAt
                      ? ` le ${new Date(entry.item.fulfilledAt).toLocaleString()}`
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
                  title="Actualiser l’état serveur"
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
              <Text>Retour d’authentification : {redirectUri}</Text>
            </View>
          }
        />
      ) : (
        <View style={{ flex: 1, justifyContent: 'center', gap: 12, padding: 24 }}>
          <Text accessibilityRole="header">Fideleo</Text>
          <Button
            title="Se connecter avec AuthKit"
            disabled={!request}
            onPress={() => void signIn()}
          />
          <TextInput
            accessibilityLabel="Adresse email de récupération"
            autoCapitalize="none"
            keyboardType="email-address"
            onChangeText={setEmail}
            placeholder="email@example.com"
            value={email}
          />
          <Button title="Récupérer mon compte" disabled={!email} onPress={() => void recover()} />
          <Text>{message}</Text>
          <Text>Retour d’authentification : {redirectUri}</Text>
        </View>
      )}
    </View>
  );
}

export default function App() {
  try {
    const config = readCustomerAuthConfig({
      EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
      EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER: process.env.EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER,
      EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID: process.env.EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID,
    });
    return <ConfiguredCustomerApp config={config} />;
  } catch {
    return (
      <View style={{ flex: 1, justifyContent: 'center', padding: 24 }}>
        <Text accessibilityRole="header">Fideleo</Text>
        <Text>La configuration publique Customer AuthKit est requise.</Text>
      </View>
    );
  }
}
