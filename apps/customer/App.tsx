import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Text, TextInput, View } from 'react-native';
import { GeneratedCustomerApi, type CustomerSession } from './src/api';
import { readCustomerAuthConfig, type CustomerAuthConfig } from './src/config';
import { createCustomerRedirectUri, validateAuthorizationCallback } from './src/oauth';
import { CustomerSessionManager } from './src/session-manager';
import {
  ExpoSecureCustomerAuthorizationStorage,
  ExpoSecureCustomerSessionStorage,
} from './src/session-storage';

WebBrowser.maybeCompleteAuthSession();

function ConfiguredCustomerApp({ config }: { config: CustomerAuthConfig }) {
  const [session, setSession] = useState<CustomerSession | null>(null);
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('Chargement de la session…');
  const handledResult = useRef<AuthSession.AuthSessionResult | null>(null);
  const redirectUri = useMemo(() => createCustomerRedirectUri(AuthSession.makeRedirectUri), []);
  const api = useMemo(() => new GeneratedCustomerApi(config.apiBaseUrl), [config.apiBaseUrl]);
  const sessions = useMemo(
    () => new CustomerSessionManager(api, new ExpoSecureCustomerSessionStorage()),
    [api],
  );
  const authorizations = useMemo(() => new ExpoSecureCustomerAuthorizationStorage(), []);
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

  useEffect(() => {
    void sessions.restore().then((restored) => {
      setSession(restored);
      setMessage(restored ? 'Session active.' : 'Connectez-vous avec AuthKit.');
    });
  }, [sessions]);

  useEffect(() => {
    if (!result || handledResult.current === result) return;
    handledResult.current = result;
    void (async () => {
      try {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          await authorizations.clear();
          setMessage('Connexion annulée.');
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
        setSession(authenticated);
        setMessage('Session active.');
      } catch {
        await authorizations.clear().catch(() => undefined);
        setSession(null);
        setMessage('Connexion refusée. Recommencez depuis AuthKit.');
      }
    })();
  }, [authorizations, result, sessions]);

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
    try {
      await sessions.logout();
    } catch {
      // Local credentials are cleared by the session manager even if the network is unavailable.
    }
    await authorizations.clear().catch(() => undefined);
    setSession(null);
    setMessage('Session fermée sur cet appareil.');
  };

  const recover = async () => {
    try {
      await api.recover({ email });
      setMessage('Si ce compte existe, WorkOS enverra les instructions de récupération.');
    } catch {
      setMessage('La récupération est momentanément indisponible.');
    }
  };

  return (
    <View style={{ flex: 1, justifyContent: 'center', gap: 12, padding: 24 }}>
      <Text accessibilityRole="header">Fideleo</Text>
      {session ? (
        <>
          <Text>{session.customer.verifiedEmail}</Text>
          <Button title="Se déconnecter" onPress={() => void signOut()} />
        </>
      ) : (
        <>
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
        </>
      )}
      <Text>{message}</Text>
      <Text>Retour d’authentification : {redirectUri}</Text>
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
