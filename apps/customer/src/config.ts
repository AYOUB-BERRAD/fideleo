export interface CustomerAuthConfig {
  apiBaseUrl: string;
  clientId: string;
  issuer: string;
}

export function readCustomerAuthConfig(
  environment: Record<string, string | undefined>,
): CustomerAuthConfig {
  const apiBaseUrl = environment.EXPO_PUBLIC_API_URL;
  const clientId = environment.EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID;
  const issuer = environment.EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER ?? 'https://api.workos.com';
  if (!apiBaseUrl || !clientId) {
    throw new Error('Customer authentication public configuration is incomplete.');
  }
  for (const [name, value] of [
    ['EXPO_PUBLIC_API_URL', apiBaseUrl],
    ['EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER', issuer],
  ] as Array<[string, string]>) {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error(`${name} must use HTTPS outside loopback development.`);
    }
  }
  return {
    apiBaseUrl: apiBaseUrl.replace(/\/+$/u, ''),
    clientId,
    issuer: issuer.replace(/\/+$/u, ''),
  };
}
