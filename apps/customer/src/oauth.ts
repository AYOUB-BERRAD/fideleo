export interface ValidAuthorizationCallback {
  code: string;
  codeVerifier: string;
}

export interface AuthorizationRequestState {
  codeVerifier?: string;
  createdAt?: string;
  state: string;
}

export type AuthorizationResult =
  | { type: 'success' | 'error'; params: Record<string, string> }
  | { type: 'cancel' | 'dismiss' | 'opened' | 'locked' };

export function createCustomerRedirectUri(
  makeRedirectUri: (options: { scheme: string; path: string }) => string,
): string {
  return makeRedirectUri({ scheme: 'fideleo', path: 'auth/callback' });
}

export function validateAuthorizationCallback(
  request: AuthorizationRequestState,
  result: AuthorizationResult,
  now: Date = new Date(),
): ValidAuthorizationCallback {
  const createdAt = Date.parse(request.createdAt ?? '');
  const age = now.getTime() - createdAt;
  if (
    Number.isNaN(createdAt) ||
    Number.isNaN(age) ||
    age < 0 ||
    age > 10 * 60 * 1_000 ||
    result.type !== 'success' ||
    !('params' in result) ||
    typeof result.params.code !== 'string' ||
    result.params.code.length === 0 ||
    typeof result.params.state !== 'string' ||
    result.params.state !== request.state ||
    typeof request.codeVerifier !== 'string' ||
    request.codeVerifier.length < 43
  ) {
    throw new Error('The authorization callback is invalid or does not match its request.');
  }
  return { code: result.params.code, codeVerifier: request.codeVerifier };
}
