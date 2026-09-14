import { describe, expect, it } from 'vitest';
import { readCustomerAuthConfig } from './config';

describe('Customer public authentication configuration', () => {
  it('accepts only the public Customer client ID and HTTPS endpoints', () => {
    expect(
      readCustomerAuthConfig({
        EXPO_PUBLIC_API_URL: 'https://api.example.test/v1/',
        EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID: 'client_customer_fixture',
        EXPO_PUBLIC_WORKOS_AUTHKIT_ISSUER: 'https://api.workos.com/',
      }),
    ).toEqual({
      apiBaseUrl: 'https://api.example.test/v1',
      clientId: 'client_customer_fixture',
      issuer: 'https://api.workos.com',
    });
  });

  it('rejects missing public configuration and non-HTTPS remote endpoints', () => {
    expect(() => readCustomerAuthConfig({})).toThrow('public configuration is incomplete');
    expect(() =>
      readCustomerAuthConfig({
        EXPO_PUBLIC_API_URL: 'http://api.example.test/v1',
        EXPO_PUBLIC_WORKOS_CUSTOMER_CLIENT_ID: 'client_customer_fixture',
      }),
    ).toThrow('must use HTTPS');
  });
});
