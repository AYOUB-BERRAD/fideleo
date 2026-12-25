/**
 * Le compte connecté est-il un opérateur de la plateforme ? L'API seule le sait (liste blanche,
 * ADR-017). Cette réponse sert à choisir un écran ou à montrer un lien, jamais à ouvrir un droit :
 * chaque route `/platform/*` refait le contrôle. En cas de doute, la réponse est non.
 */
export async function isPlatformOperator(
  accessToken: string,
  fetchImplementation: typeof fetch = fetch,
): Promise<boolean> {
  const apiUrl = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';
  try {
    const response = await fetchImplementation(`${apiUrl}/platform/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
