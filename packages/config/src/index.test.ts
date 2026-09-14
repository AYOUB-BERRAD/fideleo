import { describe, expect, it } from 'vitest';
import { parseApiEnvironment, parseWorkOsEnvironment } from './index';

const validEnvironment = {
  DATABASE_URL: 'postgresql://app:secret@localhost:5432/fideleo',
  REDIS_URL: 'redis://localhost:6379',
};

describe('parseApiEnvironment', () => {
  it('coerces bounded numeric values', () => {
    expect(parseApiEnvironment({ ...validEnvironment, PORT: '3100' }).PORT).toBe(3100);
  });

  it('rejects unsupported connection protocols', () => {
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, DATABASE_URL: 'https://localhost/fideleo' }),
    ).toThrow();
  });
});

describe('parseWorkOsEnvironment', () => {
  it('accepts the WorkOS AuthKit server configuration', () => {
    expect(
      parseWorkOsEnvironment({
        WORKOS_API_KEY: 'sk_example',
        WORKOS_CLIENT_ID: 'client_example',
        WORKOS_AUTHKIT_ISSUER: 'https://api.workos.com',
      }),
    ).toMatchObject({ WORKOS_CLIENT_ID: 'client_example' });
  });

  it('rejects an insecure AuthKit issuer', () => {
    expect(() =>
      parseWorkOsEnvironment({
        WORKOS_API_KEY: 'sk_example',
        WORKOS_CLIENT_ID: 'client_example',
        WORKOS_AUTHKIT_ISSUER: 'http://auth.example.test',
      }),
    ).toThrow();
  });
});
