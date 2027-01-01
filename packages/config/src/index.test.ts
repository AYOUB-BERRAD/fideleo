import { describe, expect, it } from 'vitest';
import {
  parseApiEnvironment,
  parseGoogleWalletEnvironment,
  parsePassinstanceEnvironment,
  parseWorkerEnvironment,
  parseWorkOsEnvironment,
} from './index';

const validEnvironment = {
  DATABASE_URL: 'postgresql://app:secret@localhost:5432/fideleo',
  REDIS_URL: 'redis://localhost:6379',
};

describe('parseApiEnvironment', () => {
  it('FID-99 : écoute en local par défaut et exige les secrets en production', () => {
    expect(parseApiEnvironment(validEnvironment)).toMatchObject({
      HOST: '127.0.0.1',
      DATABASE_POOL_MAX: 20,
    });
    expect(parseApiEnvironment({ ...validEnvironment, HOST: '0.0.0.0' }).HOST).toBe('0.0.0.0');
    expect(() => parseApiEnvironment({ ...validEnvironment, HOST: 'fideleoo.ma' })).toThrow();
    const production = {
      ...validEnvironment,
      NODE_ENV: 'production',
      CRM_CURSOR_SECRET: 'c'.repeat(32),
    };
    expect(() => parseApiEnvironment(production)).toThrow('WALLET_CARD_CODE_SECRET');
    expect(() =>
      parseApiEnvironment({ ...production, WALLET_CARD_CODE_SECRET: 'w'.repeat(32) }),
    ).not.toThrow();
  });

  it('FID-83 : lit la liste blanche superadmin, fermée par défaut', () => {
    expect(parseApiEnvironment(validEnvironment).FIDELEO_PLATFORM_OPERATORS).toEqual([]);
    expect(
      parseApiEnvironment({
        ...validEnvironment,
        FIDELEO_PLATFORM_OPERATORS: ' user_01ABCDEFGHJK , user_01ZYXWVUTSRQ,',
      }).FIDELEO_PLATFORM_OPERATORS,
    ).toEqual(['user_01ABCDEFGHJK', 'user_01ZYXWVUTSRQ']);
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, FIDELEO_PLATFORM_OPERATORS: 'ayoub@example.com' }),
    ).toThrow();
  });

  it('coerces bounded numeric values', () => {
    expect(
      parseApiEnvironment({
        ...validEnvironment,
        PORT: '3100',
        WORKER_HEARTBEAT_MAX_AGE_MS: '45000',
        POS_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS: '300',
        POS_WEBHOOK_BODY_LIMIT_BYTES: '65536',
        POS_WEBHOOK_RATE_LIMIT_PER_MINUTE: '120',
      }),
    ).toMatchObject({
      PORT: 3100,
      WORKER_HEARTBEAT_MAX_AGE_MS: 45_000,
      POS_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS: 300,
      POS_WEBHOOK_BODY_LIMIT_BYTES: 65_536,
      POS_WEBHOOK_RATE_LIMIT_PER_MINUTE: 120,
    });
  });

  it('bounds POS ingress replay, payload and quota settings', () => {
    expect(() =>
      parseApiEnvironment({
        ...validEnvironment,
        POS_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS: '901',
      }),
    ).toThrow();
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, POS_WEBHOOK_BODY_LIMIT_BYTES: '999' }),
    ).toThrow();
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, POS_WEBHOOK_RATE_LIMIT_PER_MINUTE: '0' }),
    ).toThrow();
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, WORKER_HEARTBEAT_MAX_AGE_MS: '999' }),
    ).toThrow();
  });

  it('rejects unsupported connection protocols', () => {
    expect(() =>
      parseApiEnvironment({ ...validEnvironment, DATABASE_URL: 'https://localhost/fideleo' }),
    ).toThrow();
  });
});

describe('parseWorkerEnvironment', () => {
  it('requires the isolated worker database URL and bounds dispatcher settings', () => {
    expect(
      parseWorkerEnvironment({
        ...validEnvironment,
        DATABASE_WORKER_URL: 'postgresql://worker:secret@localhost:5432/fideleo',
        OUTBOX_BATCH_SIZE: '12',
        EXPIRATION_BATCH_SIZE: '7',
      }),
    ).toMatchObject({
      OUTBOX_BATCH_SIZE: 12,
      EXPIRATION_BATCH_SIZE: 7,
      POS_INBOX_POLL_MS: 1_000,
      POS_INBOX_LEASE_MS: 30_000,
      POS_INBOX_RETRY_MS: 5_000,
      POS_INBOX_BATCH_SIZE: 25,
      TIER_REEVALUATION_POLL_MS: 1_000,
      TIER_REEVALUATION_BATCH_SIZE: 25,
      COMMUNICATION_DELIVERY_LEASE_MS: 30_000,
      COMMUNICATION_DELIVERY_BATCH_SIZE: 25,
    });
    expect(() =>
      parseWorkerEnvironment({
        ...validEnvironment,
        DATABASE_WORKER_URL: 'postgresql://worker:secret@localhost:5432/fideleo',
        OUTBOX_LEASE_MS: '999',
      }),
    ).toThrow();
    expect(() =>
      parseWorkerEnvironment({
        ...validEnvironment,
        DATABASE_WORKER_URL: 'postgresql://worker:secret@localhost:5432/fideleo',
        POS_INBOX_BATCH_SIZE: '101',
      }),
    ).toThrow();
    expect(() =>
      parseWorkerEnvironment({
        ...validEnvironment,
        DATABASE_WORKER_URL: 'postgresql://worker:secret@localhost:5432/fideleo',
        TIER_REEVALUATION_BATCH_SIZE: '101',
      }),
    ).toThrow();
    expect(() =>
      parseWorkerEnvironment({
        ...validEnvironment,
        DATABASE_WORKER_URL: 'postgresql://worker:secret@localhost:5432/fideleo',
        COMMUNICATION_DELIVERY_BATCH_SIZE: '101',
      }),
    ).toThrow();
  });
});

describe('parseWorkOsEnvironment', () => {
  it('accepts the WorkOS AuthKit server configuration', () => {
    expect(
      parseWorkOsEnvironment({
        WORKOS_API_KEY: 'sk_example',
        WORKOS_CLIENT_ID: 'client_example',
        WORKOS_CUSTOMER_API_KEY: 'sk_customer_example',
        WORKOS_CUSTOMER_CLIENT_ID: 'client_customer_example',
        WORKOS_AUTHKIT_ISSUER: 'https://api.workos.com',
      }),
    ).toMatchObject({ WORKOS_CLIENT_ID: 'client_example' });
  });

  it('rejects an insecure AuthKit issuer', () => {
    expect(() =>
      parseWorkOsEnvironment({
        WORKOS_API_KEY: 'sk_example',
        WORKOS_CLIENT_ID: 'client_example',
        WORKOS_CUSTOMER_API_KEY: 'sk_customer_example',
        WORKOS_CUSTOMER_CLIENT_ID: 'client_customer_example',
        WORKOS_AUTHKIT_ISSUER: 'http://auth.example.test',
      }),
    ).toThrow();
  });

  it('requires distinct Staff and Customer WorkOS applications', () => {
    expect(() =>
      parseWorkOsEnvironment({
        WORKOS_API_KEY: 'sk_example',
        WORKOS_CLIENT_ID: 'client_shared',
        WORKOS_CUSTOMER_API_KEY: 'sk_customer_example',
        WORKOS_CUSTOMER_CLIENT_ID: 'client_shared',
        WORKOS_AUTHKIT_ISSUER: 'https://api.workos.com',
      }),
    ).toThrow('distinct WorkOS applications');
  });
});

describe('parseGoogleWalletEnvironment', () => {
  // Fausse clé construite à l'exécution pour ne pas déclencher le détecteur de secrets.
  const fakePem = `-----BEGIN ${'PRIVATE'} KEY-----\nTEST\n-----END ${'PRIVATE'} KEY-----\n`;
  const key = Buffer.from(
    JSON.stringify({
      type: 'service_account',
      client_email: 'wallet@fideleo-test.iam.gserviceaccount.com',
      private_key: fakePem,
    }),
  ).toString('base64');
  const google = {
    GOOGLE_WALLET_ISSUER_ID: '3388000000012345678',
    GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64: key,
    GOOGLE_WALLET_ORIGINS: 'https://fideleoo.ma, https://www.fideleoo.ma',
  };

  it('stays disabled without any variable', () => {
    expect(parseGoogleWalletEnvironment(validEnvironment)).toBeNull();
  });

  it('decodes the service account key and the allowed origins', () => {
    expect(parseGoogleWalletEnvironment({ ...validEnvironment, ...google })).toEqual({
      issuerId: '3388000000012345678',
      serviceAccountEmail: 'wallet@fideleo-test.iam.gserviceaccount.com',
      privateKeyPem: fakePem,
      origins: ['https://fideleoo.ma', 'https://www.fideleoo.ma'],
      defaultLogoUrl: 'https://fideleoo.ma/logo-carte.png',
    });
    expect(
      parseGoogleWalletEnvironment({
        ...google,
        GOOGLE_WALLET_LOGO_URL: 'https://images.example.com/logo.png',
      })?.defaultLogoUrl,
    ).toBe('https://images.example.com/logo.png');
    expect(() =>
      parseGoogleWalletEnvironment({
        ...google,
        GOOGLE_WALLET_LOGO_URL: 'http://fideleoo.ma/l.png',
      }),
    ).toThrow();
  });

  it('refuses a partial configuration, a broken key and plain http origins', () => {
    expect(() =>
      parseGoogleWalletEnvironment({ GOOGLE_WALLET_ISSUER_ID: '3388000000012345678' }),
    ).toThrow('together');
    const broken = Buffer.from(JSON.stringify({ private_key: `${fakePem}SECRET` })).toString(
      'base64',
    );
    const error = (() => {
      try {
        parseGoogleWalletEnvironment({
          ...google,
          GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64: broken,
        });
      } catch (caught) {
        return String(caught);
      }
      return '';
    })();
    expect(error).toContain('not a service account key');
    expect(error).not.toContain('SECRET');
    expect(() =>
      parseGoogleWalletEnvironment({ ...google, GOOGLE_WALLET_ORIGINS: 'http://fideleoo.ma' }),
    ).toThrow('https origins');
  });
});

describe('parsePassinstanceEnvironment (FID-91)', () => {
  // Fausse clé construite à l'exécution pour ne pas déclencher le détecteur de secrets.
  const apiKey = ['pi', 'test', 'FAKEKEY1234567890'].join('_');

  it('stays disabled without any variable', () => {
    expect(parsePassinstanceEnvironment(validEnvironment)).toBeNull();
  });

  it('reads the key, the template and the default API address', () => {
    expect(
      parsePassinstanceEnvironment({
        PASSINSTANCE_API_KEY: apiKey,
        PASSINSTANCE_TEMPLATE_ID: 'tpl_fideleo-1',
      }),
    ).toEqual({
      apiKey,
      templateId: 'tpl_fideleo-1',
      apiUrl: 'https://api.passinstance.com/api/v1',
    });
  });

  it('refuses a partial or invalid configuration without quoting the key', () => {
    expect(() => parsePassinstanceEnvironment({ PASSINSTANCE_API_KEY: apiKey })).toThrow(
      'together',
    );
    const error = (() => {
      try {
        parsePassinstanceEnvironment({
          PASSINSTANCE_API_KEY: `${apiKey} SECRET`,
          PASSINSTANCE_TEMPLATE_ID: 'tpl',
        });
      } catch (caught) {
        return String(caught);
      }
      return '';
    })();
    expect(error).toContain('invalid');
    expect(error).not.toContain('SECRET');
    expect(() =>
      parsePassinstanceEnvironment({
        PASSINSTANCE_API_KEY: apiKey,
        PASSINSTANCE_TEMPLATE_ID: 'tpl',
        PASSINSTANCE_API_URL: 'http://api.passinstance.com',
      }),
    ).toThrow('invalid');
  });
});
