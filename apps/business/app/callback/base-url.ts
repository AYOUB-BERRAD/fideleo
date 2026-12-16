/** Origine de l'adresse de retour AuthKit, ou `undefined` si elle est absente ou invalide. */
export function callbackBaseUrl(redirectUri: string | undefined): string | undefined {
  if (!redirectUri) return undefined;
  try {
    const { origin } = new URL(redirectUri);
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}
