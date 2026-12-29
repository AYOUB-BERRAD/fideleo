import { observeServerDate } from './server-clock';

export const CUSTOMER_REQUEST_TIMEOUT_MS = 20_000;

/** Appel à l'API : suit l'heure du serveur et n'attend jamais sans fin sur un réseau faible. */
export async function customerFetch(request: Request): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CUSTOMER_REQUEST_TIMEOUT_MS);
  try {
    const response = await globalThis.fetch(request, { signal: controller.signal });
    observeServerDate(response.headers.get('date'));
    return response;
  } finally {
    clearTimeout(timer);
  }
}
