const requestTimeoutMs = 20_000;

/**
 * Appel de l'API depuis le serveur web (FID-103). API arrêtée (mise à jour, panne) ou trop lente : la
 * page reçoit un 503 lisible au lieu d'une erreur 500, et la caisse passe en mode hors ligne.
 */
export async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch {
    return Response.json(
      { code: 'API_UNAVAILABLE', detail: 'Le service ne répond pas. Réessayez dans un instant.' },
      { status: 503 },
    );
  }
}
